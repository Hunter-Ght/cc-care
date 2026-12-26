import SwiftUI
import AppKit
import UniformTypeIdentifiers

enum StrictHostBridgeTier:String,CaseIterable,Identifiable {
    case isolated
    case hybrid
    case fullHost = "full-host"
    var id:String {rawValue}
    var title:String {
        switch self {
        case .isolated:return "仅容器隔离"
        case .hybrid:return "混合增强"
        case .fullHost:return "全本机执行"
        }
    }
    var badge:String? {
        self == .hybrid ? "推荐" : nil
    }
    var icon:String {
        switch self {
        case .isolated:return "lock.shield"
        case .hybrid:return "terminal"
        case .fullHost:return "desktopcomputer"
        }
    }
    var caption:String {
        switch self {
        case .isolated:return "最严隔离，不出容器"
        case .hybrid:return "原生改项目 + 本机命令行"
        case .fullHost:return "全部文件与命令走本机"
        }
    }
    var detail:String {
        switch self {
        case .isolated:return "已关闭本机通道：容器内无法调用本机 Git、开发工具链或项目外文件，所有操作留在隔离容器内。"
        case .hybrid:return "推荐默认：项目内文件继续走原生工具（完整保留 Cindy 与 VSCode 的文件对比与检查点回滚），命令行统一走本机通道（停用容器内 Bash 避免试错），并可按需读取项目外目录。"
        case .fullHost:return "所有文件与命令统一走本机通道，零双环境割裂，适合跨项目频繁读写或不在意 Cindy 原生 Diff 视图的场景（注意：Cindy 原生文件 Diff 视图与检查点回滚不可用，Git 回滚仍可用）。"
        }
    }
}

struct StrictHostBridgeConfig:Equatable {
    let enabled:Bool
    let mode:String
    let allowCommands:Bool
    let unifyHostShell:Bool
    let commandScope:String
    let allowExternalRead:Bool
    let allowExternalWrite:Bool
    let autoFullHostForHomeCwd:Bool
    let protectCredentialFiles:Bool
    let mcpProxyCount:Int
    var tier:StrictHostBridgeTier {
        if !enabled {return .isolated}
        return mode == "full-host" ? .fullHost : .hybrid
    }
    static let defaults=StrictHostBridgeConfig(enabled:true,mode:"hybrid",allowCommands:true,unifyHostShell:true,commandScope:"any-non-sensitive",allowExternalRead:true,allowExternalWrite:false,autoFullHostForHomeCwd:true,protectCredentialFiles:true,mcpProxyCount:0)
    init(enabled:Bool,mode:String,allowCommands:Bool,unifyHostShell:Bool=true,commandScope:String,allowExternalRead:Bool,allowExternalWrite:Bool,autoFullHostForHomeCwd:Bool,protectCredentialFiles:Bool,mcpProxyCount:Int) {
        self.enabled=enabled;self.mode=mode;self.allowCommands=allowCommands;self.unifyHostShell=unifyHostShell;self.commandScope=commandScope
        self.allowExternalRead=allowExternalRead;self.allowExternalWrite=allowExternalWrite
        self.autoFullHostForHomeCwd=autoFullHostForHomeCwd;self.protectCredentialFiles=protectCredentialFiles;self.mcpProxyCount=mcpProxyCount
    }
    init(_ v:[String:Any]) {
        enabled=v["enabled"] as? Bool ?? true
        mode=(v["mode"] as? String)=="full-host" ? "full-host":"hybrid"
        allowCommands=v["allowCommands"] as? Bool ?? true
        unifyHostShell=v["unifyHostShell"] as? Bool ?? true
        commandScope=(v["commandScope"] as? String)=="project-only" ? "project-only":"any-non-sensitive"
        allowExternalRead=v["allowExternalRead"] as? Bool ?? true
        allowExternalWrite=v["allowExternalWrite"] as? Bool ?? false
        autoFullHostForHomeCwd=v["autoFullHostForHomeCwd"] as? Bool ?? true
        protectCredentialFiles=v["protectCredentialFiles"] as? Bool ?? true
        mcpProxyCount=(v["mcpProxies"] as? [[String:Any]] ?? []).filter{($0["enabled"] as? Bool) != false}.count
    }
}

struct StrictExtraMount:Equatable,Identifiable {
    var id:String {path}
    let path:String
    let readOnly:Bool
    init(path:String,readOnly:Bool) {self.path=path;self.readOnly=readOnly}
    init?(_ v:[String:Any]) {
        guard let p=v["path"] as? String,!p.isEmpty else{return nil}
        path=p;readOnly=v["readOnly"] as? Bool ?? true
    }
}

struct StrictVZStatus:Equatable {
    let supported:Bool, available:Bool, prepared:Bool, needsRebuild:Bool, running:Bool, baseImageReady:Bool, hasPreviousBackup:Bool
    let migrationReady:Bool, migrationReason:String
    let uname:String, reason:String
    let memoryGiB:Int, cpus:Int, idleTimeoutSeconds:Int
    static let empty=StrictVZStatus(supported:false,available:false,prepared:false,needsRebuild:false,running:false,baseImageReady:false,hasPreviousBackup:false,migrationReady:false,migrationReason:"",uname:"",reason:"",memoryGiB:2,cpus:4,idleTimeoutSeconds:600)
    init(supported:Bool,available:Bool,prepared:Bool,needsRebuild:Bool=false,running:Bool,baseImageReady:Bool,hasPreviousBackup:Bool=false,migrationReady:Bool=false,migrationReason:String="",uname:String,reason:String,memoryGiB:Int,cpus:Int,idleTimeoutSeconds:Int) {
        self.supported=supported;self.available=available;self.prepared=prepared;self.needsRebuild=needsRebuild;self.running=running;self.baseImageReady=baseImageReady;self.hasPreviousBackup=hasPreviousBackup
        self.migrationReady=migrationReady;self.migrationReason=migrationReason
        self.uname=uname;self.reason=reason;self.memoryGiB=memoryGiB;self.cpus=cpus;self.idleTimeoutSeconds=idleTimeoutSeconds
    }
    init(_ v:[String:Any]) {
        supported=v["supported"] as? Bool==true
        available=v["available"] as? Bool==true
        prepared=v["prepared"] as? Bool==true
        needsRebuild=v["needsRebuild"] as? Bool==true
        running=v["running"] as? Bool==true
        baseImageReady=v["baseImageReady"] as? Bool==true
        hasPreviousBackup=v["hasPreviousBackup"] as? Bool==true
        migrationReady=v["migrationReady"] as? Bool==true
        migrationReason=v["migrationReason"] as? String ?? ""
        uname=v["uname"] as? String ?? ""
        reason=v["reason"] as? String ?? ""
        let st=v["settings"] as? [String:Any]
        memoryGiB=st?["memoryGiB"] as? Int ?? 2
        cpus=st?["cpus"] as? Int ?? 4
        idleTimeoutSeconds=st?["idleTimeoutSeconds"] as? Int ?? 600
    }
}

struct StrictVZStorage:Equatable {
    let exists:Bool
    let diskBytes:Int64
    let baseImageBytes:Int64
    let totalBytes:Int64
    static let empty=StrictVZStorage(exists:false,diskBytes:0,baseImageBytes:0,totalBytes:0)
    init(exists:Bool,diskBytes:Int64,baseImageBytes:Int64,totalBytes:Int64) {
        self.exists=exists;self.diskBytes=diskBytes;self.baseImageBytes=baseImageBytes;self.totalBytes=totalBytes
    }
    init(_ v:[String:Any]) {
        exists=v["exists"] as? Bool==true
        diskBytes=(v["diskBytes"] as? NSNumber)?.int64Value ?? 0
        baseImageBytes=(v["baseImageBytes"] as? NSNumber)?.int64Value ?? 0
        totalBytes=(v["totalBytes"] as? NSNumber)?.int64Value ?? 0
    }
    var otherBytes:Int64 {max(0,totalBytes-diskBytes-baseImageBytes)}
}

