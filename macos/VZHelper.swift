import Foundation
import Virtualization
import Darwin

// CC Care built-in headless Linux VM helper backed by Apple Virtualization.framework.
// Normal runtime boots attach ZERO network interfaces (no VZNAT); all traffic flows
// exclusively over Virtio vsock to explicitly allow-listed 127.0.0.1 host ports
// (environment Guard, per-session IDE/Host-Bridge gates) and the local Docker API proxy.

struct ShareSpec: Codable, Equatable {
    let path: String
    let readOnly: Bool
}

struct VZConfig: Codable {
    let diskPath: String
    let efiStorePath: String
    let machineIdPath: String
    let seedIsoPath: String?
    let consoleLogPath: String
    let controlSocketPath: String
    let dockerSocketPath: String
    let pidFile: String
    let cpus: Int
    let memoryBytes: UInt64
    let bootstrapNat: Bool?
    let shares: [String: ShareSpec]?
    let staticShares: [String: ShareSpec]?
    let slotCount: Int?
    let idleTimeoutSeconds: Int?
}

private func writeJSON(_ obj: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys]),
       let str = String(data: data, encoding: .utf8) {
        print(str)
        fflush(stdout)
    }
}

private func fail(_ message: String, code: Int32 = 1) -> Never {
    fputs("VZHelper error: \(message)\n", stderr)
    exit(code)
}

private func createUnixListener(at path: String, mode: mode_t = 0o600) throws -> Int32 {
    unlink(path)
    let fd = socket(AF_UNIX, SOCK_STREAM, 0)
    guard fd >= 0 else {
        throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno), userInfo: [NSLocalizedDescriptionKey: "socket() failed"])
    }
    var addr = sockaddr_un()
    addr.sun_family = sa_family_t(AF_UNIX)
    let pathBytes = Array(path.utf8CString)
    let maxLen = MemoryLayout.size(ofValue: addr.sun_path)
    guard pathBytes.count <= maxLen else {
        close(fd)
        throw NSError(domain: "VZHelper", code: 1, userInfo: [NSLocalizedDescriptionKey: "Unix socket path exceeds \(maxLen) bytes: \(path)"])
    }
    withUnsafeMutableBytes(of: &addr.sun_path) { buf in
        buf.copyBytes(from: pathBytes.map { UInt8(bitPattern: $0) })
    }
    let bindRes = withUnsafePointer(to: &addr) { ptr in
        ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
            bind(fd, sockPtr, socklen_t(MemoryLayout<sockaddr_un>.size))
        }
    }
    guard bindRes == 0 else {
        let e = errno
        close(fd)
        throw NSError(domain: NSPOSIXErrorDomain, code: Int(e), userInfo: [NSLocalizedDescriptionKey: "bind(\(path)) failed: errno \(e)"])
    }
    chmod(path, mode)
    guard listen(fd, 128) == 0 else {
        let e = errno
        close(fd)
        unlink(path)
        throw NSError(domain: NSPOSIXErrorDomain, code: Int(e), userInfo: [NSLocalizedDescriptionKey: "listen(\(path)) failed: errno \(e)"])
    }
    return fd
}

private func connectLoopbackTCP(port: UInt16) -> Int32 {
    let fd = socket(AF_INET, SOCK_STREAM, 0)
    guard fd >= 0 else { return -1 }
    var one: Int32 = 1
    setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &one, socklen_t(MemoryLayout<Int32>.size))
    setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size))
    var addr = sockaddr_in()
    addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
    addr.sin_family = sa_family_t(AF_INET)
    addr.sin_port = port.bigEndian
    addr.sin_addr.s_addr = inet_addr("127.0.0.1")
    let res = withUnsafePointer(to: &addr) { ptr in
        ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
            connect(fd, sockPtr, socklen_t(MemoryLayout<sockaddr_in>.size))
        }
    }
    if res != 0 {
        close(fd)
        return -1
    }
    return fd
}

private func writeAll(fd: Int32, bytes: UnsafePointer<UInt8>, count: Int) -> Bool {
    var offset = 0
    while offset < count {
        let n = write(fd, bytes.advanced(by: offset), count - offset)
        if n > 0 {
            offset += n
        } else if n < 0 && errno == EINTR {
            continue
        } else {
            return false
        }
    }
    return true
}

// Shutdown interrupts both relay workers. Only the completion path closes
// the descriptors, so revocation cannot race descriptor reuse.
private final class SocketRelay: @unchecked Sendable {
    private let localFD: Int32
    private let connection: VZVirtioSocketConnection
    private let lock = NSLock()
    private var finished = false

