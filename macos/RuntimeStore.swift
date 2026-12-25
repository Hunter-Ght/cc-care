import Foundation
import CryptoKit

struct RuntimeStore {
    static func prepare(source:URL, root:URL = URL(fileURLWithPath:NSHomeDirectory()+"/.cac/desktop-runtimes",isDirectory:true), checkCancellation:()throws->Void = {try Task.checkCancellation()}, processBirth:(()throws->String)? = nil) throws -> URL {
        let fm=FileManager.default
        let id=try String(contentsOf:source.appendingPathComponent("runtime-id"),encoding:.utf8)
        let manifest=try Data(contentsOf:source.appendingPathComponent("runtime-manifest.json"))
        guard id.count==64,id.allSatisfy({$0.isHexDigit}),SHA256.hash(data:manifest).map({String(format:"%02x",$0)}).joined()==id,let records=(try JSONSerialization.jsonObject(with:manifest)) as? [String:String] else {throw CocoaError(.fileReadCorruptFile)}
        let destination=root.appendingPathComponent(id)
        func relativeFile(_ root:URL,_ name:String)throws->URL {
            guard !name.hasPrefix("/"),!name.split(separator:"/").contains("..") else {throw CocoaError(.fileReadCorruptFile)}
            let file=root.appendingPathComponent(name)
            guard try file.resourceValues(forKeys:[.isSymbolicLinkKey]).isSymbolicLink != true else {throw CocoaError(.fileReadCorruptFile)}
            return file
        }
        func readAndHash(_ file:URL,to destination:URL?) throws -> String {
            let reader=try FileHandle(forReadingFrom:file);defer {try? reader.close()}
            var writer:FileHandle?
            if let destination {
                try fm.createDirectory(at:destination.deletingLastPathComponent(),withIntermediateDirectories:true,attributes:[.posixPermissions:0o700])
                guard fm.createFile(atPath:destination.path,contents:nil,attributes:[.posixPermissions:0o600]) else {throw CocoaError(.fileWriteUnknown)}
                writer=try FileHandle(forWritingTo:destination)
            }
            defer {try? writer?.close()}
            var hash=SHA256()
            while let data=try reader.read(upToCount:1024*1024),!data.isEmpty {try checkCancellation();hash.update(data:data);try writer?.write(contentsOf:data)}
            return hash.finalize().map({String(format:"%02x",$0)}).joined()
        }
        // Clone (APFS shares the blocks with the App) and hash the clone itself;
        // anything else, e.g. another volume, falls back to the streamed copy.
        // The quarantine flag is dropped like the streamed copy never carried it.
        func cloneAndHash(_ file:URL,to destination:URL) throws -> String {
            try fm.createDirectory(at:destination.deletingLastPathComponent(),withIntermediateDirectories:true,attributes:[.posixPermissions:0o700])
            if clonefile(file.path,destination.path,UInt32(CLONE_NOFOLLOW|CLONE_NOOWNERCOPY))==0 {
                _=removexattr(destination.path,"com.apple.quarantine",XATTR_NOFOLLOW)
                return try readAndHash(destination,to:nil)
            }
            return try readAndHash(file,to:destination)
        }
        if !fm.fileExists(atPath:destination.path) {
            try fm.createDirectory(at:root,withIntermediateDirectories:true,attributes:[.posixPermissions:0o700])
            let stage=root.appendingPathComponent(UUID().uuidString)
            try fm.createDirectory(at:stage,withIntermediateDirectories:false,attributes:[.posixPermissions:0o700])
            do {
                for (name,expected) in records {
                    try checkCancellation()
                    let original=try relativeFile(source,name),target=stage.appendingPathComponent(name)
                    guard try cloneAndHash(original,to:target)==expected else {throw CocoaError(.fileReadCorruptFile)}
                    let mode=(try fm.attributesOfItem(atPath:original.path)[.posixPermissions] as? NSNumber)?.intValue ?? 0o600
                    try fm.setAttributes([.posixPermissions:mode],ofItemAtPath:target.path)
                }
                try manifest.write(to:stage.appendingPathComponent("runtime-manifest.json"));try Data(id.utf8).write(to:stage.appendingPathComponent("runtime-id"))
                try fm.moveItem(at:stage,to:destination)
            } catch {try? fm.removeItem(at:stage);throw error}
        } else {
            for (name,expected) in records {try checkCancellation();guard try readAndHash(relativeFile(destination,name),to:nil)==expected else {throw CocoaError(.fileReadCorruptFile)}}
        }
        // Older snapshots predate storage management. Publish this live App's
        // runtime so cleanup cannot remove a cached runtime between commands.
        let leases=root.appendingPathComponent("leases",isDirectory:true)
        try fm.createDirectory(at:leases,withIntermediateDirectories:true,attributes:[.posixPermissions:0o700])
        let lease=leases.appendingPathComponent("\(ProcessInfo.processInfo.processIdentifier).json")
        let started:String
        if let processBirth {started=try processBirth()} else {
            let p=Process();p.executableURL=destination.appendingPathComponent("core/runtime/native/process-identity");p.arguments=[String(ProcessInfo.processInfo.processIdentifier)]
            let pipe=Pipe();p.standardOutput=pipe;p.standardError=FileHandle.nullDevice;p.standardInput=FileHandle.nullDevice
            try p.run();let deadline=DispatchWorkItem {if p.isRunning {p.terminate()}}
            DispatchQueue.global().asyncAfter(deadline:.now()+5,execute:deadline);defer {deadline.cancel()}
            let data=pipe.fileHandleForReading.readDataToEndOfFile();p.waitUntilExit()
            guard p.terminationStatus==0,let value=String(data:data,encoding:.utf8) else {throw CocoaError(.fileReadCorruptFile)}
            started=value.trimmingCharacters(in:.whitespacesAndNewlines)
        }
        guard started.range(of:#"^proc-start:[1-9][0-9]*:(?:0|[1-9][0-9]{0,5})$"#,options:.regularExpression) != nil else {throw CocoaError(.fileReadCorruptFile)}
        let bytes=try JSONSerialization.data(withJSONObject:["pid":ProcessInfo.processInfo.processIdentifier,"birth":started,"runtime":destination.path])
        try bytes.write(to:lease,options:.atomic)
        try fm.setAttributes([.posixPermissions:0o600],ofItemAtPath:lease.path)
        // Reader/writer admission: publish first, then check the mutation lock.
        // A cleanup already in progress must finish before we use the copy;
        // a later cleanup sees our published live lease during its fresh scan.
        let mutation=root.deletingLastPathComponent().appendingPathComponent("environment-sessions/mutation.lock")
        guard !fm.fileExists(atPath:mutation.path) else {throw NSError(domain:"CCCareStorage",code:1,userInfo:[NSLocalizedDescriptionKey:"另一项存储或环境操作正在进行，请稍后重试。"]) }
        // Cleanup may have finished after the first hash check but before this
        // lease was published. Never return a now-detached runtime directory.
        guard try Data(contentsOf:destination.appendingPathComponent("runtime-manifest.json"))==manifest,
              try String(contentsOf:destination.appendingPathComponent("runtime-id"),encoding:.utf8)==id else {throw CocoaError(.fileReadCorruptFile)}
        return destination
    }
}