// Strict mode (experimental): Claude CLI in a container whose only exit is this
// environment's Guard. The switch only shows the entry; the core checks the
// container runtime, image and protection again on every launch.
struct StrictStatus:Equatable {
    let available:Bool, imageReady:Bool, verified:Bool, context:String, reason:String, claudeVersion:String, runtimeVersion:String, networkRevision:String
    let sessionCount:Int
    let workloadCount:Int
    let outdatedSessionCount:Int
    let selfTest:StrictSelfTest?
    let identityHostname:String, identityUsername:String
    let backend:String
    /// The Linux Claude is stored outside the image (container-cli.cjs) and checked separately.
    let claudeBinaryReady:Bool, claudeReason:String
    let hostBridge:StrictHostBridgeConfig
    let extraMounts:[StrictExtraMount]
    let vz:StrictVZStatus
    let vzStorage:StrictVZStorage
    init?(_ v:[String:Any]) {
        guard let available=v["available"] as? Bool else{return nil}
        self.available=available;imageReady=v["imageReady"] as? Bool==true;verified=v["verified"] as? Bool==true
        context=v["context"] as? String ?? "";reason=v["reason"] as? String ?? "";claudeVersion=v["claudeVersion"] as? String ?? ""
        runtimeVersion=v["runtimeVersion"] as? String ?? ""
        networkRevision=v["networkRevision"] as? String ?? ""
        let rows=v["sessions"] as? [[String:Any]] ?? []
        sessionCount=rows.count
        workloadCount=rows.filter{$0["workload"] as? Bool==true}.count
        outdatedSessionCount=rows.filter{$0["outdated"] as? Bool==true}.count
        selfTest=(v["selfTest"] as? [String:Any]).flatMap(StrictSelfTest.init)
        let id=v["identity"] as? [String:Any]
        identityHostname=id?["hostname"] as? String ?? ""
        identityUsername=id?["username"] as? String ?? ""
        backend=v["backend"] as? String ?? "native"
        claudeBinaryReady=v["claudeBinaryReady"] as? Bool ?? (v["imageReady"] as? Bool==true)
        claudeReason=v["claudeReason"] as? String ?? ""
        hostBridge=(v["hostBridge"] as? [String:Any]).map(StrictHostBridgeConfig.init) ?? .defaults
        extraMounts=(v["extraMounts"] as? [[String:Any]] ?? []).compactMap(StrictExtraMount.init)
        vz=(v["vz"] as? [String:Any]).map(StrictVZStatus.init) ?? .empty
        vzStorage=(v["vzStorage"] as? [String:Any]).map(StrictVZStorage.init) ?? .empty
    }
    /// Image and the selected Linux Claude program are both ready.
    var containerReady:Bool {imageReady && claudeBinaryReady}
    var runtimeTitle:String {context=="embedded-vz" ? "内置 Apple 虚拟机":context=="orbstack" ? "OrbStack":context=="desktop-linux" ? "Docker Desktop":"未找到"}
}

/// Result of the in-container isolation checks, valid for the current image only.
struct StrictSelfTest:Equatable {
    let passed:Bool, complete:Bool, failed:[String], unknown:[String], checkedAt:Date?
    init?(_ v:[String:Any]) {
        guard let passed=v["passed"] as? Bool else{return nil}
        self.passed=passed;complete=v["complete"] as? Bool==true;failed=v["failed"] as? [String] ?? [];unknown=v["unknown"] as? [String] ?? []
        checkedAt=(v["checkedAt"] as? String).flatMap(Self.parse)
    }
    private static func parse(_ text:String)->Date? {
        let plain=ISO8601DateFormatter(),fractional=ISO8601DateFormatter()
        fractional.formatOptions=[.withInternetDateTime,.withFractionalSeconds]
        return fractional.date(from:text) ?? plain.date(from:text)
    }
    static let labels=["capabilities":"容器没有特权","non-root":"不是 root 用户","single-interface":"只有一个网卡","default-route":"没有默认路由","direct-tcp-ip":"直连 IP","direct-tcp-dns":"直连 DNS（TCP）","direct-dot":"直连 DoT（853）","direct-udp":"直连 UDP","system-dns":"系统域名解析","dns-resolver":"容器 DNS 指向","global-ipv6":"公网 IPv6","link-local-metadata":"云元数据地址（169.254.169.254）","host-name":"访问 Mac 主机","host-proxy-ports":"宿主机代理端口","runtime-socket":"容器软件控制接口"]
    var failedTitles:String {(failed+unknown).map{Self.labels[$0] ?? $0}.joined(separator:"、")}
    var when:String {checkedAt.map{$0.formatted(date:.abbreviated,time:.shortened)} ?? "时间未知"}
}

