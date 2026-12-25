import SwiftUI
import AppKit
import Darwin

/// Current on-disk state of CC Care's macOS login auto-start LaunchAgent.
/// Controls only the desktop app / menu bar item; never modifies Guard services.
struct AutoStartState:Equatable {
    enum Issue:Equatable {
        case none
        case unsupportedLocation(String)
        case malformed(String)
        case pathMismatch(String)
        case targetMissing(String)
    }

    let enabled:Bool
    let plistPath:String
    let configuredPath:String?
    let currentAppPath:String
    let canEnable:Bool
    let issue:Issue

    var summary:String {
        if enabled {
            switch issue {
            case .malformed:return "文件异常"
            case .targetMissing:return "路径已失效"
            case .pathMismatch:return "指向其他位置"
            default:return "已开启"
            }
        }
        return "关闭"
    }

    var detail:String {
        if enabled {
            switch issue {
            case .malformed(let text):return text
            case .targetMissing(let path):return "已写入登录自启，但目标应用已不存在（\(path)）。可更新为当前位置或关闭。"
            case .pathMismatch(let path):return "已写入登录自启，但当前指向其他位置（\(path)）。"
            default:return "登录 macOS 后自动在顶部菜单栏静默运行，不弹出主窗口；是否生效同时受系统“登录项与扩展”控制。"
            }
        }
        if case .unsupportedLocation(let reason)=issue {return reason}
        return "登录 macOS 后自动在顶部菜单栏启动 CC Care，不弹出主窗口；不影响已部署的后台保护。"
    }

    var needsAttention:Bool {
        guard enabled else {return false}
        switch issue {
        case .malformed,.targetMissing,.pathMismatch:return true
        default:return false
        }
    }
}

enum AutoStartError:LocalizedError {
    case message(String)
    var errorDescription:String? {
        switch self {case .message(let text):return text}
    }
}

/// Manages `~/Library/LaunchAgents/local.cac.desktop.autostart.plist`.
/// Uses a user LaunchAgent rather than SMAppService because CC Care ships with
/// local ad-hoc signing (`codesign --sign -`) and DMG overwrite updates.
struct CareAutoStart {
    static let label="local.cac.desktop.autostart"
    static let bundleIdentifier="local.cac.desktop"
    static let backgroundFlag="--background"
    static let systemLoginItemsURL=URL(string:"x-apple.systempreferences:com.apple.LoginItems-Settings.extension")!

    let homeDirectory:URL
    let bundlePath:String
    let allowedRoots:[String]
    let runLaunchctl:Bool

    init(
        homeDirectory:URL=FileManager.default.homeDirectoryForCurrentUser,
        bundlePath:String=Bundle.main.bundlePath,
        allowedRoots:[String]?=nil,
        runLaunchctl:Bool=true
    ) {
        self.homeDirectory=homeDirectory
        self.bundlePath=bundlePath
        let homeApps=homeDirectory.appendingPathComponent("Applications",isDirectory:true).standardizedFileURL.path
        self.allowedRoots=allowedRoots ?? ["/Applications",homeApps]
        self.runLaunchctl=runLaunchctl
    }

    static var fixture:CareAutoStart {
        CareAutoStart(homeDirectory:URL(fileURLWithPath:"/nonexistent-cccare-autostart",isDirectory:true),bundlePath:"/Applications/CC Care.app",runLaunchctl:false)
    }

    var launchAgentsDirectory:URL {
        homeDirectory.appendingPathComponent("Library/LaunchAgents",isDirectory:true)
    }

    var plistURL:URL {
        launchAgentsDirectory.appendingPathComponent(Self.label+".plist")
    }

    func plistDictionary(forAppPath appPath:String)->[String:Any] {
        [
            "Label":Self.label,
            "AssociatedBundleIdentifiers":Self.bundleIdentifier,
            "LimitLoadToSessionType":"Aqua",
            "RunAtLoad":true,
            "KeepAlive":false,
            "ProgramArguments":["/usr/bin/open","-g",appPath,"--args",Self.backgroundFlag]
        ]
    }