    init(localFD: Int32, connection: VZVirtioSocketConnection) {
        self.localFD = localFD
        self.connection = connection
    }

    func cancel() {
        lock.lock()
        defer { lock.unlock() }
        guard !finished else { return }
        shutdown(localFD, SHUT_RDWR)
        shutdown(connection.fileDescriptor, SHUT_RDWR)
    }

    func finish() {
        lock.lock()
        finished = true
        close(localFD)
        connection.close()
        lock.unlock()
    }
}

/// Bidirectionally relays bytes between an ordinary socket fd (owned here) and a
/// VZVirtioSocketConnection (kept alive until both directions reach EOF).
@discardableResult
private func relayPair(localFD: Int32, vsockConn: VZVirtioSocketConnection, onClose: @escaping () -> Void) -> SocketRelay? {
    let vsockFD = vsockConn.fileDescriptor
    guard vsockFD >= 0 else {
        close(localFD)
        vsockConn.close()
        DispatchQueue.global().async { onClose() }
        return nil
    }
    let relay = SocketRelay(localFD: localFD, connection: vsockConn)
    var one: Int32 = 1
    setsockopt(localFD, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size))
    setsockopt(vsockFD, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size))

    let group = DispatchGroup()
    let q = DispatchQueue.global(qos: .userInitiated)

    // Direction 1: localFD -> vsockFD
    group.enter()
    q.async {
        var buf = [UInt8](repeating: 0, count: 65536)
        while true {
            let n = read(localFD, &buf, buf.count)
            if n > 0 {
                let ok = buf.withUnsafeBytes { raw -> Bool in
                    guard let base = raw.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return false }
                    return writeAll(fd: vsockFD, bytes: base, count: n)
                }
                if !ok { break }
            } else if n < 0 && errno == EINTR {
                continue
            } else {
                break
            }
        }
        shutdown(vsockFD, SHUT_WR)
        group.leave()
    }

    // Direction 2: vsockFD -> localFD
    group.enter()
    q.async {
        var buf = [UInt8](repeating: 0, count: 65536)
        while true {
            let n = read(vsockFD, &buf, buf.count)
            if n > 0 {
                let ok = buf.withUnsafeBytes { raw -> Bool in
                    guard let base = raw.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return false }
                    return writeAll(fd: localFD, bytes: base, count: n)
                }
                if !ok { break }
            } else if n < 0 && errno == EINTR {
                continue
            } else {
                break
            }
        }
        shutdown(localFD, SHUT_WR)
        group.leave()
    }

    group.notify(queue: q) {
        relay.finish()
        onClose()
    }
    return relay
}

final class PortForwardDelegate: NSObject, VZVirtioSocketListenerDelegate {
    let hostPort: UInt16
    let onActivity: () -> Void
    let onDelta: (Int) -> Void
    private let lock = NSLock()
    private var relays: [UUID: SocketRelay] = [:]
    private var revoked = false

    init(hostPort: UInt16, onActivity: @escaping () -> Void, onDelta: @escaping (Int) -> Void) {
        self.hostPort = hostPort
        self.onActivity = onActivity
        self.onDelta = onDelta
    }

    func listener(_ listener: VZVirtioSocketListener, shouldAcceptNewConnection connection: VZVirtioSocketConnection, from socketDevice: VZVirtioSocketDevice) -> Bool {
        onActivity()
        lock.lock()
        defer { lock.unlock() }
        guard !revoked, connection.fileDescriptor >= 0 else { return false }
        let hostFD = connectLoopbackTCP(port: hostPort)
        guard hostFD >= 0 else { return false }
        let id = UUID()
        let ended = onDelta
        onDelta(1)
        relays[id] = relayPair(localFD: hostFD, vsockConn: connection) { [weak self] in
            ended(-1)
            self?.removeRelay(id)
        }
        return true
    }

    private func removeRelay(_ id: UUID) {
        lock.lock()
        relays.removeValue(forKey: id)
        lock.unlock()
        onActivity()
    }

    func revoke() {
        lock.lock()
        revoked = true
        let active = relays
        relays.removeAll()
        lock.unlock()
        for relay in active.values { relay.cancel() }
    }
}

final class VZRunner: NSObject, VZVirtualMachineDelegate {
    let config: VZConfig
    let allowBootstrapNat: Bool
    let vmQueue = DispatchQueue(label: "local.cac.vz.vm")
    let stateLock = NSLock()

