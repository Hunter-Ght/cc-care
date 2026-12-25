import Foundation

@main struct VerifyProjectStore {
    static func main() throws {
        let domain = "local.cac.project-store-test." + UUID().uuidString
        let defaults = UserDefaults(suiteName: domain)!
        defer { defaults.removePersistentDomain(forName: domain) }
        let temporary = FileManager.default.temporaryDirectory.appendingPathComponent("cac-project-store-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: temporary, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: temporary) }
        let marker = temporary.appendingPathComponent("user-work.txt")
        try Data("keep user work".utf8).write(to: marker)
        var instant = Date(timeIntervalSince1970: 1_000)
        let store = ProjectStore(defaults: defaults, now: { instant })

        try store.seed(profile: "a", path: temporary.path + "/.")
        precondition(store.list(profile: "a").count == 1)
        precondition(store.list(profile: "a")[0].lastOpened == nil)
        // Adding several folders is durable without launching them. Existing
        // opened metadata is never refreshed merely by choosing the folder.
        instant.addTimeInterval(1)
        let firstAdded=try store.add(profile:"added",path:temporary.path+"/first")
        instant.addTimeInterval(1)
        let secondAdded=try store.add(profile:"added",path:temporary.path+"/second")
        precondition(firstAdded.lastOpened==nil && secondAdded.lastOpened==nil)
        let addedStore=ProjectStore(defaults:defaults)
        precondition(addedStore.list(profile:"added").map(\.path)==[secondAdded.path,firstAdded.path])
        precondition(addedStore.list(profile:"added").allSatisfy{$0.lastOpened==nil})
        instant.addTimeInterval(1)
        _=try store.add(profile:"added",path:firstAdded.path+"/.")
        precondition(store.list(profile:"added").count==2 && store.list(profile:"added")[1].addedAt==firstAdded.addedAt)
        try store.remember(profile:"added",path:firstAdded.path,mode:.cli)
        let opened=store.list(profile:"added")[0]
        precondition(opened.path==firstAdded.path && opened.lastOpened==instant && opened.preferredMode == .cli)
        instant.addTimeInterval(1)
        _=try store.add(profile:"added",path:firstAdded.path)
        precondition(store.list(profile:"added")[0]==opened)
        precondition(store.list(profile:"untouched").isEmpty)
        try store.forget(profile:"added",path:secondAdded.path)
        precondition(store.list(profile:"added").count==1 && FileManager.default.fileExists(atPath:marker.path))
        // Existing v1 records with no addedAt remain readable and unmodified.
        let legacyKey="project-legacy-fixture"
        let legacy=try JSONSerialization.data(withJSONObject:[["path":temporary.path,"pinned":true,"preferredMode":"cli","lastOpened":100.0]])
        defaults.set(["old":legacy],forKey:legacyKey)
        let oldStore=ProjectStore(defaults:defaults,key:legacyKey)
        let oldRecord=oldStore.list(profile:"old")[0]
        precondition(oldRecord.addedAt==nil && oldRecord.pinned && oldRecord.preferredMode == .cli)
        _=try oldStore.add(profile:"old",path:temporary.path)
        precondition((defaults.dictionary(forKey:legacyKey) as? [String:Data])?["old"]==legacy)
        for index in 0..<20 {
            instant.addTimeInterval(1)
            try store.remember(profile:"full",path:"/opened-\(index)",mode:.cli)
        }
        instant.addTimeInterval(1)
        _=try store.add(profile:"full",path:"/new-not-opened")
        precondition(store.list(profile:"full").count==20 && store.list(profile:"full")[0].path=="/new-not-opened")
        precondition(store.list(profile:"full")[0].lastOpened==nil && !store.list(profile:"full").contains{$0.path=="/opened-0"})
        try store.seed(profile: "a", path: "/do-not-replace-selection")
        precondition(store.list(profile: "a")[0].path == temporary.path)
        try store.remember(profile: "a", path: temporary.path + "/../" + temporary.lastPathComponent, mode: .cli)
        let reloaded = ProjectStore(defaults: defaults)
        precondition(reloaded.list(profile: "a").count == 1)
        precondition(reloaded.list(profile: "a")[0].preferredMode == .cli)
        precondition(reloaded.list(profile: "a")[0].lastOpened == instant)
        precondition(reloaded.list(profile: "a")[0].isDirectoryAvailable)
        precondition(store.list(profile: "b").isEmpty)
        try store.remember(profile: "b", path: temporary.path, mode: .vscode)
        precondition(store.list(profile: "b")[0].preferredMode == .vscode)
        precondition(store.list(profile: "a")[0].preferredMode == .cli)

        try store.setPinned(profile: "a", path: temporary.path, pinned: true)
        for index in 0..<25 {
            instant.addTimeInterval(1)
            try store.remember(profile: "a", path: "/missing-project-\(index)", mode: .vscode)
        }
        let bounded = store.list(profile: "a")
        precondition(bounded.count == 21 && bounded.first?.path == temporary.path && bounded.first?.pinned == true)
        precondition(bounded[1].path == "/missing-project-24" && !bounded[1].isDirectoryAvailable)
        precondition(!bounded.contains { $0.path == "/missing-project-0" })
        for index in 0..<19 { try store.setPinned(profile: "a", path: "/pinned-\(index)", pinned: true) }
        precondition(store.list(profile: "a").count == 40)
        do { try store.setPinned(profile: "a", path: "/excess-pinned", pinned: true); preconditionFailure("pin limit must reject") }
        catch ProjectStoreError.pinnedLimit { }
        precondition(store.list(profile: "a").filter(\.pinned).count == 20)
        try store.setPinned(profile: "a", path: temporary.path, pinned: false)
        precondition(store.list(profile: "a").filter(\.pinned).count == 19)
        try store.forget(profile: "b", path: temporary.path)
        precondition(store.list(profile: "b").isEmpty)
        try store.seed(profile: "b", path: temporary.path)
        precondition(store.list(profile: "b").isEmpty, "removed projects must not reappear during migration")
        let remainingMarker = try Data(contentsOf: marker)
        precondition(remainingMarker == Data("keep user work".utf8))

        let decomposed = try ProjectStore.normalizedPath("/cafe\u{301}/file")
        let composed = try ProjectStore.normalizedPath("/café/file")
        precondition(decomposed == composed)
        for invalid in ["relative/path", "~/project", "/line\nbreak", "/line\rbreak", "/nul\0byte"] {
            do { _ = try store.remember(profile: "a", path: invalid, mode: .cli); preconditionFailure("invalid path accepted") }
            catch ProjectStoreError.invalidPath { }
        }
        defaults.set(["corrupt": Data("broken".utf8)], forKey: "cac.projects.v1")
        do { try store.remember(profile: "corrupt", path: temporary.path, mode: .cli); preconditionFailure("corrupt list overwritten") }
        catch ProjectStoreError.unreadable { }
        do { _ = try store.add(profile:"corrupt",path:temporary.path);preconditionFailure("corrupt list overwritten by add") }
        catch ProjectStoreError.unreadable { }
        precondition((defaults.dictionary(forKey: "cac.projects.v1") as? [String: Data])?["corrupt"] == Data("broken".utf8))
        print("ProjectStore passed: isolated persistence, normalization, successful-launch timestamps, pinned retention/limits, missing directories and non-destructive removal.")
    }
}