    func inspect()->AutoStartState {
        let normalized=URL(fileURLWithPath:bundlePath).standardizedFileURL.path
        let validation=validateBundlePath(normalized)
        let validAppPath:String?
        let unsupportedReason:String?
        switch validation {
        case .success(let path):validAppPath=path;unsupportedReason=nil
        case .failure(let error):validAppPath=nil;unsupportedReason=error.localizedDescription
        }

        switch statPath(plistURL.path) {
        case .missing:
            return AutoStartState(
                enabled:false,
                plistPath:plistURL.path,
                configuredPath:nil,
                currentAppPath:normalized,
                canEnable:validAppPath != nil,
                issue:unsupportedReason.map{.unsupportedLocation($0)} ?? .none
            )
        case .symlink:
            return AutoStartState(
                enabled:true,
                plistPath:plistURL.path,
                configuredPath:nil,
                currentAppPath:normalized,
                canEnable:false,
                issue:.malformed("自启配置是符号链接，出于安全考虑不会自动修改或删除；请手动检查 ~/Library/LaunchAgents。")
            )
        case .other:
            return AutoStartState(
                enabled:true,
                plistPath:plistURL.path,
                configuredPath:nil,
                currentAppPath:normalized,
                canEnable:false,
                issue:.malformed("自启配置路径不是普通文件，不会自动覆写或删除；请手动检查 ~/Library/LaunchAgents。")
            )
        case .regular:
            guard let targetPath=readManagedTargetPath() else {
                return AutoStartState(
                    enabled:true,
                    plistPath:plistURL.path,
                    configuredPath:nil,
                    currentAppPath:normalized,
                    canEnable:false,
                    issue:.malformed("现有自启配置格式无法识别，不会自动覆写；请手动检查或删除该文件。")
                )
            }
            let targetExists=appBundleExists(at:targetPath)
            let issue:AutoStartState.Issue
            if !targetExists {
                issue = .targetMissing(targetPath)
            } else if let validAppPath,targetPath != validAppPath {
                issue = .pathMismatch(targetPath)
            } else {
                issue = .none
            }
            return AutoStartState(
                enabled:true,
                plistPath:plistURL.path,
                configuredPath:targetPath,
                currentAppPath:normalized,
                canEnable:validAppPath != nil,
                issue:issue
            )
        }
    }

    @discardableResult
    func enable() throws -> AutoStartState {
        let appPath:String
        switch validateBundlePath(URL(fileURLWithPath:bundlePath).standardizedFileURL.path) {
        case .success(let path):appPath=path
        case .failure(let error):throw error
        }

        try ensureSafeLaunchAgentsDirectory()
        switch statPath(plistURL.path) {
        case .missing:break
        case .symlink:
            throw AutoStartError.message("自启配置是符号链接，出于安全考虑不会自动覆写。")
        case .other:
            throw AutoStartError.message("自启配置路径不是普通文件，不会自动覆写。")
        case .regular:
            guard readManagedTargetPath() != nil else {
                throw AutoStartError.message("现有自启配置格式无法识别，不会自动覆写；请手动检查或删除该文件。")
            }
        }

        let data:Data
        do {
            data=try PropertyListSerialization.data(fromPropertyList:plistDictionary(forAppPath:appPath),format:.xml,options:0)
        } catch {
            throw AutoStartError.message("生成登录自启配置失败。")
        }

        do {
            try data.write(to:plistURL,options:.atomic)
            try FileManager.default.setAttributes([.posixPermissions:0o644],ofItemAtPath:plistURL.path)
        } catch {
            throw AutoStartError.message("无法写入登录自启配置：\(error.localizedDescription)")
        }
        return inspect()
    }

    @discardableResult
    func disable() throws -> AutoStartState {
        switch statPath(plistURL.path) {
        case .missing:
            return inspect()
        case .symlink:
            throw AutoStartError.message("自启配置是符号链接，出于安全考虑不会自动删除。")
        case .other:
            throw AutoStartError.message("自启配置路径不是普通文件，不会自动删除。")
        case .regular:
            guard hasManagedLabel() else {
                throw AutoStartError.message("现有自启配置不是由 CC Care 管理的格式，不会自动删除；请手动检查该文件。")
            }
        }

        do {
            try FileManager.default.removeItem(at:plistURL)
        } catch {
            throw AutoStartError.message("无法移除登录自启配置：\(error.localizedDescription)")
        }

        if runLaunchctl {
            bootoutExitedJobIfPresent()
        }
        return inspect()
    }

    func validateBundlePath(_ normalizedPath:String)->Result<String,AutoStartError> {
        guard !normalizedPath.isEmpty,normalizedPath.hasPrefix("/"),normalizedPath.hasSuffix(".app") else {
            return .failure(.message("请从已安装的 CC Care.app 运行，再开启开机自动启动。"))
        }
        let alwaysEphemeral=["/Volumes/","/AppTranslocation/","/.Trash/"]
        if alwaysEphemeral.contains(where:{normalizedPath.contains($0)}) {
            return .failure(.message("当前应用运行在磁盘镜像或临时位置，请先将 CC Care 移入“应用程序”文件夹，再开启开机自动启动。"))
        }
        let parent=URL(fileURLWithPath:normalizedPath).deletingLastPathComponent().standardizedFileURL.path
        let normalizedRoots=allowedRoots.map{URL(fileURLWithPath:$0).standardizedFileURL.path}
        guard normalizedRoots.contains(where:{parent == $0 || parent.hasPrefix($0+"/")}) else {
            let tempMarkers=["/private/var/folders/","/var/folders/","/private/tmp/","/tmp/"]
            if tempMarkers.contains(where:{normalizedPath.contains($0)}) {
                return .failure(.message("当前应用运行在磁盘镜像或临时位置，请先将 CC Care 移入“应用程序”文件夹，再开启开机自动启动。"))
            }
            return .failure(.message("请先将 CC Care 放入“应用程序”文件夹（/Applications 或 ~/Applications），再开启开机自动启动。"))
        }
        switch statPath(normalizedPath) {
        case .symlink:
            return .failure(.message("不支持为符号链接路径开启开机自动启动，请从实际安装的 CC Care.app 运行。"))
        case .other:
            guard appBundleExists(at:normalizedPath) else {
                return .failure(.message("无法确认 CC Care.app 的可执行文件与标识，暂不能开启开机自动启动。"))
            }
            return .success(normalizedPath)
        case .missing,.regular:
            return .failure(.message("当前路径不是有效的 CC Care.app 安装包。"))
        }
    }

