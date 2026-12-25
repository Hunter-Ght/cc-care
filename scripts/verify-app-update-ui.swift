import Foundation
import AppKit

@main struct VerifyAppUpdateUI {
    @MainActor static func main() async throws {
        let domain="local.cac.app-update-test."+UUID().uuidString
        let defaults=UserDefaults(suiteName:domain)!
        defer {defaults.removePersistentDomain(forName:domain)}

        var commands:[[String]]=[]
        let m=Controller(defaults:defaults,commandSink:{commands.append($0)})
        precondition(!m.appUpdateChecking && !m.appUpdateDownloading && !m.appUpdateCleaning)
        precondition(m.appUpdateCacheCount == 0 && m.appUpdateCacheBytes == 0)

        // 1. Check update -> reused verified local DMG populates path and cache summary
        m.checkAppUpdate()
        precondition(m.appUpdateChecking)
        precondition(commands.last?.prefix(2) == ["desktop","app-update-check"])
        let dmgPath="/tmp/cc-care-test/0.36.22/CC-Care-0.36.22-macOS-arm64.dmg"
        let checkJson="""
        {
          "version": "0.36.22",
          "available": true,
          "path": "\(dmgPath)",
          "downloaded": true,
          "reused": true,
          "cache": {
            "root": "/Users/mac/Library/Caches/CC Care/updates",
            "totalBytes": 134217728,
            "mountedCount": 0,
            "entries": [{"version":"0.36.22","path":"\(dmgPath)","size":134217728,"mounted":false}]
          }
        }
        """
        precondition(m.consumeAppUpdate(["desktop","app-update-check","0.36.21"],checkJson,succeeded:true))
        precondition(!m.appUpdateChecking)
        precondition(m.appUpdateAvailable && m.appUpdateVersion == "0.36.22")
        precondition(m.appUpdatePath == dmgPath && m.appUpdateReused)
        precondition(m.appUpdateCacheCount == 1 && m.appUpdateCacheBytes == 134217728)
        precondition(m.appUpdateMessage.contains("直接复用"))

        // 2. Manual cleanup when mounted -> skips mounted DMG, preserves appUpdatePath
        m.clearAppUpdateCache()
        precondition(m.appUpdateCleaning)
        precondition(commands.last == ["desktop","app-update-cleanup",m.appBundleVersion,"all"])
        let mountedCleanupJson="""
        {
          "mode": "all",
          "removed": [],
          "removedBytes": 0,
          "skippedMounted": [{"version":"0.36.22","path":"\(dmgPath)","size":134217728}],
          "mountedCheckFailed": false,
          "cache": {
            "root": "/Users/mac/Library/Caches/CC Care/updates",
            "totalBytes": 134217728,
            "mountedCount": 1,
            "entries": [{"version":"0.36.22","path":"\(dmgPath)","size":134217728,"mounted":true}]
          }
        }
        """
        precondition(m.consumeAppUpdate(["desktop","app-update-cleanup","0.36.21","all"],mountedCleanupJson,succeeded:true))
        precondition(!m.appUpdateCleaning)
        precondition(m.appUpdatePath == dmgPath,"Mounted DMG path should remain openable")
        precondition(m.appUpdateCacheMountedCount == 1)
        precondition(m.appUpdateMessage.contains("访达侧边栏推出"))

        // 3. Manual cleanup after eject -> clears cache and clears appUpdatePath
        m.clearAppUpdateCache()
        let fullCleanupJson="""
        {
          "mode": "all",
          "removed": [{"version":"0.36.22","path":"\(dmgPath)","size":134217728}],
          "removedBytes": 134217728,
          "skippedMounted": [],
          "mountedCheckFailed": false,
          "cache": {
            "root": "/Users/mac/Library/Caches/CC Care/updates",
            "totalBytes": 0,
            "mountedCount": 0,
            "entries": []
          }
        }
        """
        precondition(m.consumeAppUpdate(["desktop","app-update-cleanup","0.36.21","all"],fullCleanupJson,succeeded:true))
        precondition(!m.appUpdateCleaning)
        precondition(m.appUpdatePath.isEmpty && !m.appUpdateReused)
        precondition(m.appUpdateCacheCount == 0 && m.appUpdateCacheBytes == 0)
        precondition(m.appUpdateMessage.contains("已清理 1 个"))

        // 4. Failed check resets appUpdateChecking and surfaces structured error
        m.checkAppUpdate()
        precondition(m.appUpdateChecking)
        precondition(m.consumeAppUpdate(["desktop","app-update-check","0.36.21"],"{\"error\":\"更新服务器返回 HTTP 403\"}",succeeded:false))
        precondition(!m.appUpdateChecking)
        precondition(m.appUpdateMessage == "更新服务器返回 HTTP 403")

        // 5. Download failure and retry, then an incomplete staging result.
        m.applyAppUpdateResult(["available":true,"version":"0.36.22"],quiet:true)
        m.startAppUpdate()
        precondition(m.appUpdateDownloading && m.appUpdateOneClick)
        precondition(commands.last?.prefix(2) == ["desktop","app-update-download"])
        precondition(m.consumeAppUpdate(["desktop","app-update-download"],"",succeeded:false))
        precondition(!m.appUpdateDownloading && !m.appUpdateOneClick && m.appUpdateAvailable)
        m.startAppUpdate()
        precondition(m.consumeAppUpdate(["desktop","app-update-download"],checkJson,succeeded:true))
        precondition(m.appUpdateDownloading && commands.last?.prefix(2) == ["desktop","app-update-stage"])
        precondition(m.consumeAppUpdate(["desktop","app-update-stage"],"{}",succeeded:true))
        precondition(!m.appUpdateDownloading && !m.appUpdateOneClick && m.appUpdateAvailable && m.appUpdateStagedPath.isEmpty)

        // 6. A replacement helper that cannot finish leaves a usable retry button.
        m.appUpdateInstalling=true
        m.appUpdateStagedPath="/tmp/test-staged.app"
        m.appSwapDidFailToExit()
        precondition(!m.appUpdateInstalling && m.appUpdateStagedPath == "/tmp/test-staged.app")

        print("AppUpdate UI state, reuse, cleanup and error handling verified.")
    }
}