extension Controller {
    func refreshStrictStatus() {guard !busy else{return};run(["desktop","strict-status",env])}
    /// Workbench read: background, read-only, never starts the container runtime.
    /// Without force it reuses a status younger than 30 seconds.
    func refreshStrictStatusInBackground(force:Bool=false) {
        guard isContainerBackend,!strictChecking,!busy else{return}
        if !force,let last=strictCheckedAt,Date().timeIntervalSince(last)>=0,Date().timeIntervalSince(last)<30 {return}
        let selected=env;strictChecking=true
        readInBackground(["desktop","strict-status",selected]) {json in
            self.strictChecking=false
            guard let json,self.env==selected,!self.busy else{return}
            if self.consumeStrictResult(["desktop","strict-status",selected],json) {self.strictCheckedAt=Date()}
        }
    }
    /// One line for the workbench and the runtime page: what keeps the isolated container from opening, if anything.
    var strictReadiness:(title:String,detail:String,tone:CareTone,fix:StrictFix?) {
        guard let s=strictStatus else {return (strictChecking ? "正在检查容器…":"还没有检查容器","只读取状态，不会启动容器软件。",.neutral,strictChecking ? nil:.recheck)}
        if s.context=="embedded-vz" && s.vz.needsRebuild {
            return ("内置 Apple 虚拟机有组件更新","本地镜像已缓存，更新约 2 分钟，保留设备身份与登录。",.attention,.prepareVZ)
        }
        if !s.available {
            let boundLegacy = !s.context.isEmpty && s.context != "embedded-vz"
            if boundLegacy {
                if s.sessionCount > 0 {
                    return ("\(s.runtimeTitle) 没有运行且有未核对的旧会话","请先打开 \(s.runtimeTitle) 核对或停止该环境的遗留容器，再点“重新检查”；确认退出后即可切换到内置 Apple 虚拟机。",.attention,.recheck)
                }
                if s.vz.supported && s.vz.migrationReady {
                    return ("\(s.runtimeTitle) 没有运行","内置 Apple 虚拟机已就绪，可直接一键切换到内置虚拟机（保留宿主机设备身份与登录），或打开 \(s.runtimeTitle) 后重试。",.attention,.migrateVZ)
                }
                if s.vz.supported && s.vz.available {
                    let detail = (s.vz.prepared && !s.vz.migrationReady && !s.vz.migrationReason.isEmpty)
                        ? "\(s.vz.migrationReason)；也可打开 \(s.runtimeTitle) 后点“重新检查”。"
                        : "可以打开 \(s.runtimeTitle) 后点“重新检查”，或先准备内置 Apple 虚拟机再一键切换。"
                    return ("\(s.runtimeTitle) 没有运行",detail,.attention,.prepareVZ)
                }
            } else if s.vz.supported && s.vz.available {
                return (
                    s.vz.needsRebuild ? "内置 Apple 虚拟机有组件更新":"需要准备内置 Apple 虚拟机",
                    s.vz.needsRebuild ? "本地镜像已缓存，更新约 2 分钟，保留设备身份与登录。":s.vz.baseImageReady ? "Debian 13 基础镜像已就绪，点击即可初始化内置 Apple 虚拟机。":"所有环境共用一次，首次下载 Debian 13 镜像约 230 MB，不用另装第三方软件。",
                    .attention,
                    .prepareVZ
                )
            }
            return ("隔离容器软件没有运行",s.reason.isEmpty ? "请先准备内置 Apple 虚拟机后重试。":s.reason,.attention,.recheck)
        }
        if !s.imageReady {return ("还需要准备隔离容器镜像","首次准备需要下载系统组件和 Linux 版 Claude 程序，约 10–30 分钟。准备好之前，终端、Cindy 和 VSCode 打不开这个环境的 Claude。",.attention,.prepare)}
        if !s.claudeBinaryReady {return ("还需要下载容器里的 Claude 程序",(s.claudeReason.isEmpty ? "":s.claudeReason+"。")+"约 200 MB；网速慢时可以导入从别的电脑拷来的程序文件。",.attention,.prepare)}
        if s.outdatedSessionCount>0 && !backgroundNeedsUpdate {
            return ("有 \(s.outdatedSessionCount) 个旧会话容器尚未应用最新配置","更新或调整本机桥接前启动的 Cindy／终端任务仍在旧容器里。可等它空闲自动退出，或点右侧重启旧容器——原有 Cindy 任务下一条消息会自动用新版接续并获得本机能力桥接（无需新开任务）。",.attention,.restartOutdated)
        }
        if s.sessionCount>0 {
            let desc = s.workloadCount > 0 ? "有 \(s.workloadCount) 个隔离容器任务" : "有 \(s.sessionCount) 个隔离容器"
            return ("隔离容器运行中","这个环境\(desc)。结束前请先保存工作。",.active,.stop)
        }
        let base=s.runtimeTitle+" · Claude Code "+s.claudeVersion+"（Linux）"
        guard let t=s.selfTest else {return ("隔离容器已就绪",base+"。当前网络配置已绑定，但隔离还没有实测，建议自检一次。",.good,.selftest)}
        if !t.complete {return ("隔离容器已就绪",base+"。上次隔离自检没有完成，请重新自检。",.attention,.selftest)}
        if !t.passed {return ("隔离自检有 \(t.failed.count) 项未通过","未通过："+t.failedTitles+"。不影响打开，但这个环境的容器隔离不完整，请先不要依赖它。",.attention,.selftest)}
        return ("隔离容器已就绪",base+" · 隔离已实测 "+t.when,.good,.selftest)
    }
    func prepareStrictImage() {guard !busy else{return};request(["desktop","strict-prepare",env])}
    /// A Linux Claude program copied from another Mac; the core accepts only bytes equal to a reviewed pin.
    func importContainerClaude() {
        guard !busy else{return}
        let panel=NSOpenPanel();panel.canChooseFiles=true;panel.canChooseDirectories=false;panel.allowsMultipleSelection=false
        panel.message="选择从别的电脑拷来的 Linux 版 Claude 程序文件（官方下载的原始 claude 文件）"
        guard panel.runModal() == .OK,let url=panel.url else{return}
        run(["desktop","container-cli-import",url.path])
    }
    func cleanupStrict() {guard !busy,configured else{return};request(["desktop","strict-cleanup",env])}
    /// Runs the isolation checks in a throwaway container (no project, no Claude traffic).
    func runStrictSelfTest() {guard !busy,configured,strictStatus?.imageReady==true else{return};run(["desktop","strict-selftest",env])}
    func stopStrict() {guard !busy,configured else{return};request(["desktop","strict-stop",env])}
    func openStrictLoginTerminal() {guard !busy,configured,strictStatus?.containerReady==true else{return};request(["desktop","strict-login-terminal",env])}
    func rotateStrictIdentity(resetVolume:Bool=false,resetClaudeState:Bool=false,confirm:Bool=true) {
        guard !busy,configured else{return}
        let payload:[String:Any]=["env":env,"resetVolume":resetVolume,"resetClaudeState":resetClaudeState]
        guard let bytes=try? JSONSerialization.data(withJSONObject:payload),let json=String(data:bytes,encoding:.utf8) else{return}
        let args=["desktop","strict-identity-rotate",json]
        if confirm {request(args)} else {run(args)}
    }
    func setStrictBackend(_ backend:String) {
        guard !busy,configured,["container","native"].contains(backend) else{return}
        let payload:[String:Any]=["env":env,"backend":backend]
        guard let bytes=try? JSONSerialization.data(withJSONObject:payload),let json=String(data:bytes,encoding:.utf8) else{return}
        request(["desktop","strict-backend-set",json])
    }
    func setStrictHostBridge(_ patch:[String:Any]) {
        guard !busy,configured else{return}
        var payload=patch;payload["env"]=env
        guard let bytes=try? JSONSerialization.data(withJSONObject:payload),let json=String(data:bytes,encoding:.utf8) else{return}
        request(["desktop","strict-host-bridge-set",json])
    }
    func setStrictHostBridgeTier(_ tier:StrictHostBridgeTier) {
        setStrictHostBridge(["tier":tier.rawValue])
    }
    func setStrictExtraMounts(_ mounts:[StrictExtraMount]) {
        guard !busy,configured else{return}
        let rows:[[String:Any]]=mounts.map{["path":$0.path,"readOnly":$0.readOnly]}
        let payload:[String:Any]=["env":env,"mounts":rows]
        guard let bytes=try? JSONSerialization.data(withJSONObject:payload),let json=String(data:bytes,encoding:.utf8) else{return}
        request(["desktop","strict-mounts-set",json])
    }
    func addStrictExtraMount(_ dirPath:String,readOnly:Bool=true) {
        let current=strictStatus?.extraMounts ?? []
        if current.contains(where:{$0.path==dirPath}) {return}
        setStrictExtraMounts(current + [StrictExtraMount(path:dirPath,readOnly:readOnly)])
    }
    func removeStrictExtraMount(_ dirPath:String) {
        let current=strictStatus?.extraMounts ?? []
        setStrictExtraMounts(current.filter{$0.path != dirPath})
    }
    func toggleStrictExtraMountReadOnly(_ dirPath:String) {
        let current=strictStatus?.extraMounts ?? []
        setStrictExtraMounts(current.map{$0.path==dirPath ? StrictExtraMount(path:$0.path,readOnly:!$0.readOnly):$0})
    }
    func prepareEmbeddedVZ() {guard !busy else{return};request(["desktop","vz-prepare"])}
    func rollbackEmbeddedVZ() {guard !busy else{return};request(["desktop","vz-rollback"])}
    func importEmbeddedVZImage() {
        guard !busy else{return}
        let panel=NSOpenPanel();panel.canChooseFiles=true;panel.canChooseDirectories=false;panel.allowsMultipleSelection=false
        panel.message="选择官方 Debian 13 (arm64) genericcloud 镜像文件（.tar.xz 或 .raw）"
        guard panel.runModal() == .OK,let url=panel.url else{return}
        run(["desktop","vz-import-image",url.path])
    }
    func setEmbeddedVZSettings(_ patch:[String:Any]) {
        guard !busy else{return}
        guard let bytes=try? JSONSerialization.data(withJSONObject:patch),let json=String(data:bytes,encoding:.utf8) else{return}
        run(["desktop","vz-settings-set",json])
    }
    func startEmbeddedVZ() {guard !busy else{return};run(["desktop","vz-start"])}
    func stopEmbeddedVZ() {guard !busy else{return};run(["desktop","vz-stop"])}
    func cleanupEmbeddedVZ(removeBaseImage:Bool=false) {
        guard !busy else{return}
        let payload:[String:Any]=["removeBaseImage":removeBaseImage]
        guard let bytes=try? JSONSerialization.data(withJSONObject:payload),let json=String(data:bytes,encoding:.utf8) else{return}
        request(["desktop","vz-cleanup",json])
    }
    func migrateEnvToEmbeddedVZ() {guard !busy,configured else{return};request(["desktop","vz-migrate-env",env])}
    @discardableResult func consumeStrictEvent(_ line:String)->Bool {
        if line.hasPrefix("CC_CARE_VZ_EVENT ") {
            guard let bytes=String(line.dropFirst("CC_CARE_VZ_EVENT ".count)).data(using:.utf8),let v=(try? JSONSerialization.jsonObject(with:bytes)) as? [String:Any],let stage=v["stage"] as? String else{return true}
            var text=(v["detail"] as? String) ?? ""
            if stage=="download",let received=(v["received"] as? NSNumber)?.int64Value {
                let done=ByteCountFormatter.string(fromByteCount:received,countStyle:.file)
                if let total=(v["total"] as? NSNumber)?.int64Value,total>0 {
                    strictBuildFraction=min(0.6,Double(received)/Double(total)*0.6)
                    text="正在下载 Debian 13 系统镜像… "+done+" / "+ByteCountFormatter.string(fromByteCount:total,countStyle:.file)
                } else {
                    strictBuildFraction=nil
                    text="正在下载 Debian 13 系统镜像… "+done
                }
            } else if stage=="disk" {
                strictBuildFraction=0.66
            } else if stage=="seed" {
                strictBuildFraction=0.74
            } else if stage=="bootstrap" {
                strictBuildFraction=0.84
            } else if stage=="verify" {
                strictBuildFraction=0.94
            } else if stage=="commit" {
                cancellable=false
                strictBuildFraction=0.97
                if text.isEmpty {text="正在提交新系统盘，本步不可中断…"}
            } else if stage=="ready" {
                strictBuildFraction=1.0
                text="内置 Apple 虚拟机已就绪。"
            }
            if !text.isEmpty {strictBuildProgress=text;progress=text}
            return true
        }
        let prefix="CC_CARE_STRICT_EVENT "
        guard line.hasPrefix(prefix) else{return false}
        guard let bytes=String(line.dropFirst(prefix.count)).data(using:.utf8),let v=(try? JSONSerialization.jsonObject(with:bytes)) as? [String:Any],let stage=v["stage"] as? String else{return true}
        let messages=["building":"正在构建镜像，请稍候…","claude":"正在下载并检查 Linux Claude 程序…","locales":"正在准备时区与地区语言…","finishing":"正在保存镜像并检查内容…","ready":"镜像已准备并完成检查。"]
        if var text=messages[stage] {
            if stage=="claude",let received=(v["received"] as? NSNumber)?.int64Value {
                let done=ByteCountFormatter.string(fromByteCount:received,countStyle:.file)
                if let total=(v["total"] as? NSNumber)?.int64Value,total>0 {
                    strictBuildFraction=min(1,Double(received)/Double(total))
                    text="正在下载 Linux Claude 程序… "+done+" / "+ByteCountFormatter.string(fromByteCount:total,countStyle:.file)
                } else {
                    strictBuildFraction=nil
                    text="正在下载 Linux Claude 程序… "+done
                }
            } else if stage=="locales" {
                strictBuildFraction=0.75
            } else if stage=="finishing" {
                strictBuildFraction=0.92
            } else if stage=="ready" {
                strictBuildFraction=1.0
            } else if stage=="building" {
                strictBuildFraction=nil
            }
            strictBuildProgress=text;progress=text
        }
        return true
    }
    /// Returns true only when it started the next command itself. Status reads and the backend change fall
    /// through so the caller still runs the queue and a confirmed setup run can continue.
    @discardableResult func consumeStrictResult(_ args:[String],_ json:String)->Bool {
        guard args.first=="desktop",let action=args.dropFirst().first else{return false}
        if ["vz-prepare","strict-prepare","container-cli-download","container-cli-import","vz-import-image"].contains(action) {
            strictBuildFraction=nil
            strictBuildProgress=""
            if backendMigrationSheet {readBackendMigrationPlan()}
        }
        if action=="strict-backend-set" {
            strictStatus=nil;strictCheckedAt=nil;deploymentChanged()
            if setupRun == nil {setChangeFlow("prepare")}
            environmentCatalogObservedAt=nil
            queue=[["desktop","strict-status",env],["desktop","dashboard",env]];return false
        }
        if ["strict-cleanup","strict-stop","strict-selftest","strict-identity-rotate","strict-host-bridge-set","strict-mounts-set","container-cli-import","container-cli-download","container-cli-select","vz-prepare","vz-rollback","vz-import-image","vz-settings-set","vz-start","vz-stop","vz-cleanup","vz-migrate-env"].contains(action) {
            if action=="strict-stop",!requestedEnvironment.isEmpty,!operationCancelled {
                if environmentSwitchBatchActive {
                    queue=[["desktop","strict-status",env]]
                } else {
                    queue=[["desktop","strict-status",env],["desktop","environment-switch-check",requestedEnvironment]]
                }
                return false
            }
            if action=="strict-identity-rotate",
               let data=json.data(using:.utf8),
               let value=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any],
               value["claudeStateReset"] as? Bool == true {
                clearAccountInspection()
                environmentCatalogObservedAt=nil
                queue=[["desktop","strict-status",env],["desktop","account-status",env],["desktop","dashboard",env]]
                return false
            }
            run(["desktop","strict-status",env]);return true
        }
        guard ["strict-status","strict-prepare"].contains(action),let data=json.data(using:.utf8),let value=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any] else{return false}
        if let target=value["environment"] as? String,target != env {return false}
        let parsed=StrictStatus(value)
        strictStatus=parsed;strictCheckedAt=Date()
        if let parsed {claudeBackend=parsed.backend;containerImagePrepared=parsed.imageReady}
        if action=="strict-prepare" {run(["desktop","strict-status",env]);return true}
        return false
    }
}


