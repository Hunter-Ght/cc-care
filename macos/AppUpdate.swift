import SwiftUI
import AppKit

private func formatUpdateBytes(_ bytes:Int64)->String {
    ByteCountFormatter.string(fromByteCount:max(0,bytes),countStyle:.file)
}

private func extractUpdateError(_ raw:String)->String? {
    let trimmed=raw.trimmingCharacters(in:.whitespacesAndNewlines)
    guard let start=trimmed.lastIndex(of:"{"),let end=trimmed.lastIndex(of:"}"),start<end else {return nil}
    let slice=String(trimmed[start...end])
    guard let data=slice.data(using:.utf8),let obj=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any],let msg=obj["error"] as? String,!msg.isEmpty else {return nil}
    return msg
}

extension Controller {
    var appBundleVersion:String {Bundle.main.object(forInfoDictionaryKey:"CFBundleShortVersionString") as? String ?? "0.0.0"}
    var appUpdateCacheDisplayRoot:String {
        guard !appUpdateCacheRoot.isEmpty else {return ""}
        let home=NSHomeDirectory()
        if appUpdateCacheRoot==home {return "~"}
        if appUpdateCacheRoot.hasPrefix(home+"/") {return "~"+String(appUpdateCacheRoot.dropFirst(home.count))}
        return appUpdateCacheRoot
    }
    var appUpdateCacheSummary:String {
        guard appUpdateCacheCount>0 else {return "无"}
        return "\(appUpdateCacheCount) 个（\(formatUpdateBytes(appUpdateCacheBytes))）"
    }
    func cleanupObsoleteAppUpdatesOnStartup() {
        guard !appUpdateStartupCleaned,!Bundle.main.bundlePath.hasPrefix("/Volumes/") else {return}
        appUpdateStartupCleaned=true
        readInBackground(["desktop","app-update-cleanup",appBundleVersion]) { [weak self] json in
            guard let self,let json else {return}
            self.consumeAppUpdateCacheOnly(json)
        }
        reportFailedAppSwap()
        // Leftovers of an update that was prepared but never installed, then look for a new release.
        readInBackground(["desktop","app-update-sweep",Bundle.main.bundlePath]) { [weak self] _ in self?.quietCheckAppUpdate() }
    }
    static var appSwapResultPath:String {NSHomeDirectory()+"/.cac/app-update-result.json"}
    /// app-swap.sh leaves {"code":N} when it could not replace the App (and opened the old one
    /// again). Say why once, then forget it; a code we do not know is still reported.
    func reportFailedAppSwap() {
        let url=URL(fileURLWithPath:Self.appSwapResultPath),fm=FileManager.default
        guard let data=try? Data(contentsOf:url) else {return}
        try? fm.removeItem(at:url)
        guard let value=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any],let code=(value["code"] as? NSNumber)?.intValue else {return}
        if let at=(value["at"] as? NSNumber)?.doubleValue,Date().timeIntervalSince1970-at>3600 {return}
        switch code {
        case 5,6: appUpdateMessage="上次更新没有完成：macOS 不允许替换“应用程序”里的 CC Care，当前仍是旧版本，一切照常。可以点“打开安装包手动更新”，或在 系统设置 › 隐私与安全性 › App 管理 里允许 CC Care 后再试。"
        case 8: appUpdateMessage="上次更新无法自动恢复应用，旧版备份仍保留在应用程序目录。请使用安装包手动恢复。"
        case 7: appUpdateMessage="上次更新没有完成：新版没能启动，已经换回旧版本，一切照常。请稍后再试，或点“打开安装包手动更新”。"
        case 4: appUpdateMessage="上次更新没有完成：准备好的新版已经不在了，当前仍是旧版本。请再点一次“更新”。"
        default: appUpdateMessage="上次更新没有完成（代码 \(code)），当前仍是旧版本。可以点“打开安装包手动更新”。"
        }
        appUpdateFailureNotice=appUpdateMessage
    }
    /// Looks for a newer public release without showing progress or errors. The
    /// result only decides whether the update page offers "更新"; at most every six
    /// hours and never while a command runs.
    func quietCheckAppUpdate() {
        guard liveRuntimeResource != nil,!busy,!appUpdateQuietChecking,!appUpdateChecking,!appUpdateDownloading,!appUpdateInstalling else {return}
        if let last=appUpdateLastQuietCheck,Date().timeIntervalSince(last)<6*3600 {return}
        appUpdateLastQuietCheck=Date();appUpdateQuietChecking=true
        readInBackground(["desktop","app-update-check",appBundleVersion],timeout:60) { [weak self] json in
            guard let self else {return}
            self.appUpdateQuietChecking=false
            guard !self.appUpdateChecking,!self.appUpdateDownloading,!self.appUpdateInstalling,let json,let data=json.data(using:.utf8),let value=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any],value["version"] != nil else {return}
            self.applyAppUpdateResult(value,quiet:true)
        }
    }
    /// 更新: download and verify if needed, then prepare the new App next to this one.
    func startAppUpdate() {
        guard !busy,!appUpdateDownloading,!appUpdateChecking,!appUpdateVersion.isEmpty,appUpdateAvailable else {return}
        appUpdateOneClick=true;appUpdateFailureNotice=""
        if appUpdatePath.isEmpty {
            appUpdateDownloading=true;appUpdateMessage="正在下载并校验安装包…";run(["desktop","app-update-download",appBundleVersion])
        } else {stageAppUpdate()}
    }
    func stageAppUpdate() {
        appUpdateDownloading=true;appUpdateStagedVersion="";appUpdateStagedPath="";appUpdateBackupPath=""
        appUpdateMessage="正在核对并准备新版 App…"
        run(["desktop","app-update-stage",appBundleVersion,Bundle.main.bundlePath])
    }
    /// 重启并更新: quit this App; app-swap.sh replaces it and opens the new one. Guard
    /// keeps running (quitting never stops it) and nothing else is touched.
    func installAppUpdate() {
        guard !busy,!appUpdateInstalling,!appUpdateStagedPath.isEmpty,!appUpdateBackupPath.isEmpty,let resource=liveRuntimeResource else {return}
        let fm=FileManager.default
        guard fm.fileExists(atPath:appUpdateStagedPath) else {
            appUpdateStagedVersion="";appUpdateStagedPath="";appUpdateBackupPath=""
            appUpdateMessage="准备好的新版已经不在了，请再点一次“更新”。";return
        }
        let script=resource.appendingPathComponent("core/runtime/app-swap.sh")
        let folder=URL(fileURLWithPath:NSTemporaryDirectory()).appendingPathComponent("cc-care-swap-"+UUID().uuidString)
        let helper=folder.appendingPathComponent("swap.sh")
        let identity=folder.appendingPathComponent("process-identity")
        do {
            try fm.createDirectory(at:folder,withIntermediateDirectories:false,attributes:[.posixPermissions:0o700])
            try fm.copyItem(at:script,to:helper)
            try fm.copyItem(at:resource.appendingPathComponent("core/runtime/native/process-identity"),to:identity)
            try fm.setAttributes([.posixPermissions:0o700],ofItemAtPath:helper.path)
            let p=Process();p.executableURL=URL(fileURLWithPath:"/bin/sh")
            p.arguments=[helper.path,String(ProcessInfo.processInfo.processIdentifier),Bundle.main.bundlePath,appUpdateStagedPath,appUpdateBackupPath,Self.appSwapResultPath]
            p.environment=["PATH":"/usr/bin:/bin:/usr/sbin:/sbin"]
            p.standardInput=FileHandle.nullDevice;p.standardOutput=FileHandle.nullDevice;p.standardError=FileHandle.nullDevice
            p.environment?["CC_CARE_PROCESS_IDENTITY"]=identity.path
            p.terminationHandler={ [weak self] process in
                guard process.terminationStatus != 0 else {return}
                Task { @MainActor in self?.appSwapDidFailToExit() }
            }
            try p.run()
        } catch {
            try? fm.removeItem(at:folder)
            appUpdateMessage="无法开始替换：\(error.localizedDescription)。可以改用“打开安装包”手动更新。";return
        }
        appUpdateInstalling=true;appUpdateMessage="正在退出并换成 \(appUpdateStagedVersion)，完成后会自动重新打开…"
        NSApp.terminate(nil)
    }
    func appSwapDidFailToExit() {
        guard appUpdateInstalling else {return}
        appUpdateInstalling=false
        appUpdateMessage="CC Care 没有完成替换。请等当前操作结束后再点“重启并更新”。"
    }
    func checkAppUpdate() {guard !busy,!appUpdateChecking else{return};appUpdateChecking=true;appUpdateMessage="正在检查公开发行仓库…";run(["desktop","app-update-check",appBundleVersion])}
    func downloadAppUpdate() {guard !busy,!appUpdateDownloading,!appUpdateVersion.isEmpty else{return};appUpdateDownloading=true;appUpdateMessage="正在下载并校验安装包…";run(["desktop","app-update-download",appBundleVersion])}
    func clearAppUpdateCache() {guard !busy,!appUpdateCleaning else{return};appUpdateCleaning=true;appUpdateMessage="正在清理已下载的安装包…";run(["desktop","app-update-cleanup",appBundleVersion,"all"])}
    func openDownloadedAppUpdate() {guard !appUpdatePath.isEmpty else{return};NSWorkspace.shared.open(URL(fileURLWithPath:appUpdatePath));appUpdateMessage="已打开已校验的安装包。请退出 CC Care 后，将新版拖入“应用程序”。安装完成后启动新版，会自动清理旧安装包。"}
    func revealAppUpdateCache() {
        let fm=FileManager.default
        if !appUpdatePath.isEmpty,fm.fileExists(atPath:appUpdatePath) {
            NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath:appUpdatePath)])
            return
        }
        if !appUpdateCacheRevealPath.isEmpty,fm.fileExists(atPath:appUpdateCacheRevealPath) {
            NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath:appUpdateCacheRevealPath)])
            return
        }
        if !appUpdateCacheRoot.isEmpty,fm.fileExists(atPath:appUpdateCacheRoot) {
            NSWorkspace.shared.open(URL(fileURLWithPath:appUpdateCacheRoot))
        }
    }
    func consumeAppUpdateCache(_ cache:[String:Any]?) {
        guard let cache else {return}
        let entries=cache["entries"] as? [[String:Any]] ?? []
        appUpdateCacheCount=entries.count
        appUpdateCacheBytes=(cache["totalBytes"] as? NSNumber)?.int64Value ?? 0
        appUpdateCacheMountedCount=(cache["mountedCount"] as? NSNumber)?.intValue ?? 0
        appUpdateCacheRoot=cache["root"] as? String ?? appUpdateCacheRoot
        appUpdateCacheRevealPath=(entries.first?["path"] as? String) ?? ""
        if !appUpdatePath.isEmpty {
            let paths=Set(entries.compactMap{$0["path"] as? String})
            if !paths.contains(appUpdatePath) {appUpdatePath="";appUpdateReused=false}
        }
    }
    func consumeAppUpdateCacheOnly(_ json:String) {
        guard let data=json.data(using:.utf8),let value=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any] else {return}
        if let cache=value["cache"] as? [String:Any] {consumeAppUpdateCache(cache)}
        else if value["entries"] != nil {consumeAppUpdateCache(value)}
    }
    func consumeAppUpdate(_ args:[String],_ json:String,succeeded:Bool)->Bool {
        guard args.first=="desktop",let action=args.dropFirst().first,["app-update-check","app-update-download","app-update-stage","app-update-cleanup","app-update-cache"].contains(action) else{return false}
        appUpdateChecking=false;appUpdateDownloading=false;appUpdateCleaning=false
        if action=="app-update-cache" {
            if succeeded {consumeAppUpdateCacheOnly(json)}
            return true
        }
        if action=="app-update-cleanup" {
            guard succeeded,let data=json.data(using:.utf8),let value=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any] else {
                appUpdateMessage=extractUpdateError(json) ?? "清理安装包缓存失败，请稍后重试。"
                return true
            }
            consumeAppUpdateCache(value["cache"] as? [String:Any])
            let removed=value["removed"] as? [[String:Any]] ?? []
            let removedBytes=(value["removedBytes"] as? NSNumber)?.int64Value ?? 0
            let skippedMounted=value["skippedMounted"] as? [[String:Any]] ?? []
            let mountedCheckFailed=value["mountedCheckFailed"] as? Bool ?? false
            if mountedCheckFailed {
                appUpdateMessage="无法检查磁盘映像挂载状态，已跳过删除以防误删正在使用的安装包。"
            } else if !skippedMounted.isEmpty && !removed.isEmpty {
                appUpdateMessage="已清理 \(removed.count) 个安装包（释放 \(formatUpdateBytes(removedBytes))）；另有 \(skippedMounted.count) 个仍在访达中挂载，请先推出磁盘映像后再清理。"
            } else if !skippedMounted.isEmpty {
                appUpdateMessage="安装包正在访达中挂载，请先在访达侧边栏推出 CC Care 磁盘映像后再清理。"
            } else if !removed.isEmpty {
                appUpdateMessage="已清理 \(removed.count) 个已下载的安装包，释放 \(formatUpdateBytes(removedBytes))。"
            } else {
                appUpdateMessage="当前没有需要清理的安装包缓存。"
            }
            return true
        }
        guard !operationCancelled,succeeded,let data=json.data(using:.utf8),let value=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any] else {
            appUpdateOneClick=false
            appUpdateInstalling=false
            appUpdateStagedVersion="";appUpdateStagedPath="";appUpdateBackupPath=""
            appUpdateMessage=operationCancelled ? "更新已停止，可以重试。" : (extractUpdateError(json) ?? "更新未完成，请重试。")
            return true
        }
        if action=="app-update-stage" {
            if value["staged"] as? Bool==true,let staged=value["stagedPath"] as? String,let backup=value["backupPath"] as? String {
                appUpdateStagedPath=staged;appUpdateBackupPath=backup;appUpdateStagedVersion=value["version"] as? String ?? appUpdateVersion
                appUpdateMessage="新版 \(appUpdateStagedVersion) 已下载、校验并准备好。点“重启并更新”，CC Care 会退出、替换并自动重新打开。"
            } else if value["available"] as? Bool==false {
                appUpdateMessage="当前已经是最新公开版。";appUpdateAvailable=false
            } else {appUpdateMessage="未能准备新版 App，请重试。"}
            appUpdateOneClick=false
            return true
        }
        applyAppUpdateResult(value,quiet:false)
        // One click: a finished download continues straight into preparing the new App.
        if appUpdateOneClick,action=="app-update-download",appUpdateAvailable,!appUpdatePath.isEmpty {stageAppUpdate()} else {appUpdateOneClick=false}
        return true
    }
    func applyAppUpdateResult(_ value:[String:Any],quiet:Bool) {
        appUpdateVersion=value["version"] as? String ?? ""
        appUpdateAvailable=value["available"] as? Bool ?? false
        appUpdatePath=value["path"] as? String ?? ""
        appUpdateReused=value["reused"] as? Bool ?? false
        consumeAppUpdateCache(value["cache"] as? [String:Any])
        if !appUpdateAvailable || (!appUpdateStagedVersion.isEmpty && appUpdateStagedVersion != appUpdateVersion) {appUpdateStagedVersion="";appUpdateStagedPath="";appUpdateBackupPath=""}
        if quiet {return}
        if appUpdateAvailable {
            if appUpdatePath.isEmpty {appUpdateMessage="发现新版本 \(appUpdateVersion)。下载后会先校验签名和 SHA256。"}
            else if appUpdateReused {appUpdateMessage="本地已有通过 SHA256 校验的 \(appUpdateVersion) 安装包，已直接复用。"}
            else {appUpdateMessage="安装包已下载并校验通过。"}
        } else {
            appUpdateMessage="当前已经是最新公开版。"
        }
    }
}

