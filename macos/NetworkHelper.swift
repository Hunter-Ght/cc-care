import Foundation
import Darwin

struct Snapshot: Codable, Equatable { let ipv6:String; let dns:[String] }
struct Plan: Codable { let service:String; let before:Snapshot; let after:Snapshot }
struct Failure: Error { let message:String }
func fail(_ message:String) throws -> Never {throw Failure(message:message)}
func run(_ args:[String]) throws -> String {
    let p=Process();p.executableURL=URL(fileURLWithPath:"/usr/sbin/networksetup");p.arguments=args
    let out=Pipe();p.standardOutput=out;p.standardError=out
    try p.run();let data=out.fileHandleForReading.readDataToEndOfFile();p.waitUntilExit()
    guard p.terminationStatus==0 else {try fail("networksetup 操作失败；检查网络服务或管理员授权。")}
    return String(data:data,encoding:.utf8) ?? ""
}
func validIP(_ text:String)->Bool {
    var v4=in_addr(),v6=in6_addr()
    return text.withCString {inet_pton(AF_INET,$0,&v4)==1 || inet_pton(AF_INET6,$0,&v6)==1}
}
func validate(_ p:Plan) throws {
    guard !p.service.isEmpty,p.service.count<=256,!p.service.contains("\n"),!p.service.contains("\0"),!p.service.hasPrefix("-") else {try fail("网络服务名称无效。")}
    for s in [p.before,p.after] {
        guard ["off","automatic","link-local only"].contains(s.ipv6),s.dns.count<=8,s.dns.allSatisfy(validIP) else {try fail("只支持自动、关闭或仅本地链路 IPv6，以及最多 8 个 DNS IP。手动 IPv6 请在系统设置管理。")}
    }
}
func inspect(_ service:String) throws -> Snapshot {
    let services=try run(["-listallnetworkservices"]).components(separatedBy:"\n").dropFirst().filter{!$0.hasPrefix("*")}
    guard services.contains(service) else {try fail("找不到所选的已启用网络服务。")}
    let info=try run(["-getinfo",service]);let lines=info.components(separatedBy:"\n")
    let ipv6=lines.first{$0.hasPrefix("IPv6:")}?.dropFirst(5).trimmingCharacters(in:.whitespaces).lowercased() ?? "unknown"
    let dns=try run(["-getdnsservers",service]).components(separatedBy:"\n").filter(validIP)
    return Snapshot(ipv6:ipv6,dns:dns)
}
func emit<T:Encodable>(_ value:T) throws {FileHandle.standardOutput.write(try JSONEncoder().encode(value))}
do {
    let args=Array(CommandLine.arguments.dropFirst())
    guard args.count==2,let data=Data(base64Encoded:args[1]) else {try fail("无效的结构化网络请求。")}
    let plan=try JSONDecoder().decode(Plan.self,from:data);try validate(plan)
    if args[0]=="validate" {try emit(plan)}
    else if args[0]=="apply" {
        guard geteuid()==0 else {try fail("需要系统管理员授权。")}
        guard try inspect(plan.service)==plan.before else {try fail("网络设置已被更改，请重新预览；没有覆盖现有设置。")}
        if plan.before.ipv6 != plan.after.ipv6 {
            let flag=plan.after.ipv6=="off" ? "-setv6off" : plan.after.ipv6=="automatic" ? "-setv6automatic" : "-setv6linklocal"
            _ = try run([flag,plan.service])
        }
        if plan.before.dns != plan.after.dns {_ = try run(["-setdnsservers",plan.service]+(plan.after.dns.isEmpty ? ["Empty"]:plan.after.dns))}
        let actual=try inspect(plan.service)
        guard actual==plan.after else {try fail("系统读回值不一致；请检查并按记录恢复。")}
        try emit(actual)
    } else {try fail("不支持该操作。")}
} catch {
    let message=(error as? Failure)?.message ?? "网络请求或系统返回无效。"
    FileHandle.standardError.write(Data(message.utf8));exit(1)
}