enum StrictFix {case recheck,prepareVZ,migrateVZ,prepare,stop,restartOutdated,selftest}

/// Shown under the project header of a container environment only while something keeps the
/// isolated container from opening (runtime not running, image missing, unfinished self-test).
struct StrictWorkbenchBar:View {
    @EnvironmentObject var m:Controller
    var openSettings:()->Void
    var body:some View {
        let r=m.strictReadiness
        VStack(alignment:.leading,spacing:10) {
            HStack(spacing:10) {
                Image(systemName:r.tone == .good ? "checkmark.shield.fill":r.tone == .active ? "shippingbox.fill":r.tone == .attention ? "exclamationmark.shield":"shield").foregroundStyle(r.tone.color)
                VStack(alignment:.leading,spacing:2) {
                    Text(r.title).font(.callout.weight(.semibold))
                    Text(r.detail).font(.caption).foregroundStyle(.secondary).lineLimit(3)
                }
                Spacer(minLength:8)
                switch r.fix {
                case .recheck?:Button("重新检查"){m.refreshStrictStatusInBackground(force:true)}.buttonStyle(.careQuietSmall).disabled(m.strictChecking || m.busy)
                case .prepareVZ?:Button(m.strictStatus?.vz.needsRebuild==true ? "更新内置虚拟机…":"准备内置虚拟机…"){m.prepareEmbeddedVZ()}.buttonStyle(.carePrimarySmall).disabled(m.busy)
                case .migrateVZ?:Button("切换到内置虚拟机…"){m.migrateEnvToEmbeddedVZ()}.buttonStyle(.carePrimarySmall).disabled(m.busy)
                case .prepare?:Button(m.strictStatus?.imageReady==true ? "下载程序…":"准备镜像…"){m.prepareStrictImage()}.buttonStyle(.carePrimarySmall).disabled(m.busy)
                case .stop?:Button("停止隔离容器…"){m.stopStrict()}.buttonStyle(.careQuietSmall).disabled(m.busy)
                case .restartOutdated?:Button("重启旧容器…"){m.stopStrict()}.buttonStyle(.carePrimarySmall).disabled(m.busy)
                case .selftest?:Button(m.strictStatus?.selfTest==nil ? "隔离自检":"重新自检"){m.runStrictSelfTest()}.buttonStyle(.careQuietSmall).disabled(m.busy)
                case nil:EmptyView()
                }
                Button{openSettings()}label:{Image(systemName:"gearshape")}.buttonStyle(.plain).foregroundStyle(.secondary).help("运行环境与设备身份")
            }
            if m.busy && !m.strictBuildProgress.isEmpty {
                CareDownloadProgressBar(title:m.strictBuildProgress,fraction:m.strictBuildFraction,active:m.busy)
            }
        }.padding(.horizontal,14).padding(.vertical,10)
            .background(r.tone.color.opacity(r.tone == .neutral ? 0.04:0.07),in:RoundedRectangle(cornerRadius:CareMetrics.sectionRadius))
            .overlay(RoundedRectangle(cornerRadius:CareMetrics.sectionRadius,style:.continuous).strokeBorder(r.tone.color.opacity(0.16),lineWidth:1))
    }
}

private func strictExplain(_ icon:String,_ title:String,_ detail:String)->some View {
    HStack(alignment:.top,spacing:10) {
        Image(systemName:icon).font(.callout).foregroundStyle(.secondary).frame(width:22)
        VStack(alignment:.leading,spacing:2) {Text(title).font(.callout);Text(detail).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)}
        Spacer(minLength:0)
    }
}