    var vm: VZVirtualMachine!
    var fsDevice: VZVirtioFileSystemDevice?
    var slotDevices: [Int: VZVirtioFileSystemDevice] = [:]
    var socketDevice: VZVirtioSocketDevice?
    var consoleFileHandle: FileHandle?
    var instanceLockFD: Int32 = -1
    var controlListenFD: Int32 = -1
    var dockerListenFD: Int32 = -1

    var startedAt = Date()
    var lastActivityAt = Date()
    var activeConnections: Int = 0
    var currentShares: [String: ShareSpec] = [:]
    var slotShares: [Int: ShareSpec] = [:]
    var allowedListeners: [UInt16: (VZVirtioSocketListener, PortForwardDelegate)] = [:]
    var stopping = false

    let dockerVsockPort: UInt32 = 2375

    init(config: VZConfig, allowBootstrapNat: Bool) {
        self.config = config
        self.allowBootstrapNat = allowBootstrapNat
        self.currentShares = config.shares ?? [:]
    }

    func touchActivity() {
        stateLock.lock()
        lastActivityAt = Date()
        stateLock.unlock()
    }

    func adjustConnections(_ delta: Int) {
        stateLock.lock()
        activeConnections = max(0, activeConnections + delta)
        lastActivityAt = Date()
        stateLock.unlock()
    }

    private func buildShareObject(_ map: [String: ShareSpec]) -> VZMultipleDirectoryShare {
        var dirs: [String: VZSharedDirectory] = [:]
        for (key, spec) in map {
            guard !key.isEmpty, !key.contains("/"), key != ".", key != ".." else { continue }
            var isDir: ObjCBool = false
            guard FileManager.default.fileExists(atPath: spec.path, isDirectory: &isDir), isDir.boolValue else {
                continue
            }
            let url = URL(fileURLWithPath: spec.path, isDirectory: true)
            dirs[key] = VZSharedDirectory(url: url, readOnly: spec.readOnly)
        }
        return VZMultipleDirectoryShare(directories: dirs)
    }

