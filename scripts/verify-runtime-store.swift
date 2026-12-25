import Foundation
import CryptoKit
@main struct VerifyRuntimeStore {
 static func hash(_ data:Data)->String {SHA256.hash(data:data).map{String(format:"%02x",$0)}.joined()}
 static func main() throws {
  let fm=FileManager.default,root=fm.temporaryDirectory.appendingPathComponent("cac-runtime-test-"+UUID().uuidString)
  defer {try? fm.removeItem(at:root)}
  let source=root.appendingPathComponent("source"),store=root.appendingPathComponent("store")
  try fm.createDirectory(at:source.appendingPathComponent("lib"),withIntermediateDirectories:true)
  let executable=source.appendingPathComponent("node"),payload=Data("fixture-executable".utf8)
  try payload.write(to:executable);try fm.setAttributes([.posixPermissions:0o750],ofItemAtPath:executable.path)
  // A downloaded App carries quarantine; the cloned runtime must not.
  guard setxattr(executable.path,"com.apple.quarantine","0081;0;fixture;",15,0,0)==0 else {fatalError("fixture quarantine")}
  let manifest=try JSONSerialization.data(withJSONObject:["node":hash(payload)],options:[.sortedKeys])
  try manifest.write(to:source.appendingPathComponent("runtime-manifest.json"));try Data(hash(manifest).utf8).write(to:source.appendingPathComponent("runtime-id"))
  let destination=try RuntimeStore.prepare(source:source,root:store,processBirth:{"proc-start:1:0"})
  guard try Data(contentsOf:destination.appendingPathComponent("node"))==payload else {fatalError("copy differs")}
  let permissions=(try fm.attributesOfItem(atPath:destination.appendingPathComponent("node").path)[.posixPermissions] as? NSNumber)?.intValue
  guard permissions==0o750 else {fatalError("executable mode lost")}
  guard getxattr(destination.appendingPathComponent("node").path,"com.apple.quarantine",nil,0,0,XATTR_NOFOLLOW)<0 else {fatalError("quarantine copied into runtime")}
  _ = try RuntimeStore.prepare(source:source,root:store,processBirth:{"proc-start:1:0"})
  let mutation=root.appendingPathComponent("environment-sessions/mutation.lock")
  try fm.createDirectory(at:mutation,withIntermediateDirectories:true)
  do {_ = try RuntimeStore.prepare(source:source,root:store,processBirth:{"proc-start:1:0"});fatalError("active cleanup lock ignored")}catch {}
  let lease=store.appendingPathComponent("leases/\(ProcessInfo.processInfo.processIdentifier).json")
  let record=try JSONSerialization.jsonObject(with:Data(contentsOf:lease)) as! [String:Any]
  guard record["birth"] as? String == "proc-start:1:0",record["runtime"] as? String == destination.path else {fatalError("live runtime not published")}
  try fm.removeItem(at:mutation)
  _ = try RuntimeStore.prepare(source:source,root:store,processBirth:{"proc-start:1:0"})
  try Data("modified".utf8).write(to:destination.appendingPathComponent("node"))
  guard try Data(contentsOf:executable)==payload else {fatalError("writing the clone changed the App file")}
  do {_ = try RuntimeStore.prepare(source:source,root:store,processBirth:{"proc-start:1:0"});fatalError("corruption accepted")} catch {}
  let cancelled=root.appendingPathComponent("cancelled")
  do {_ = try RuntimeStore.prepare(source:source,root:cancelled,checkCancellation:{throw CancellationError()});fatalError("cancellation ignored")}catch is CancellationError {}
  guard try fm.contentsOfDirectory(atPath:cancelled.path).isEmpty else {fatalError("cancelled stage retained")}
  let linked=root.appendingPathComponent("linked")
  try fm.removeItem(at:executable);try fm.createSymbolicLink(at:executable,withDestinationURL:destination.appendingPathComponent("node"))
  do {_ = try RuntimeStore.prepare(source:source,root:linked);fatalError("symlink accepted")}catch {}
  if CommandLine.arguments.count>1 {
   let realSource=URL(fileURLWithPath:CommandLine.arguments[1]),realStore=root.appendingPathComponent("real-home/desktop-runtimes")
   let materialized=try RuntimeStore.prepare(source:realSource,root:realStore)
   let record=try JSONSerialization.jsonObject(with:Data(contentsOf:realStore.appendingPathComponent("leases/\(ProcessInfo.processInfo.processIdentifier).json"))) as! [String:Any]
   guard record["runtime"] as? String == materialized.path,let birth=record["birth"] as? String,birth.hasPrefix("proc-start:") else {fatalError("bundled helper lease missing")}
   print("RuntimeStore: real signed bundled helper publishes the current process birth in an isolated copy")
  }
  print("RuntimeStore: copy, permissions, reuse, corruption rejection, cancellation cleanup and symlink rejection passed")
 }
}