/// 设置与帮助 › 隔离容器软件: what the whole Mac shares (engine, image, Linux Claude).
/// Everything about one environment lives in Claude 与账号 › 运行环境.
/// One step track and one next action; the parts and maintenance tools are folded away.
struct ContainerSoftwarePanel:View {
    @EnvironmentObject var m:Controller
    var openRuntime:()->Void
    var body:some View {
        VStack(alignment:.leading,spacing:CareMetrics.pageSpacing) {
            let s=m.strictStatus
            let vz=s?.vz ?? .empty
            let usingVZ = s?.context == "embedded-vz"
            let engineStepTitle = (s?.available == true && !usingVZ) ? s!.runtimeTitle : "内置虚拟机"
            let engineStepDone = s?.available == true && (!usingVZ || !vz.needsRebuild)
            CareGroup(title:"隔离环境准备",detail:usingVZ || s?.available != true ? "内置 Apple 虚拟机 · 所有环境共用，只需准备一次":"当前使用 \(s?.runtimeTitle ?? "容器引擎") · 所有环境共用",trailing:{Button("刷新"){m.refreshStrictStatus()}.disabled(m.busy)}) {
                CareStepTrack(steps:[
                    .init(id:"engine",title:engineStepTitle,done:engineStepDone,detail:s.map{$0.available ? (usingVZ && vz.needsRebuild ? "有组件更新":$0.runtimeTitle):vz.migrationReady ? "内置虚拟机已就绪":vz.prepared ? "容器镜像待核对":"约 230 MB"} ?? ""),
                    .init(id:"image",title:"系统镜像",done:s?.imageReady==true,detail:s?.imageReady==true ? "已核对":"只含系统组件"),
                    .init(id:"claude",title:"Linux 版 Claude",done:s?.claudeBinaryReady==true,detail:s?.claudeBinaryReady==true ? s!.claudeVersion:"约 200 MB")
                ],running:m.busy && !m.strictBuildProgress.isEmpty)
                CareDivider()
                nextStep(s,vz)
                if !m.strictBuildProgress.isEmpty {
                    CareDivider()
                    CareDownloadProgressBar(title:m.strictBuildProgress,fraction:m.strictBuildFraction,active:m.busy)
                        .padding(.horizontal,CareMetrics.rowInset).padding(.vertical,10)
                }
                CareDivider()
                CareMore("各部分详细状态") {
                    CareStatusRow("隔离引擎",s.map{$0.available ? $0.runtimeTitle+($0.runtimeVersion.isEmpty ? "":" · "+$0.runtimeVersion):$0.reason} ?? "尚未检查",ready:s?.available==true,unknown:s==nil)
                    CareStatusRow("镜像",s.map{$0.imageReady ? "已准备（只含系统组件，不含 Claude）":$0.available ? "还没有准备":"需要先准备内置虚拟机"} ?? "尚未检查",ready:s?.imageReady==true,unknown:s==nil) {
                        if s?.available==true && s?.imageReady==true {Button("重新准备…"){m.prepareStrictImage()}.disabled(m.busy)}
                    }
                    CareStatusRow("Linux 版 Claude",s.map{$0.claudeBinaryReady ? "Claude Code "+$0.claudeVersion+" 已下载并核对":($0.claudeReason.isEmpty ? "还没有下载":$0.claudeReason)} ?? "尚未检查",ready:s?.claudeBinaryReady==true,unknown:s==nil) {
                        Button("从文件导入…"){m.importContainerClaude()}.disabled(m.busy)
                    }
                    CareText("镜像很少变化；Claude 程序单独保存、只读挂进容器，换版本不用重建镜像。网速慢时可以导入别的电脑上 ~/.cac/software/claude-code-linux 里的 claude 文件，只接受和内置校验值完全一致的文件。")
                }
            }
            if vz.supported && vz.prepared {
                CareGroup(title:"内置 Apple 虚拟机",detail:"整台 Mac 共用一台轻量 Debian 虚拟机，没有直连外网的网卡") {
                    let kernel=vz.uname.isEmpty ? "Debian arm64":vz.uname
                    CareRow("运行状态",vz.running ? "运行中 · 内核 \(kernel)":"空闲休眠，打开会话时自动唤醒",tone:vz.running ? Color.careAccent:nil) {
                        Button(vz.running ? "停止":"启动"){vz.running ? m.stopEmbeddedVZ():m.startEmbeddedVZ()}.disabled(m.busy)
                    }
                    if let storage=s?.vzStorage,storage.totalBytes > 0 {
                        CareDivider()
                        CareUsageBar(
                            segments:[
                                ("系统盘（稀疏实际占用）",storage.diskBytes,Color.careAccent),
                                ("Debian 基础镜像",storage.baseImageBytes,Color(red:0.14,green:0.39,blue:0.71)),
                                ("备份与其他",storage.otherBytes,Color.black.opacity(0.22))
                            ],
                            format:{ByteCountFormatter.string(fromByteCount:$0,countStyle:.file)}
                        )
                    }
                    CareDivider()
                    CareRow("内存上限","虚拟机最多使用的内存") {
                        CareSegmented(title:"内存上限",options:Self.memoryOptions(vz.memoryGiB),selected:vz.memoryGiB,disabled:m.busy,width:200) {m.setEmbeddedVZSettings(["memoryGiB":$0])}
                    }
                    CareDivider()
                    CareRow("空闲休眠","没有会话时自动关机释放内存，不影响后台保护") {
                        CareSegmented(title:"空闲休眠",options:Self.idleOptions(vz.idleTimeoutSeconds),selected:vz.idleTimeoutSeconds,disabled:m.busy,width:240) {m.setEmbeddedVZSettings(["idleTimeoutSeconds":$0])}
                    }
                    CareDivider()
                    CareMore("维护") {
                        CareRow("系统盘",vz.needsRebuild ? "组件有更新，约 2 分钟，保留设备身份与登录":"重新准备会保留设备身份与登录") {
                            Button(vz.needsRebuild ? "更新内置虚拟机…":"重新准备…"){m.prepareEmbeddedVZ()}.disabled(m.busy || !vz.available)
                        }
                        CareRow("系统镜像文件","从文件导入官方 Debian 13 镜像，代替下载") {Button("导入镜像…"){m.importEmbeddedVZImage()}.disabled(m.busy || !vz.available)}
                        if vz.hasPreviousBackup {CareRow("上一份系统盘","更新后出问题时可以回退") {Button("回退旧盘…"){m.rollbackEmbeddedVZ()}.disabled(m.busy)}}
                        CareRow("清理虚拟机","删除系统盘，保留下载的镜像和各环境的登录") {Button("清理…"){m.cleanupEmbeddedVZ(removeBaseImage:false)}.disabled(m.busy)}
                    }
                }
            } else if vz.supported && vz.available {
                CareGroup(title:"内置 Apple 虚拟机",detail:"无需安装第三方容器软件；准备一次后，现有环境可一键切换过来") {
                    CareRow("内置虚拟机",vz.baseImageReady ? "Debian 13 基础镜像已就绪，点击即可初始化":"尚未准备（首次下载官方 Debian 13 镜像约 230 MB，支持断点续传）") {
                        HStack(spacing:6) {
                            Button("导入镜像…"){m.importEmbeddedVZImage()}.buttonStyle(.careQuietSmall).disabled(m.busy)
                            Button("准备内置虚拟机…"){m.prepareEmbeddedVZ()}.buttonStyle(.carePrimarySmall).disabled(m.busy)
                        }
                    }
                }
            }
            CareGroup(title:"隔离容器是什么") {
                CareText("每个环境的 Claude 运行在自己的 Linux 隔离容器里，只能经过这个环境的后台保护联网；保护停止时容器直接断网。终端、Cindy、Orca 和专用 VSCode 面板都进入同一个容器，共用一份登录和设备身份。")
                CareDivider()
                CareMore("运行架构、使用限制和登录方式") {
                    strictExplain("cpu","内置 Apple 虚拟机","由 macOS 原生 Virtualization 框架运行轻量 Debian 13 虚拟机，不需安装第三方容器软件；正常运行时完全无外网网卡，只能经 Guard 固定出口通信。")
                    strictExplain("exclamationmark.triangle","使用限制","容器内本身只能访问 HTTPS 网站（443 端口），且不含 Node/Xcode/Homebrew。“本机能力”选择混合增强或全本机执行后，本机 Cindy、Orca、终端与专用 VSCode 会话可以通过受控通道在 Mac 上运行命令和读写项目外文件，设备身份与出口隔离不变。")
                    strictExplain("person.crop.circle.badge.exclamationmark","登录","容器里的 Claude 显示为 Linux，登录保存在环境资料目录的 .credentials.json（0600），不用 Mac 钥匙串。在“Claude 与账号 › 账号与登录”点“登录 Claude…”，授权页会在这个环境的专用 Firefox 打开。")
                }
            }
            if m.configured {
                CareGroup(title:"当前环境",detail:m.configurationTitle) {
                    CareNavRow(title:"运行环境与设备身份",icon:"cube.box",value:m.isContainerBackend ? "隔离容器":"旧模式（本机）"){openRuntime()}
                }
            }
        }.onAppear {if m.strictStatus==nil {m.refreshStrictStatus()}}
    }
    /// The single next action of the step track.
    @ViewBuilder private func nextStep(_ s:StrictStatus?,_ vz:StrictVZStatus)->some View {
        if s == nil {
            CareRow("下一步","还没有检查") {Button("检查"){m.refreshStrictStatus()}.buttonStyle(.carePrimarySmall).disabled(m.busy)}
        } else if let s,!s.available || (s.context=="embedded-vz" && vz.needsRebuild) {
            let boundLegacy = !s.available && !s.context.isEmpty && s.context != "embedded-vz"
            if boundLegacy && s.sessionCount > 0 {
                CareRow("下一步","当前环境在 \(s.runtimeTitle) 里仍有未核对的旧会话记录，请先打开 \(s.runtimeTitle) 核对或停止遗留容器，再点“重新检查”") {
                    Button("重新检查"){m.refreshStrictStatus()}.buttonStyle(.carePrimarySmall).disabled(m.busy)
                }
            } else if boundLegacy && vz.supported && vz.migrationReady {
                CareRow("下一步","当前环境仍绑定在 \(s.runtimeTitle)（未运行）；内置 Apple 虚拟机已就绪，可直接一键切换，或手动打开 \(s.runtimeTitle) 后刷新") {
                    HStack(spacing:6) {
                        Button("重新检查"){m.refreshStrictStatus()}.buttonStyle(.careQuietSmall).disabled(m.busy)
                        Button("切换到内置虚拟机…"){m.migrateEnvToEmbeddedVZ()}.buttonStyle(.carePrimarySmall).disabled(m.busy)
                    }
                }
            } else if vz.supported && vz.available {
                CareRow("下一步",vz.needsRebuild ? "内置虚拟机组件有更新（本地镜像已缓存，约 2 分钟）":(vz.prepared && !vz.migrationReady && !vz.migrationReason.isEmpty) ? vz.migrationReason:vz.baseImageReady ? "Debian 13 镜像已就绪，点击初始化内置 Apple 虚拟机":"准备内置 Apple 虚拟机，首次下载约 230 MB，支持断点续传") {
                    HStack(spacing:6) {
                        Button("导入镜像…"){m.importEmbeddedVZImage()}.buttonStyle(.careQuietSmall).disabled(m.busy)
                        Button(vz.needsRebuild ? "更新内置虚拟机…":"准备内置虚拟机…"){m.prepareEmbeddedVZ()}.buttonStyle(.carePrimarySmall).disabled(m.busy)
                    }
                }
            } else {
                CareRow("下一步",s.reason.isEmpty ? "当前 Mac 暂不支持内置 Apple 虚拟机":s.reason) {
                    Button("重新检查"){m.refreshStrictStatus()}.buttonStyle(.carePrimarySmall).disabled(m.busy)
                }
            }
        } else if let s,!s.imageReady {
            CareRow("下一步","准备系统镜像，并下载 Linux 版 Claude（约 200 MB）") {Button("准备镜像…"){m.prepareStrictImage()}.buttonStyle(.carePrimarySmall).disabled(m.busy)}
        } else if let s,!s.claudeBinaryReady {
            CareRow("下一步",(s.claudeReason.isEmpty ? "":s.claudeReason+"。")+"下载 Linux 版 Claude（约 200 MB），网速慢时可以从文件导入") {
                HStack(spacing:6) {
                    Button("从文件导入…"){m.importContainerClaude()}.buttonStyle(.careQuietSmall).disabled(m.busy)
                    Button("下载程序…"){m.prepareStrictImage()}.buttonStyle(.carePrimarySmall).disabled(m.busy)
                }
            }
        } else if let s {
            CareStatusRow("全部就绪",s.runtimeTitle+" · Claude Code "+s.claudeVersion+"（Linux）",ready:true,unknown:false)
        }
    }
    static func memoryOptions(_ current:Int)->[(Int,String)] {
        Array(Set([2,4,8,current])).sorted().map{($0,"\($0) GB")}
    }
    static func idleOptions(_ current:Int)->[(Int,String)] {
        var values=[600,1800,0]
        if !values.contains(current) {values.insert(current,at:0)}
        return values.map{($0,$0==0 ? "不休眠":"\($0/60) 分钟")}
    }
}