    func buildConfiguration() throws -> VZVirtualMachineConfiguration {
        let vmCfg = VZVirtualMachineConfiguration()
        let minCPU = VZVirtualMachineConfiguration.minimumAllowedCPUCount
        let maxCPU = VZVirtualMachineConfiguration.maximumAllowedCPUCount
        vmCfg.cpuCount = max(minCPU, min(maxCPU, config.cpus))

        let minMem = VZVirtualMachineConfiguration.minimumAllowedMemorySize
        let maxMem = VZVirtualMachineConfiguration.maximumAllowedMemorySize
        vmCfg.memorySize = max(minMem, min(maxMem, config.memoryBytes))

        let platform = VZGenericPlatformConfiguration()
        let idURL = URL(fileURLWithPath: config.machineIdPath)
        if let existing = try? Data(contentsOf: idURL),
           let id = VZGenericMachineIdentifier(dataRepresentation: existing) {
            platform.machineIdentifier = id
        } else {
            let fresh = VZGenericMachineIdentifier()
            try FileManager.default.createDirectory(at: idURL.deletingLastPathComponent(), withIntermediateDirectories: true)
            try fresh.dataRepresentation.write(to: idURL, options: .atomic)
            chmod(idURL.path, 0o600)
            platform.machineIdentifier = fresh
        }
        vmCfg.platform = platform

        let efi = VZEFIBootLoader()
        let efiURL = URL(fileURLWithPath: config.efiStorePath)
        if FileManager.default.fileExists(atPath: efiURL.path) {
            efi.variableStore = VZEFIVariableStore(url: efiURL)
        } else {
            try FileManager.default.createDirectory(at: efiURL.deletingLastPathComponent(), withIntermediateDirectories: true)
            efi.variableStore = try VZEFIVariableStore(creatingVariableStoreAt: efiURL)
            chmod(efiURL.path, 0o600)
        }
        vmCfg.bootLoader = efi

        var storage: [VZStorageDeviceConfiguration] = []
        let diskAttachment = try VZDiskImageStorageDeviceAttachment(
            url: URL(fileURLWithPath: config.diskPath),
            readOnly: false
        )
        storage.append(VZVirtioBlockDeviceConfiguration(attachment: diskAttachment))

        if let seedPath = config.seedIsoPath, !seedPath.isEmpty, FileManager.default.fileExists(atPath: seedPath) {
            let seedAttachment = try VZDiskImageStorageDeviceAttachment(
                url: URL(fileURLWithPath: seedPath),
                readOnly: true
            )
            storage.append(VZVirtioBlockDeviceConfiguration(attachment: seedAttachment))
        }
        vmCfg.storageDevices = storage

        // Serial console to log file (non-blocking, safe under background daemonization)
        let logURL = URL(fileURLWithPath: config.consoleLogPath)
        try FileManager.default.createDirectory(at: logURL.deletingLastPathComponent(), withIntermediateDirectories: true)
        FileManager.default.createFile(atPath: logURL.path, contents: nil, attributes: [.posixPermissions: 0o600])
        let logFH = try FileHandle(forWritingTo: logURL)
        self.consoleFileHandle = logFH
        let serial = VZVirtioConsoleDeviceSerialPortConfiguration()
        serial.attachment = VZFileHandleSerialPortAttachment(fileHandleForReading: nil, fileHandleForWriting: logFH)
        vmCfg.serialPorts = [serial]

        // VirtioFS devices:
        // 1. "cccare": attached for bootstrap recipe / legacy shares (omitted when slotted runtime has no legacy shares to preserve PCI headroom)
        // 2. "cccare-static": immutable boot-time share (session-files parent dir) — never mutated at runtime
        // 3. "slot-0"..."slot-N": independent per-slot VirtioFS devices (Apple Silicon VZ PCI cap is ~23 VirtioFS devices total; default 16 slots leaves generous headroom)
        var fsDevices: [VZDirectorySharingDeviceConfiguration] = []
        let requestedSlots = max(0, min(20, config.slotCount ?? 0))
        let useSlots = !(allowBootstrapNat && config.bootstrapNat == true) && requestedSlots > 0

        if !useSlots || !currentShares.isEmpty {
            let fsCfg = VZVirtioFileSystemDeviceConfiguration(tag: "cccare")
            fsCfg.share = buildShareObject(currentShares)
            fsDevices.append(fsCfg)
        }

        if let staticMap = config.staticShares, !staticMap.isEmpty {
            let staticCfg = VZVirtioFileSystemDeviceConfiguration(tag: "cccare-static")
            staticCfg.share = buildShareObject(staticMap)
            fsDevices.append(staticCfg)
        }

        if useSlots {
            for idx in 0..<requestedSlots {
                let slotCfg = VZVirtioFileSystemDeviceConfiguration(tag: "slot-\(idx)")
                slotCfg.share = VZMultipleDirectoryShare(directories: [:])
                fsDevices.append(slotCfg)
            }
        }
        vmCfg.directorySharingDevices = fsDevices

        // Virtio vsock
        vmCfg.socketDevices = [VZVirtioSocketDeviceConfiguration()]

        // Virtio hardware RNG
        vmCfg.entropyDevices = [VZVirtioEntropyDeviceConfiguration()]

        // Security invariant: NEVER attach VZNAT unless BOTH config AND CLI flag explicitly enable one-time bootstrap.
        if allowBootstrapNat && config.bootstrapNat == true {
            let net = VZVirtioNetworkDeviceConfiguration()
            net.attachment = VZNATNetworkDeviceAttachment()
            vmCfg.networkDevices = [net]
        } else {
            vmCfg.networkDevices = []
        }

        try vmCfg.validate()
        return vmCfg
    }

