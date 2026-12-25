import Foundation
import CryptoKit

@main struct VerifyScriptPreview {
    static func main() throws {
        let root=URL(fileURLWithPath:"/private/tmp/cccare-script-reader-"+UUID().uuidString)
        defer {try? FileManager.default.removeItem(at:root)}
        let dir=root.appendingPathComponent("envs/work/script-previews")
        try FileManager.default.createDirectory(at:dir,withIntermediateDirectories:true)
        let file=dir.appendingPathComponent("fixture.json")
        let text="function main(config) { return config; }\n"
        let data=try JSONSerialization.data(withJSONObject:["schema":1,"environment":"work","script":"/fixture/cccare.js","before":NSNull(),"after":text,"stage":"connection"])
        try data.write(to:file);try FileManager.default.setAttributes([.posixPermissions:0o600],ofItemAtPath:file.path)
        let hash=SHA256.hash(data:data).map{String(format:"%02x",$0)}.joined()
        let ref=ScriptPreviewReference(["path":file.path,"sha256":hash])!
        let doc=try ScriptPreviewDocument.read(ref,environment:"work",root:root)
        precondition(doc.before==nil && doc.after==text && doc.stage=="connection")
        do {_=try ScriptPreviewDocument.read(ref,environment:"other",root:root);preconditionFailure("cross-profile preview accepted")}catch{}
        try Data("changed".utf8).write(to:file)
        do {_=try ScriptPreviewDocument.read(ref,environment:"work",root:root);preconditionFailure("modified preview accepted")}catch{}
        try data.write(to:file);try FileManager.default.setAttributes([.posixPermissions:0o644],ofItemAtPath:file.path)
        do {_=try ScriptPreviewDocument.read(ref,environment:"work",root:root);preconditionFailure("public preview accepted")}catch{}
        try FileManager.default.setAttributes([.posixPermissions:0o600],ofItemAtPath:file.path)
        let link=dir.appendingPathComponent("link.json");try FileManager.default.createSymbolicLink(at:link,withDestinationURL:file)
        do {_=try ScriptPreviewDocument.read(ScriptPreviewReference(["path":link.path,"sha256":hash])!,environment:"work",root:root);preconditionFailure("symlink preview accepted")}catch{}
        print("Local script preview: exact content, per-profile boundary, private permissions, hash and symlink checks passed.")
    }
}