struct AppUpdatePanel:View {
    @EnvironmentObject var m:Controller
    @State private var confirmInstall=false
    private var working:Bool {m.appUpdateChecking || m.appUpdateDownloading || m.appUpdateInstalling}
    private var summary:String {
        if !m.appUpdateMessage.isEmpty {return m.appUpdateMessage}
        if m.appUpdateVersion.isEmpty {return ""}
        return m.appUpdateAvailable ? "发现新版本 \(m.appUpdateVersion)。":"当前已经是最新公开版。"
    }
    var body:some View {
        VStack(alignment:.leading,spacing:CareMetrics.pageSpacing) {
            CareGroup(title:"程序更新",detail:"只接受 CC Care 官方 GitHub 公开仓库的签名清单") {
                CareItemRow(icon:"app.badge",title:"当前版本",value:m.appBundleVersion)
                if !m.appUpdateVersion.isEmpty {CareDivider();CareItemRow(icon:"arrow.up.circle",title:"公开版本",value:m.appUpdateVersion)}
                if !summary.isEmpty {CareDivider();CareText(summary)}
                CareDivider()
                HStack(spacing:10) {
                    if !m.appUpdateStagedPath.isEmpty {
                        Button(m.appUpdateInstalling ? "正在更新…":"重启并更新"){confirmInstall=true}.buttonStyle(.carePrimary).disabled(m.busy || m.appUpdateInstalling)
                    } else if m.appUpdateAvailable {
                        Button(m.appUpdateDownloading ? "准备中…":"更新到 \(m.appUpdateVersion)"){m.startAppUpdate()}.buttonStyle(.carePrimary).disabled(m.busy || working)
                    } else {
                        Button(m.appUpdateChecking ? "检查中…":"检查更新"){m.checkAppUpdate()}.buttonStyle(.carePrimary).disabled(m.busy || working)
                    }
                    if !m.appUpdatePath.isEmpty {Button("打开安装包手动更新"){m.openDownloadedAppUpdate()}.buttonStyle(.careQuiet).disabled(m.busy || m.appUpdateInstalling)}
                    if m.appUpdateAvailable || !m.appUpdatePath.isEmpty {Button(m.appUpdateChecking ? "检查中…":"重新检查"){m.checkAppUpdate()}.buttonStyle(.careQuiet).disabled(m.busy || working)}
                    Spacer(minLength:0)
                }.padding(.horizontal,CareMetrics.rowInset).padding(.vertical,11)
            }
            if m.appUpdateCacheCount>0 || !m.appUpdateCacheRoot.isEmpty {
                CareGroup(title:"安装包缓存",detail:"安装包保存在本机缓存目录；升级到新版并启动后会自动清理旧安装包") {
                    CareItemRow(icon:"internaldrive",title:"已下载安装包",value:m.appUpdateCacheSummary)
                    if !m.appUpdateCacheDisplayRoot.isEmpty {CareDivider();CareItemRow(icon:"folder",title:"缓存目录",value:m.appUpdateCacheDisplayRoot)}
                    if m.appUpdateCacheMountedCount>0 {CareDivider();CareText("其中 \(m.appUpdateCacheMountedCount) 个安装包正在访达中挂载，自动和手动清理都会跳过它；请先在访达侧边栏推出磁盘映像。")}
                    if m.appUpdateCacheCount>0 {
                        CareDivider()
                        HStack(spacing:10) {
                            Button("在访达中显示"){m.revealAppUpdateCache()}.buttonStyle(.careQuiet)
                            Button(m.appUpdateCleaning ? "清理中…":"清理安装包"){m.clearAppUpdateCache()}.buttonStyle(.careQuiet).disabled(m.busy || m.appUpdateCleaning)
                            Spacer(minLength:0)
                        }.padding(.horizontal,CareMetrics.rowInset).padding(.vertical,11)
                    }
                }
            }
            CareGroup(title:"更新规则") {CareText("点“更新”后，安装包从公开 GitHub release 下载，必须通过更新清单签名和 SHA256 校验；随后在“应用程序”文件夹里准备好新版，并再核对一次版本、版本类型和代码签名。点“重启并更新”时 CC Care 退出，新版替换旧版后自动打开；换不成功会自动换回旧版。更新不会停止后台保护、删除环境或清除授权；更新后如需重新准备专用程序，会按已有的确认流程提示。放在磁盘映像里或没有写入权限的位置时，请用“打开安装包手动更新”。")}
        }
        .onAppear {if m.appUpdateVersion.isEmpty {m.checkAppUpdate()}}
        .alert("重启并更新到 \(m.appUpdateStagedVersion)？",isPresented:$confirmInstall) {
            Button("重启并更新"){m.installAppUpdate()}
            Button("取消",role:.cancel){}
        } message: {
            Text("CC Care 会退出，换成新版后自动重新打开。后台保护不会停止，已打开的 Claude 终端、VSCode 和 Firefox 不受影响；更新期间这个窗口会关闭几秒。")
        }
    }
}