    private func acquireInstanceLock() throws {
        let lockPath = config.pidFile + ".lock"
        let lockURL = URL(fileURLWithPath: lockPath)
        try FileManager.default.createDirectory(at: lockURL.deletingLastPathComponent(), withIntermediateDirectories: true)
        let fd = open(lockPath, O_CREAT | O_RDWR, 0o600)
        guard fd >= 0 else {
            throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno), userInfo: [NSLocalizedDescriptionKey: "open(\(lockPath)) failed"])
        }
        if flock(fd, LOCK_EX | LOCK_NB) != 0 {
            let e = errno
            close(fd)
            throw NSError(domain: "VZHelper", code: Int(e), userInfo: [NSLocalizedDescriptionKey: "Another VZHelper instance already owns \(config.pidFile)"])
        }
        instanceLockFD = fd
    }

    func start() throws {
        // Acquire exclusive instance lock BEFORE unlinking sockets or opening the disk!
        try acquireInstanceLock()
        let vmCfg = try buildConfiguration()
        controlListenFD = try createUnixListener(at: config.controlSocketPath, mode: 0o600)
        dockerListenFD = try createUnixListener(at: config.dockerSocketPath, mode: 0o600)

        let pidURL = URL(fileURLWithPath: config.pidFile)
        try FileManager.default.createDirectory(at: pidURL.deletingLastPathComponent(), withIntermediateDirectories: true)
        try "\(getpid())\n".write(to: pidURL, atomically: true, encoding: .utf8)
        chmod(pidURL.path, 0o600)

        vmQueue.sync {
            let machine = VZVirtualMachine(configuration: vmCfg, queue: self.vmQueue)
            machine.delegate = self
            self.vm = machine
            self.slotDevices = [:]
            for dev in machine.directorySharingDevices.compactMap({ $0 as? VZVirtioFileSystemDevice }) {
                if dev.tag == "cccare" {
                    self.fsDevice = dev
                } else if dev.tag.hasPrefix("slot-"), let idx = Int(dev.tag.dropFirst("slot-".count)) {
                    self.slotDevices[idx] = dev
                }
            }
            self.socketDevice = machine.socketDevices.compactMap { $0 as? VZVirtioSocketDevice }.first

            machine.start { result in
                switch result {
                case .success:
                    self.startedAt = Date()
                    self.touchActivity()
                    writeJSON([
                        "event": "started",
                        "pid": Int(getpid()),
                        "bootstrapNat": self.allowBootstrapNat && self.config.bootstrapNat == true
                    ])
                case .failure(let err):
                    self.cleanupFiles()
                    fail("VM failed to start: \(err.localizedDescription)")
                }
            }
        }

        startControlAcceptLoop()
        startDockerAcceptLoop()
        startIdleWatcher()
        installSignalHandlers()
    }

    private func startDockerAcceptLoop() {
        let listenFD = dockerListenFD
        DispatchQueue.global(qos: .userInitiated).async {
            while true {
                let clientFD = accept(listenFD, nil, nil)
                if clientFD < 0 {
                    if errno == EINTR { continue }
                    break
                }
                self.touchActivity()
                self.vmQueue.async {
                    guard let sockDev = self.socketDevice else {
                        close(clientFD)
                        return
                    }
                    sockDev.connect(toPort: self.dockerVsockPort) { result in
                        switch result {
                        case .success(let conn):
                            self.adjustConnections(1)
                            relayPair(localFD: clientFD, vsockConn: conn) {
                                self.adjustConnections(-1)
                            }
                        case .failure:
                            close(clientFD)
                        }
                    }
                }
            }
        }
    }

    private func startControlAcceptLoop() {
        let listenFD = controlListenFD
        DispatchQueue.global(qos: .userInitiated).async {
            while true {
                let clientFD = accept(listenFD, nil, nil)
                if clientFD < 0 {
                    if errno == EINTR { continue }
                    break
                }
                DispatchQueue.global(qos: .userInitiated).async {
                    self.handleControlClient(fd: clientFD)
                }
            }
        }
    }

    private func handleControlClient(fd: Int32) {
        defer { close(fd) }
        var data = Data()
        var buf = [UInt8](repeating: 0, count: 4096)
        while data.count < 1024 * 1024 {
            let n = read(fd, &buf, buf.count)
            if n > 0 {
                data.append(contentsOf: buf[0..<n])
                if data.contains(UInt8(ascii: "\n")) { break }
            } else if n < 0 && errno == EINTR {
                continue
            } else {
                break
            }
        }
        guard let line = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines),
              !line.isEmpty,
              let reqData = line.data(using: .utf8),
              let req = (try? JSONSerialization.jsonObject(with: reqData)) as? [String: Any],
              let op = req["op"] as? String else {
            sendControlReply(fd: fd, ["ok": false, "error": "invalid control request"])
            return
        }
        touchActivity()
        switch op {
        case "status":
            stateLock.lock()
            let shareKeys = Array(currentShares.keys).sorted()
            let activeSlots = Array(slotShares.keys).sorted()
            let totalSlots = slotDevices.count
            let ports = allowedListeners.keys.map { Int($0) }.sorted()
            let conns = activeConnections
            let uptime = Int(Date().timeIntervalSince(startedAt))
            let idle = Int(Date().timeIntervalSince(lastActivityAt))
            stateLock.unlock()
            var vmState = "unknown"
            vmQueue.sync {
                switch self.vm.state {
                case .running: vmState = "running"
                case .starting: vmState = "starting"
                case .stopping: vmState = "stopping"
                case .stopped: vmState = "stopped"
                case .paused: vmState = "paused"
                default: vmState = "other"
                }
            }
            sendControlReply(fd: fd, [
                "ok": true,
                "state": vmState,
                "pid": Int(getpid()),
                "uptimeSec": uptime,
                "idleSec": idle,
                "shares": shareKeys,
                "slotCount": totalSlots,
                "activeSlots": activeSlots,
                "allowedPorts": ports,
                "activeConnections": conns,
                "bootstrapNat": allowBootstrapNat && config.bootstrapNat == true
            ])

        case "set_slot":
            guard let slot = req["slot"] as? Int,
                  let path = req["path"] as? String, !path.isEmpty else {
                sendControlReply(fd: fd, ["ok": false, "error": "missing slot or path"])
                return
            }
            let ro = (req["readOnly"] as? Bool) ?? true
            var isDir: ObjCBool = false
            guard FileManager.default.fileExists(atPath: path, isDirectory: &isDir), isDir.boolValue else {
                sendControlReply(fd: fd, ["ok": false, "error": "directory not found: \(path)"])
                return
            }
            let spec = ShareSpec(path: path, readOnly: ro)
            let result: (Bool, Bool, String?) = vmQueue.sync {
                guard let dev = self.slotDevices[slot] else {
                    return (false, false, "slot \(slot) unavailable")
                }
                stateLock.lock()
                defer { stateLock.unlock() }
                if self.slotShares[slot] == spec {
                    return (true, false, nil)
                }
                let url = URL(fileURLWithPath: path, isDirectory: true)
                dev.share = VZSingleDirectoryShare(directory: VZSharedDirectory(url: url, readOnly: ro))
                self.slotShares[slot] = spec
                return (true, true, nil)
            }
            if result.0 {
                sendControlReply(fd: fd, ["ok": true, "slot": slot, "changed": result.1])
            } else {
                sendControlReply(fd: fd, ["ok": false, "error": result.2 ?? "set_slot failed"])
            }

        case "clear_slot":
            guard let slot = req["slot"] as? Int else {
                sendControlReply(fd: fd, ["ok": false, "error": "missing slot"])
                return
            }
            let ok: Bool = vmQueue.sync {
                guard let dev = self.slotDevices[slot] else { return false }
                stateLock.lock()
                defer { stateLock.unlock() }
                if self.slotShares[slot] != nil {
                    dev.share = VZMultipleDirectoryShare(directories: [:])
                    self.slotShares.removeValue(forKey: slot)
                }
                return true
            }
            if ok {
                sendControlReply(fd: fd, ["ok": true, "slot": slot])
            } else {
                sendControlReply(fd: fd, ["ok": false, "error": "slot \(slot) unavailable"])
            }

        case "sync_shares":
            guard let rawShares = req["shares"] as? [String: [String: Any]] else {
                sendControlReply(fd: fd, ["ok": false, "error": "missing shares object"])
                return
            }
            var next: [String: ShareSpec] = [:]
            for (k, v) in rawShares {
                guard let p = v["path"] as? String, !p.isEmpty else { continue }
                let ro = (v["readOnly"] as? Bool) ?? true
                next[k] = ShareSpec(path: p, readOnly: ro)
            }
            let changed = vmQueue.sync {
                stateLock.lock()
                defer { stateLock.unlock() }
                guard let fsDevice, currentShares != next else { return false }
                fsDevice.share = buildShareObject(next)
                currentShares = next
                return true
            }
            sendControlReply(fd: fd, ["ok": true, "count": next.count, "changed": changed])

        case "allow_port":
            guard let portNum = req["hostPort"] as? Int, portNum >= 1024, portNum <= 65535 else {
                sendControlReply(fd: fd, ["ok": false, "error": "invalid hostPort (1024-65535 required)"])
                return
            }
            let port = UInt16(portNum)
            let registered = vmQueue.sync {
                guard let device = self.socketDevice else { return false }
                stateLock.lock()
                let already = allowedListeners[port] != nil
                stateLock.unlock()
                if !already {
                    let delegate = PortForwardDelegate(
                        hostPort: port,
                        onActivity: { [weak self] in self?.touchActivity() },
                        onDelta: { [weak self] d in self?.adjustConnections(d) }
                    )
                    let listener = VZVirtioSocketListener()
                    listener.delegate = delegate
                    device.setSocketListener(listener, forPort: UInt32(port))
                    stateLock.lock()
                    allowedListeners[port] = (listener, delegate)
                    stateLock.unlock()
                }
                return true
            }
            guard registered else {
                sendControlReply(fd: fd, ["ok": false, "error": "socket device unavailable"])
                return
            }
            sendControlReply(fd: fd, ["ok": true, "vsockPort": Int(port)])

        case "revoke_port":
            guard let portNum = req["hostPort"] as? Int, portNum >= 1024, portNum <= 65535 else {
                sendControlReply(fd: fd, ["ok": false, "error": "invalid hostPort"])
                return
            }
            let port = UInt16(portNum)
            vmQueue.sync {
                self.socketDevice?.removeSocketListener(forPort: UInt32(port))
                stateLock.lock()
                let entry = allowedListeners.removeValue(forKey: port)
                stateLock.unlock()
                entry?.1.revoke()
            }
            sendControlReply(fd: fd, ["ok": true])

        case "guest_rpc":
            let portNum = (req["port"] as? Int) ?? 2376
            guard portNum >= 1024, portNum <= 65535, let payload = req["payload"] else {
                sendControlReply(fd: fd, ["ok": false, "error": "invalid guest_rpc args"])
                return
            }
            guard let payloadBytes = try? JSONSerialization.data(withJSONObject: payload) else {
                sendControlReply(fd: fd, ["ok": false, "error": "cannot encode payload"])
                return
            }
            let sem = DispatchSemaphore(value: 0)
            var replyObj: [String: Any] = ["ok": false, "error": "guest_rpc timeout"]
            vmQueue.async {
                guard let sockDev = self.socketDevice else {
                    replyObj = ["ok": false, "error": "vsock device unavailable"]
                    sem.signal()
                    return
                }
                sockDev.connect(toPort: UInt32(portNum)) { result in
                    switch result {
                    case .failure(let err):
                        replyObj = ["ok": false, "error": err.localizedDescription]
                        sem.signal()
                    case .success(let conn):
                        DispatchQueue.global(qos: .userInitiated).async {
                            defer { conn.close(); sem.signal() }
                            let gfd = conn.fileDescriptor
                            var lineData = payloadBytes
                            lineData.append(UInt8(ascii: "\n"))
                            let wrote = lineData.withUnsafeBytes { raw -> Bool in
                                guard let base = raw.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return false }
                                return writeAll(fd: gfd, bytes: base, count: lineData.count)
                            }
                            guard wrote else {
                                replyObj = ["ok": false, "error": "write failed"]
                                return
                            }
                            shutdown(gfd, SHUT_WR)
                            var resp = Data()
                            var rbuf = [UInt8](repeating: 0, count: 4096)
                            while resp.count < 262144 {
                                let n = read(gfd, &rbuf, rbuf.count)
                                if n > 0 {
                                    resp.append(contentsOf: rbuf[0..<n])
                                    if resp.contains(UInt8(ascii: "\n")) { break }
                                } else if n < 0 && errno == EINTR {
                                    continue
                                } else {
                                    break
                                }
                            }
                            if let parsed = (try? JSONSerialization.jsonObject(with: resp)) as? [String: Any] {
                                replyObj = parsed
                            } else {
                                replyObj = ["ok": true, "raw": String(data: resp, encoding: .utf8) ?? ""]
                            }
                        }
                    }
                }
            }
            _ = sem.wait(timeout: .now() + .seconds(10))
            sendControlReply(fd: fd, replyObj)

        case "stop":
            sendControlReply(fd: fd, ["ok": true, "stopping": true])
            requestGracefulStop()

        default:
            sendControlReply(fd: fd, ["ok": false, "error": "unknown op: \(op)"])
        }
    }

    private func sendControlReply(fd: Int32, _ obj: [String: Any]) {
        guard var data = try? JSONSerialization.data(withJSONObject: obj) else { return }
        data.append(UInt8(ascii: "\n"))
        data.withUnsafeBytes { raw in
            guard let base = raw.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return }
            _ = writeAll(fd: fd, bytes: base, count: data.count)
        }
    }

    private var idleTimer: DispatchSourceTimer?

    private func startIdleWatcher() {
        guard let timeout = config.idleTimeoutSeconds, timeout > 0 else { return }
        let timer = DispatchSource.makeTimerSource(queue: DispatchQueue.global(qos: .utility))
        timer.schedule(deadline: .now() + .seconds(15), repeating: .seconds(15))
        timer.setEventHandler { [weak self] in
            guard let self = self else { return }
            self.stateLock.lock()
            let idle = Int(Date().timeIntervalSince(self.lastActivityAt))
            let busy = self.activeConnections > 0 || !self.allowedListeners.isEmpty || self.stopping
            self.stateLock.unlock()
            if !busy && idle >= timeout {
                writeJSON(["event": "idle_stop", "idleSec": idle])
                self.requestGracefulStop()
            }
        }
        timer.resume()
        self.idleTimer = timer
    }

    private var sigIntSource: DispatchSourceSignal?
    private var sigTermSource: DispatchSourceSignal?

    private func installSignalHandlers() {
        signal(SIGINT, SIG_IGN)
        signal(SIGTERM, SIG_IGN)
        signal(SIGPIPE, SIG_IGN)

        let intSrc = DispatchSource.makeSignalSource(signal: SIGINT, queue: .main)
        intSrc.setEventHandler { [weak self] in self?.requestGracefulStop() }
        intSrc.resume()
        self.sigIntSource = intSrc

        let termSrc = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
        termSrc.setEventHandler { [weak self] in self?.requestGracefulStop() }
        termSrc.resume()
        self.sigTermSource = termSrc
    }

    func requestGracefulStop() {
        stateLock.lock()
        if stopping { stateLock.unlock(); return }
        stopping = true
        stateLock.unlock()

        vmQueue.async {
            if self.vm.canRequestStop {
                do {
                    try self.vm.requestStop()
                } catch {
                    self.vm.stop { _ in
                        self.cleanupFiles()
                        exit(0)
                    }
                    return
                }
            }
            // Fallback hard stop if guest does not power off within 15s
            self.vmQueue.asyncAfter(deadline: .now() + .seconds(15)) {
                if self.vm.canStop {
                    self.vm.stop { _ in
                        self.cleanupFiles()
                        exit(0)
                    }
                } else {
                    self.cleanupFiles()
                    exit(0)
                }
            }
        }
    }

    func guestDidStop(_ virtualMachine: VZVirtualMachine) {
        writeJSON(["event": "stopped"])
        cleanupFiles()
        exit(0)
    }

    func virtualMachine(_ virtualMachine: VZVirtualMachine, didStopWithError error: Error) {
        writeJSON(["event": "error", "message": error.localizedDescription])
        cleanupFiles()
        exit(1)
    }

    func cleanupFiles() {
        if controlListenFD >= 0 { close(controlListenFD); controlListenFD = -1 }
        if dockerListenFD >= 0 { close(dockerListenFD); dockerListenFD = -1 }
        unlink(config.controlSocketPath)
        unlink(config.dockerSocketPath)
        unlink(config.pidFile)
        try? consoleFileHandle?.close()
    }
}