private struct HostBridgeTierPicker:View {
    let selected:StrictHostBridgeTier
    let disabled:Bool
    let onSelect:(StrictHostBridgeTier)->Void
    var body:some View {
        CareOptionCards(options:StrictHostBridgeTier.allCases.map{CareOption(id:$0,title:$0.title,icon:$0.icon,caption:$0.caption,badge:$0.badge,caution:$0 == .fullHost)},selected:selected,disabled:disabled,onSelect:onSelect)
    }
}

/// Claude 与账号 › 运行环境: where this environment's Claude runs, its container device identity,
/// host bridge & extra mounts, the isolation self-test and the container data. Login lives on the account page.
struct RuntimeEnvironmentPanel:View {
    @EnvironmentObject var m:Controller
    var openAccount:()->Void
    var openSoftware:()->Void
    @State private var showIdentityRotateSheet=false
    var body:some View {
        VStack(alignment:.leading,spacing:CareMetrics.pageSpacing) {
            let s=m.strictStatus
            CareGroup(title:"运行位置",detail:"终端、Cindy 和专用 VSCode 面板共用这个环境的运行位置") {
                CareItemRow(icon:m.isContainerBackend ? "shippingbox.fill":"desktopcomputer",title:m.isContainerBackend ? "隔离容器":"旧模式（本机）",detail:m.isContainerBackend ? "在独立 Linux 容器运行 Claude":"Claude 在 Mac 上运行，支持 2.1.321 及更早版本。") {
                    if !m.isContainerBackend {
                        Button("升级到隔离容器…"){m.openBackendMigration()}.disabled(m.busy || m.setupRun != nil || !m.configured)
                    }
                }
                if m.isContainerBackend {
                    CareDivider()
                    let r=m.strictReadiness
                    CareStatusRow("容器状态",r.title+(r.tone == .good || r.tone == .active ? "":"："+r.detail),ready:r.tone == .good || r.tone == .active,unknown:s==nil) {
                        switch r.fix {
                        case .recheck?:Button("重新检查"){m.refreshStrictStatus()}.disabled(m.busy)
                        case .prepareVZ?:Button(s?.vz.needsRebuild==true ? "更新内置虚拟机…":"准备内置虚拟机…"){m.prepareEmbeddedVZ()}.buttonStyle(.carePrimarySmall).disabled(m.busy)
                        case .migrateVZ?:Button("切换到内置虚拟机…"){m.migrateEnvToEmbeddedVZ()}.buttonStyle(.carePrimarySmall).disabled(m.busy)
                        case .prepare?:Button(s?.imageReady==true ? "下载程序…":"准备镜像…"){m.prepareStrictImage()}.buttonStyle(.carePrimarySmall).disabled(m.busy)
                        case .restartOutdated?:Button("重启旧容器…"){m.stopStrict()}.buttonStyle(.carePrimarySmall).disabled(m.busy)
                        default:EmptyView()
                        }
                    }
                    if let s,s.vz.supported,!s.context.isEmpty,s.context != "embedded-vz" {
                        CareDivider()
                        let fallbackDetail = !s.vz.migrationReason.isEmpty ? s.vz.migrationReason : "先在“隔离容器软件”准备一次内置 Apple 虚拟机，即可一键切换。"
                        CareItemRow(icon:"cpu",title:"切换到内置 Apple 虚拟机",detail:s.vz.migrationReady ? (s.sessionCount > 0 ? (!s.available ? "请先打开 \(s.runtimeTitle) 核对并停止该环境的遗留容器，再切换到内置虚拟机（保留宿主机设备身份与登录）。":"先停止这个环境的隔离容器，即可切换到内置虚拟机（保留宿主机设备身份与登录）。"):"将运行时绑定切换到内置 Apple 虚拟机，保留宿主机设备身份与 .credentials.json 登录，不再依赖第三方容器软件。"):fallbackDetail,tone:.active) {
                            if s.vz.migrationReady {
                                Button("一键切换…"){m.migrateEnvToEmbeddedVZ()}.buttonStyle(.carePrimarySmall).disabled(m.busy || s.sessionCount > 0)
                            } else {
                                Button("去准备…"){openSoftware()}.buttonStyle(.careQuietSmall)
                            }
                        }
                    }
                    CareDivider()
                    CareNavRow(title:"内置 Apple 虚拟机与镜像",icon:"cpu",value:s.map{$0.available ? $0.runtimeTitle:"待准备"} ?? "尚未检查"){openSoftware()}
                } else {
                    CareDivider()
                    CareItemRow(icon:"sparkles",title:"升级后可以用新版 Claude 和新模型",detail:"终端、Cindy、Orca 和 VSCode 都进容器，需要在容器里重新登录一次。",tone:.attention) {
                        Button("升级到隔离容器…"){m.openBackendMigration()}.buttonStyle(.carePrimarySmall).disabled(m.busy || !m.configured)
                    }
                }
            }
            if m.isContainerBackend {
                CareGroup(title:"登录") {
                    CareNavRow(title:"Claude Code 账号",icon:"person.crop.circle",value:m.accountDisplay){openAccount()}
                }
                let hb=s?.hostBridge ?? .defaults
                CareGroup(title:"本机能力",detail:"适用于符合规则的本机 Cindy、Orca 原生 Chat、终端与专用 VSCode；设备身份与 Anthropic 流量留在容器与 Guard 内") {
                    HostBridgeTierPicker(selected:hb.tier,disabled:m.busy) {tier in
                        m.setStrictHostBridgeTier(tier)
                    }
                    CareDivider()
                    CareText(hb.tier.detail)
                    if hb.enabled {
                        CareDivider()
                        CareItemRow(icon:"doc.text.magnifyingglass",title:"允许读取项目外文件",detail:"允许通过受控通道查看兄弟仓库、参考文档或 ~/.claude/skills 等非敏感文件。") {
                            Toggle("",isOn:Binding(get:{hb.allowExternalRead},set:{m.setStrictHostBridge(["allowExternalRead":$0])}))
                                .labelsHidden().toggleStyle(.switch).disabled(m.busy)
                                .accessibilityLabel("允许读取项目外文件")
                        }
                        CareDivider()
                        CareItemRow(icon:"square.and.pencil",title:"允许修改项目外文件",detail:"开启后允许修改项目外的非敏感文本文件；系统目录、~/.ssh、钥匙串与 CC Care 资料始终禁止访问。") {
                            Toggle("",isOn:Binding(get:{hb.allowExternalWrite},set:{m.setStrictHostBridge(["allowExternalWrite":$0])}))
                                .labelsHidden().toggleStyle(.switch).disabled(m.busy)
                                .accessibilityLabel("允许修改项目外文件")
                        }
                        if hb.tier == .hybrid {
                            CareDivider()
                            CareItemRow(icon:"arrow.triangle.merge",title:"命令行统一走本机",detail:hb.allowCommands ? "开启后停用容器内 Bash，所有命令行统一走本机通道，避免模型在两个终端之间试错；项目内文件仍走原生工具并保留 Diff 与回滚。":"需先在下方「更多本机权限细节」中开启允许执行本机命令。") {
                                Toggle("",isOn:Binding(get:{hb.unifyHostShell},set:{m.setStrictHostBridge(["unifyHostShell":$0])}))
                                    .labelsHidden().toggleStyle(.switch).disabled(m.busy || !hb.allowCommands)
                                    .accessibilityLabel("命令行统一走本机")
                            }
                        }
                        CareDivider()
                        CareMore("更多本机权限细节") {
                            HStack(spacing:12) {
                                VStack(alignment:.leading,spacing:2) {
                                    Text("允许执行本机命令（Git / Xcode / Homebrew 等）").font(.callout)
                                    Text("命令以当前 Mac 用户身份在宿主机运行；关闭时仅保留项目外文件工具。").font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
                                }
                                Spacer(minLength:8)
                                Toggle("",isOn:Binding(get:{hb.allowCommands},set:{m.setStrictHostBridge(["allowCommands":$0])}))
                                    .labelsHidden().toggleStyle(.switch).disabled(m.busy)
                                    .accessibilityLabel("允许执行本机命令")
                            }
                            if hb.allowCommands {
                                HStack(spacing:12) {
                                    VStack(alignment:.leading,spacing:2) {
                                        Text("命令起始目录").font(.callout)
                                        Text("仅校验命令启动位置（非独立 OS 沙箱）。").font(.caption).foregroundStyle(.secondary)
                                    }
                                    Spacer(minLength:8)
                                    Picker("命令起始目录",selection:Binding(get:{hb.commandScope},set:{m.setStrictHostBridge(["commandScope":$0])})) {
                                        Text("非敏感目录").tag("any-non-sensitive")
                                        Text("仅项目与共享目录").tag("project-only")
                                    }.labelsHidden().pickerStyle(.segmented).frame(maxWidth:240).disabled(m.busy)
                                }
                            }
                            HStack(spacing:12) {
                                VStack(alignment:.leading,spacing:2) {
                                    Text("主目录（~）通用任务自动切全本机").font(.callout)
                                    Text("主目录未挂载进容器，在 ~ 启动任务时自动启用全本机工具（该会话无原生 Diff/回滚）。").font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
                                }
                                Spacer(minLength:8)
                                Toggle("",isOn:Binding(get:{hb.autoFullHostForHomeCwd},set:{m.setStrictHostBridge(["autoFullHostForHomeCwd":$0])}))
                                    .labelsHidden().toggleStyle(.switch).disabled(m.busy)
                                    .accessibilityLabel("主目录通用任务自动切全本机")
                            }
                            HStack(spacing:12) {
                                VStack(alignment:.leading,spacing:2) {
                                    Text("敏感凭据文件保护（.env / 私钥）").font(.callout)
                                    Text("文件工具禁止读取 .env、*.pem、*.key 与私钥文件。").font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
                                }
                                Spacer(minLength:8)
                                Toggle("",isOn:Binding(get:{hb.protectCredentialFiles},set:{m.setStrictHostBridge(["protectCredentialFiles":$0])}))
                                    .labelsHidden().toggleStyle(.switch).disabled(m.busy)
                                    .accessibilityLabel("敏感凭据文件保护")
                            }
                            HStack(spacing:12) {
                                Text("本机 stdio MCP 代理").font(.callout)
                                Spacer(minLength:8)
                                Text(hb.mcpProxyCount>0 ? "已启用 \(hb.mcpProxyCount) 项（随新会话自动代理进容器）":"未配置（可在 strict/host-bridge.json 配置 mcpProxies）")
                                    .font(.caption).foregroundStyle(.secondary)
                            }
                            Text("前台本机命令默认 120 秒、上限 600 秒（已启用 15 秒 SSE 保活心跳与 MCP_TOOL_TIMEOUT=660000），超过 10 分钟或常驻服务请转后台任务。远程或未知调用方始终自动关闭本机通道；系统目录、~/.ssh、钥匙串与 CC Care 资料始终禁止访问。改动对新启动的会话生效（已有旧容器可在工作台一键重启）。")
                                .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
                        }
                    }
                }
                CareGroup(title:"附加共享目录") {
                    let mounts=s?.extraMounts ?? []
                    CareItemRow(icon:"folder.badge.plus",title:"额外挂载目录（\(mounts.count)/16）",detail:"同路径挂载进容器，方便容器内原生工具直接读写兄弟项目或共享资料库。系统目录、主目录本身、~/.ssh 与 CC Care 资料始终禁止共享。") {
                        Button("添加目录…"){
                            let panel=NSOpenPanel()
                            panel.canChooseFiles=false;panel.canChooseDirectories=true;panel.allowsMultipleSelection=false
                            panel.prompt="添加共享目录"
                            if panel.runModal() == .OK, let url=panel.url {
                                m.addStrictExtraMount(url.path,readOnly:true)
                            }
                        }.disabled(m.busy || mounts.count >= 16)
                    }
                    ForEach(mounts) {item in
                        CareDivider()
                        HStack(spacing:10) {
                            Image(systemName:item.readOnly ? "folder":"folder.badge.gearshape").foregroundStyle(item.readOnly ? Color.secondary:Color.careAccent).frame(width:18)
                            VStack(alignment:.leading,spacing:1) {
                                Text((item.path as NSString).lastPathComponent).font(.callout)
                                Text(item.path).font(.caption).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
                            }
                            Spacer(minLength:8)
                            CareSegmented(title:"访问方式",options:[(true,"只读"),(false,"可写")],selected:item.readOnly,disabled:m.busy,width:120) {_ in m.toggleStrictExtraMountReadOnly(item.path)}
                            Button{m.removeStrictExtraMount(item.path)} label:{Image(systemName:"minus.circle")}.buttonStyle(.plain).foregroundStyle(.secondary).help("移除这个共享目录").disabled(m.busy)
                        }.padding(.horizontal,CareMetrics.rowInset).padding(.vertical,8)
                    }
                    if mounts.isEmpty {
                        CareDivider()
                        HStack(spacing:8) {
                            Image(systemName:"square.and.arrow.down.on.square").foregroundStyle(.tertiary)
                            Text("可以把文件夹直接拖到这里添加（默认只读）").font(.caption).foregroundStyle(.secondary)
                        }.frame(maxWidth:.infinity,minHeight:44)
                    }
                }
                .onDrop(of:[.fileURL],isTargeted:nil) {providers in
                    guard !m.busy,(s?.extraMounts.count ?? 0) < 16,let provider=providers.first else{return false}
                    _ = provider.loadObject(ofClass:URL.self) {url,_ in
                        guard let url,(try? url.resourceValues(forKeys:[.isDirectoryKey]))?.isDirectory==true else{return}
                        DispatchQueue.main.async {m.addStrictExtraMount(url.path,readOnly:true)}
                    }
                    return true
                }
                CareGroup(title:"隔离自检",detail:"结果只提示，不阻止打开") {
                    let t=s?.selfTest
                    CareStatusRow("上次结果",t.map{$0.complete ? ($0.passed ? "全部通过 · "+$0.when:"未通过："+$0.failedTitles):"上次没有完成"} ?? "还没有实测",ready:t?.passed==true,unknown:t==nil) {
                        Button(t==nil ? "自检":"重新自检"){m.runStrictSelfTest()}.disabled(m.busy || s?.imageReady != true)
                    }
                    if let t {
                        CareDivider()
                        SelfTestGrid(test:t)
                    }
                    CareText("在一个临时容器里实测：直连 IP、DNS、UDP、访问 Mac 主机、默认路由和权限都应失败，只有经过后台保护的出口能连通。不发 Claude 请求，不挂载项目和登录资料。")
                }
                CareGroup(title:"容器设备身份") {
                    let detail:String = {
                        if let s,!s.identityHostname.isEmpty {return "更换身份不会自动换账号；继续登录同一个账号时，服务端仍可能把新旧身份关联起来。"}
                        return "第一次打开隔离容器时自动生成自然的主机名、MAC、machine-id 和 Linux 用户名，和这台 Mac 无关。"
                    }()
                    let busyContainers=(s?.sessionCount ?? 0) > 0
                    HStack(alignment:.top,spacing:14) {
                        ZStack {
                            RoundedRectangle(cornerRadius:10,style:.continuous).fill(Color.careAccent.opacity(0.1)).frame(width:52,height:52)
                            Image(systemName:"person.text.rectangle.fill").font(.system(size:22)).foregroundStyle(Color.careAccent)
                        }
                        VStack(alignment:.leading,spacing:4) {
                            if let s,!s.identityHostname.isEmpty {
                                identityLine("主机名",s.identityHostname)
                                identityLine("用户名",s.identityUsername)
                                identityLine("系统","Linux（和这台 Mac 无关）")
                            } else {
                                Text("还没有生成").font(.callout.weight(.semibold))
                            }
                            Text(detail).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true).padding(.top,2)
                        }
                        Spacer(minLength:8)
                        Button("更换设备身份…"){showIdentityRotateSheet=true}
                            .buttonStyle(.careQuietSmall)
                            .disabled(m.busy || busyContainers)
                            .help(busyContainers ? "先停止这个环境的隔离容器":"更换设备身份与可选清理项")
                    }.padding(.horizontal,CareMetrics.rowInset).padding(.vertical,12)
                }
                CareGroup(title:"容器与数据") {
                    CareRow("运行中的容器",s.map{st in
                        if st.outdatedSessionCount>0 {return "有 \(st.outdatedSessionCount) 个旧会话容器尚未应用最新配置"}
                        if st.workloadCount>0 {return "有 \(st.workloadCount) 个任务容器在运行"}
                        return st.sessionCount>0 ? "有 \(st.sessionCount) 个隔离容器在运行或等待确认":"没有"
                    } ?? "尚未检查") {
                        Button((s?.outdatedSessionCount ?? 0) > 0 ? "重启旧容器…":"停止隔离容器…"){m.stopStrict()}.disabled(m.busy || s==nil)
                    }
                    CareDivider()
                    CareItemRow(icon:"trash",title:"清理容器数据",detail:"删除“"+m.configurationTitle+"”的隔离容器、内部网络和容器主目录（缓存、git 全局设置）。登录在环境资料目录里，不受影响；设备身份保留。") {
                        Button("清理…"){m.cleanupStrict()}.disabled(m.busy || s?.available != true)
                    }
                    CareText("有未完成的任务请先保存，再停止容器。彻底删除环境时也会一并删除这些数据。普通环境资料导出暂不包含容器主目录。")
                }
            }
        }
        .onAppear {if m.strictStatus==nil {m.refreshStrictStatus()}}
        .onChange(of:m.env) {_,_ in showIdentityRotateSheet=false}
        .sheet(isPresented:$showIdentityRotateSheet) {
            StrictIdentityRotateSheet(engineAvailable:m.strictStatus?.available == true) {
                showIdentityRotateSheet=false
            }.environmentObject(m)
        }
    }
    private func identityLine(_ label:String,_ value:String)->some View {
        HStack(spacing:8) {
            Text(label).font(.caption).foregroundStyle(.secondary).frame(width:44,alignment:.leading)
            Text(value).font(.system(.callout,design:.monospaced)).textSelection(.enabled).lineLimit(1)
        }
    }
}