    private enum StatKind {case missing,regular,symlink,other}

    private func statPath(_ path:String)->StatKind {
        var info=stat()
        guard lstat(path,&info)==0 else {return .missing}
        let kind=info.st_mode & S_IFMT
        if kind == S_IFLNK {return .symlink}
        if kind == S_IFREG {return .regular}
        return .other
    }

    private func ensureSafeLaunchAgentsDirectory() throws {
        let library=homeDirectory.appendingPathComponent("Library",isDirectory:true)
        if case .symlink=statPath(library.path) {
            throw AutoStartError.message("Library 目录是符号链接，出于安全考虑不会自动写入自启配置。")
        }
        switch statPath(launchAgentsDirectory.path) {
        case .missing:
            do {
                try FileManager.default.createDirectory(at:launchAgentsDirectory,withIntermediateDirectories:true,attributes:[.posixPermissions:0o755])
            } catch {
                throw AutoStartError.message("无法创建 ~/Library/LaunchAgents 目录：\(error.localizedDescription)")
            }
        case .symlink:
            throw AutoStartError.message("~/Library/LaunchAgents 是符号链接，出于安全考虑不会自动写入自启配置。")
        case .regular:
            throw AutoStartError.message("~/Library/LaunchAgents 不是目录，无法写入自启配置。")
        case .other:
            var isDir:ObjCBool=false
            guard FileManager.default.fileExists(atPath:launchAgentsDirectory.path,isDirectory:&isDir),isDir.boolValue else {
                throw AutoStartError.message("~/Library/LaunchAgents 不是有效目录。")
            }
        }
    }

    private func appBundleExists(at appPath:String)->Bool {
        var isDir:ObjCBool=false
        guard FileManager.default.fileExists(atPath:appPath,isDirectory:&isDir),isDir.boolValue else {return false}
        if case .symlink=statPath(appPath) {return false}
        let infoURL=URL(fileURLWithPath:appPath).appendingPathComponent("Contents/Info.plist")
        guard let data=try? Data(contentsOf:infoURL),
              let plist=(try? PropertyListSerialization.propertyList(from:data,options:[],format:nil)) as? [String:Any],
              plist["CFBundleIdentifier"] as? String == Self.bundleIdentifier,
              let executable=plist["CFBundleExecutable"] as? String,
              !executable.isEmpty,!executable.contains("/") else {return false}
        let execPath=URL(fileURLWithPath:appPath).appendingPathComponent("Contents/MacOS").appendingPathComponent(executable).path
        return FileManager.default.isExecutableFile(atPath:execPath)
    }

    private func readPlistDictionary()->[String:Any]? {
        guard let data=try? Data(contentsOf:plistURL),
              let raw=try? PropertyListSerialization.propertyList(from:data,options:[],format:nil),
              let dict=raw as? [String:Any] else {return nil}
        return dict
    }

    private func hasManagedLabel()->Bool {
        readPlistDictionary()?["Label"] as? String == Self.label
    }

    private func readManagedTargetPath()->String? {
        guard let dict=readPlistDictionary(),
              dict["Label"] as? String == Self.label,
              dict["RunAtLoad"] as? Bool == true,
              let session=dict["LimitLoadToSessionType"] as? String,session == "Aqua",
              let args=dict["ProgramArguments"] as? [String],
              args.count >= 5,
              args[0] == "/usr/bin/open",
              args[1] == "-g",
              args[3] == "--args",
              args[4] == Self.backgroundFlag,
              !args[2].isEmpty else {return nil}
        return args[2]
    }

    private func bootoutExitedJobIfPresent() {
        let label=Self.label,uid=getuid()
        DispatchQueue.global(qos:.utility).async {
            let task=Process()
            task.executableURL=URL(fileURLWithPath:"/bin/launchctl")
            task.arguments=["bootout","gui/\(uid)/\(label)"]
            task.standardOutput=FileHandle.nullDevice
            task.standardError=FileHandle.nullDevice
            do {
                try task.run()
                task.waitUntilExit()
            } catch {}
        }
    }
}

extension Controller {
    func refreshAutoStartState() {
        autoStartState=autoStart.inspect()
    }

    func setAutoStart(_ enabled:Bool) {
        autoStartMessage=""
        do {
            if enabled {
                autoStartState=try autoStart.enable()
                showToast("已开启开机自动启动")
            } else {
                autoStartState=try autoStart.disable()
                showToast("已关闭开机自动启动")
            }
        } catch {
            autoStartMessage=error.localizedDescription
            autoStartState=autoStart.inspect()
        }
    }

    func openSystemLoginItems() {
        NSWorkspace.shared.open(CareAutoStart.systemLoginItemsURL)
    }
}
