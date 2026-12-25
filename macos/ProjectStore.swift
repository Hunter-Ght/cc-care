import Foundation

enum ProjectMode: String, Codable, CaseIterable {
    case vscode
    case cli
}

struct ProjectRecord: Codable, Identifiable, Equatable {
    let path: String
    var lastOpened: Date?
    var pinned: Bool
    var preferredMode: ProjectMode
    var addedAt: Date? = nil

    var id: String { path }
    var name: String {
        let component = URL(fileURLWithPath: path, isDirectory: true).lastPathComponent
        return component.isEmpty ? path : component
    }
    /// Availability only; listing projects never enumerates their contents.
    var isDirectoryAvailable: Bool {
        var directory: ObjCBool = false
        return FileManager.default.fileExists(atPath: path, isDirectory: &directory) && directory.boolValue
    }
}

enum ProjectStoreError: LocalizedError {
    case invalidPath
    case invalidProfile
    case pinnedLimit
    case unreadable

    var errorDescription: String? {
        switch self {
        case .invalidPath: return "请选择完整的项目文件夹路径，路径不能包含换行或空字符。"
        case .invalidProfile: return "请先选择使用的配置。"
        case .pinnedLimit: return "最多固定 20 个项目，请先取消固定一个项目。"
        case .unreadable: return "项目列表无法读取，已保留原来的记录。"
        }
    }
}

/// A convenience index only. It never creates, removes, or modifies project files.
/// Adding persists the folder immediately; only remember records an opening.
final class ProjectStore {
    static let recentLimit = 20
    static let pinnedLimit = 20
    private let defaults: UserDefaults
    private let key: String
    private let now: () -> Date

    init(defaults: UserDefaults = .standard, key: String = "cac.projects.v1", now: @escaping () -> Date = { Date() }) {
        self.defaults = defaults
        self.key = key
        self.now = now
    }

    static func normalizedPath(_ path: String) throws -> String {
        guard path.hasPrefix("/"), !path.unicodeScalars.contains(where: {
            $0.value == 0 || CharacterSet.newlines.contains($0)
        }) else { throw ProjectStoreError.invalidPath }
        // Lexical normalization only: do not follow symlinks into a different project.
        return URL(fileURLWithPath: path, isDirectory: true).standardizedFileURL.path.precomposedStringWithCanonicalMapping
    }

    func list(profile: String) -> [ProjectRecord] {
        (try? read(profile: profile)) ?? []
    }

    @discardableResult
    func add(profile: String, path: String) throws -> ProjectRecord {
        let normalized = try Self.normalizedPath(path)
        var records = try read(profile: profile)
        if let existing = records.first(where: { $0.path == normalized }) { return existing }
        let record = ProjectRecord(path: normalized, lastOpened: nil, pinned: false, preferredMode: .vscode, addedAt: now())
        records.append(record)
        try write(records, profile: profile)
        return record
    }

    @discardableResult
    func remember(profile: String, path: String, mode: ProjectMode) throws -> ProjectRecord {
        let normalized = try Self.normalizedPath(path)
        var records = try read(profile: profile)
        var record = records.first(where: { $0.path == normalized }) ?? ProjectRecord(path: normalized, lastOpened: nil, pinned: false, preferredMode: mode)
        record.lastOpened = now()
        record.preferredMode = mode
        records.removeAll { $0.path == normalized }
        records.append(record)
        try write(records, profile: profile)
        return record
    }

    /// Preserve the previous single project selection, without claiming it was opened.
    func seed(profile: String, path: String, mode: ProjectMode = .vscode) throws {
        guard !path.isEmpty else { return }
        let records = try read(profile: profile)
        guard records.isEmpty else { return }
        // An explicitly emptied list must stay empty on the next app launch.
        if let profiles = defaults.dictionary(forKey: key), profiles[profile] != nil { return }
        let normalized = try Self.normalizedPath(path)
        try write([ProjectRecord(path: normalized, lastOpened: nil, pinned: false, preferredMode: mode)], profile: profile)
    }

    func setPinned(profile: String, path: String, pinned: Bool) throws {
        let normalized = try Self.normalizedPath(path)
        var records = try read(profile: profile)
        let index = records.firstIndex(where: { $0.path == normalized })
        if pinned, index.map({ !records[$0].pinned }) ?? true,
           records.filter({ $0.pinned }).count >= Self.pinnedLimit { throw ProjectStoreError.pinnedLimit }
        if let index {
            records[index].pinned = pinned
        } else {
            guard pinned else { return }
            records.append(ProjectRecord(path: normalized, lastOpened: nil, pinned: pinned, preferredMode: .vscode))
        }
        try write(records, profile: profile)
    }

    func forget(profile: String, path: String) throws {
        let normalized = try Self.normalizedPath(path)
        var records = try read(profile: profile)
        records.removeAll { $0.path == normalized }
        try write(records, profile: profile)
    }

    private func read(profile: String) throws -> [ProjectRecord] {
        guard !profile.isEmpty else { throw ProjectStoreError.invalidProfile }
        guard let stored = defaults.object(forKey: key) else { return [] }
        guard let profiles = stored as? [String: Data] else { throw ProjectStoreError.unreadable }
        guard let data = profiles[profile] else { return [] }
        guard let decoded = try? JSONDecoder().decode([ProjectRecord].self, from: data),
              decoded.allSatisfy({ (try? Self.normalizedPath($0.path)) == $0.path }),
              Set(decoded.map(\.path)).count == decoded.count,
              decoded.filter({ $0.pinned }).count <= Self.pinnedLimit,
              decoded.filter({ !$0.pinned }).count <= Self.recentLimit else { throw ProjectStoreError.unreadable }
        return sorted(decoded)
    }

    private func write(_ records: [ProjectRecord], profile: String) throws {
        guard !profile.isEmpty else { throw ProjectStoreError.invalidProfile }
        let pinned = sorted(records.filter(\.pinned))
        guard pinned.count <= Self.pinnedLimit else { throw ProjectStoreError.pinnedLimit }
        let recent = sorted(records.filter { !$0.pinned }).prefix(Self.recentLimit)
        var profiles: [String: Data]
        if let stored = defaults.object(forKey: key) {
            guard let value = stored as? [String: Data] else { throw ProjectStoreError.unreadable }
            profiles = value
        } else { profiles = [:] }
        profiles[profile] = try JSONEncoder().encode(pinned + recent)
        defaults.set(profiles, forKey: key)
    }

    private func sorted(_ records: [ProjectRecord]) -> [ProjectRecord] {
        records.sorted {
            if $0.pinned != $1.pinned { return $0.pinned }
            let left = $0.lastOpened ?? $0.addedAt ?? .distantPast
            let right = $1.lastOpened ?? $1.addedAt ?? .distantPast
            if left != right { return left > right }
            return $0.path < $1.path
        }
    }
}