private struct StrictIdentityRotateSheet:View {
    @EnvironmentObject var m:Controller
    let engineAvailable:Bool
    var onClose:()->Void
    @State private var resetVolume=false
    @State private var resetClaudeState=false
    private var hasDestructiveCleanup:Bool {resetVolume || resetClaudeState}
    var body:some View {
        let s=m.strictStatus
        CareSheet(title:"更换“"+m.configurationTitle+"”的容器设备身份",lead:"重新生成这个环境的 Linux 容器主机名、本地单播 MAC、machine-id 与容器用户名。更换前请先退出该环境的所有隔离容器。",width:560) {
            VStack(alignment:.leading,spacing:14) {
                CareGroup(title:"始终执行") {
                    CareItemRow(icon:"person.text.rectangle.fill",title:"轮换容器系统身份",detail:(s.map{!$0.identityHostname.isEmpty ? "当前：\($0.identityHostname) · \($0.identityUsername)。将替换为全新的随机自然主机名、MAC、32 位 machine-id 与 Linux 用户名。":"将生成全新的随机自然主机名、MAC、32 位 machine-id 与 Linux 用户名。"} ?? "将生成全新的随机自然主机名、MAC、32 位 machine-id 与 Linux 用户名。"),tone:.active) {EmptyView()}
                }
                CareGroup(title:"可选清理项",detail:"按需勾选；如需彻底换用新账号，建议两项同时勾选") {
                    Toggle(isOn:$resetVolume) {
                        VStack(alignment:.leading,spacing:2) {
                            Text("同时清空容器主目录数据卷").font(.callout)
                            Text("删除容器内 /home 数据卷（缓存、容器内 Git 全局设置等）以及 .device-keys.json*。"+(engineAvailable ? "":"（当前内置虚拟机或容器引擎不可用，无法清卷。）")).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
                        }
                    }
                    .toggleStyle(.checkbox)
                    .disabled(!engineAvailable)
                    .padding(.horizontal,CareMetrics.rowInset).padding(.vertical,8)
                    CareDivider()
                    Toggle(isOn:$resetClaudeState) {
                        VStack(alignment:.leading,spacing:2) {
                            Text("同时清理本环境 Claude 登录与设备状态（.credentials.json / .claude.json）").font(.callout)
                            Text("永久删除容器登录凭据（.credentials.json）、设备密钥（.device-keys.json*）与本环境账号绑定记录；将 .claude.json（含 Claude Code 生成的 userID 与账号状态）及其备份移出容器挂载目录归档。需先退出本环境的专用 VSCode 和 Firefox。").font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
                        }
                    }
                    .toggleStyle(.checkbox)
                    .padding(.horizontal,CareMetrics.rowInset).padding(.vertical,8)
                }
                CareGroup(title:"以下内容保留不变") {
                    CareText("节点与出口国家设置、本机项目源码、历史对话记录（projects/）与 settings.json、以及其他独立环境均不受影响。")
                }
                if resetClaudeState {
                    CareBanner("清理后需要重新登录新账号",detail:"如用于彻底隔离旧账号，请在本环境登录新的独立账号，并建议同步清理本环境专用 Firefox 数据或换用独立出口节点。",tone:.attention)
                } else {
                    CareText("仅更换设备身份不会清除原登录；如果继续使用同一个 Claude 账号，服务端仍可能把新旧身份关联起来。")
                }
            }
        } footer: {
            Button("取消"){onClose()}.buttonStyle(.careQuiet).keyboardShortcut(.cancelAction)
            Spacer()
            if hasDestructiveCleanup {
                Button("更换并清理所选数据") {
                    let vol=resetVolume && engineAvailable
                    let claude=resetClaudeState
                    onClose()
                    m.rotateStrictIdentity(resetVolume:vol,resetClaudeState:claude,confirm:false)
                }.buttonStyle(.careDanger).disabled(m.busy)
            } else {
                Button("更换设备身份") {
                    onClose()
                    m.rotateStrictIdentity(resetVolume:false,resetClaudeState:false,confirm:false)
                }.buttonStyle(.carePrimary).keyboardShortcut(.defaultAction).disabled(m.busy)
            }
        }
    }
}