// MARK: - CLI Entrypoint

let args = Array(CommandLine.arguments.dropFirst())
guard let cmd = args.first else {
    fail("usage: VZHelper check | VZHelper run --config <path> [--allow-bootstrap-nat]", code: 2)
}

switch cmd {
case "check":
    writeJSON([
        "available": true,
        "minCPU": VZVirtualMachineConfiguration.minimumAllowedCPUCount,
        "maxCPU": VZVirtualMachineConfiguration.maximumAllowedCPUCount,
        "minMemory": VZVirtualMachineConfiguration.minimumAllowedMemorySize,
        "maxMemory": VZVirtualMachineConfiguration.maximumAllowedMemorySize
    ])
    exit(0)

case "run":
    var configPath: String?
    var allowBootstrapNat = false
    var i = 1
    while i < args.count {
        if args[i] == "--config", i + 1 < args.count {
            configPath = args[i + 1]
            i += 2
        } else if args[i] == "--allow-bootstrap-nat" {
            allowBootstrapNat = true
            i += 1
        } else {
            fail("unknown argument: \(args[i])", code: 2)
        }
    }
    guard let path = configPath else {
        fail("missing --config <path>", code: 2)
    }
    do {
        let data = try Data(contentsOf: URL(fileURLWithPath: path))
        let cfg = try JSONDecoder().decode(VZConfig.self, from: data)
        let runner = VZRunner(config: cfg, allowBootstrapNat: allowBootstrapNat)
        try runner.start()
        dispatchMain()
    } catch {
        fail(error.localizedDescription)
    }

default:
    fail("unknown command: \(cmd)", code: 2)
}