/// Each isolation check as a tile: blocked (good), leaked (failed) or not confirmed.
/// Only names the core reported are judged; an incomplete run never shows a check as blocked.
private struct SelfTestGrid:View {
    let test:StrictSelfTest
    static let order=["capabilities","non-root","single-interface","default-route","direct-tcp-ip","direct-tcp-dns","direct-dot","direct-udp","system-dns","dns-resolver","global-ipv6","link-local-metadata","host-name","host-proxy-ports","runtime-socket"]
    var body:some View {
        let names=Self.order+test.failed.filter{!Self.order.contains($0)}+test.unknown.filter{!Self.order.contains($0)}
        LazyVGrid(columns:[GridItem(.adaptive(minimum:150),spacing:6)],alignment:.leading,spacing:6) {
            ForEach(names,id:\.self) {name in
                let failed=test.failed.contains(name)
                let unconfirmed=test.unknown.contains(name) || (!test.complete && !failed)
                let color:Color=failed ? CareTone.danger.color:unconfirmed ? .secondary:.careAccent
                HStack(spacing:5) {
                    Image(systemName:failed ? "xmark.octagon.fill":unconfirmed ? "questionmark.circle":"checkmark.shield.fill").font(.system(size:11)).foregroundStyle(color)
                    Text(StrictSelfTest.labels[name] ?? name).font(.caption).foregroundStyle(failed ? color:Color.careInk).lineLimit(1)
                    Spacer(minLength:0)
                }
                .padding(.horizontal,7).padding(.vertical,5)
                .background(color.opacity(failed ? 0.1:0.06),in:RoundedRectangle(cornerRadius:6,style:.continuous))
                .help(failed ? "没有拦住：这一项能连通或权限过宽":unconfirmed ? "没有确认结果":"已拦住")
            }
        }
        .padding(.horizontal,CareMetrics.rowInset).padding(.vertical,10)
    }
}
