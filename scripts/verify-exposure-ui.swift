import Foundation

// Environment exposure checks in the UI: exit-network lookup (explicit, honest
// wording) and font visibility from the dedicated browser.
private final class ExposureDefaults:UserDefaults,@unchecked Sendable {
    private var values:[String:Any]=[:]
    init() {super.init(suiteName:"local.cac.exposure-ui-memory."+UUID().uuidString)!}
    override func object(forKey key:String)->Any? {values[key]}
    override func dictionary(forKey key:String)->[String:Any]? {values[key] as? [String:Any]}
    override func string(forKey key:String)->String? {values[key] as? String}
    override func bool(forKey key:String)->Bool {values[key] as? Bool ?? false}
    override func array(forKey key:String)->[Any]? {values[key] as? [Any]}
    override func data(forKey key:String)->Data? {values[key] as? Data}
    override func set(_ value:Any?,forKey key:String) {values[key]=value}
    override func set(_ value:Bool,forKey key:String) {values[key]=value}
    override func removeObject(forKey key:String) {values[key]=nil}
}

@main struct VerifyExposureUI {
    @MainActor static func main() throws {
        var calls:[[String]]=[]
        let m=Controller(defaults:ExposureDefaults(),commandSink:{calls.append($0)})
        m.configured=true

        // Before any lookup: no claim, an explanation of who sees the exit address.
        precondition(m.exitProfile==nil && ExitProfile.empty.summary.contains("ipinfo.io") && !ExitProfile.empty.looksFine)
        m.request(["desktop","exit-profile-check","{\"env\":\"work\",\"acknowledge\":true}"])
        precondition(m.pending?.prefix(2)==["desktop","exit-profile-check"] && m.confirmationText(m.pending!).contains("看到出口 IP") && m.confirmationText(m.pending!).contains("不代表具体 IP 是住宅"),"lookup needs a confirmation that names the third parties")
        m.pending=nil

        // Result handling: ISP is a category, residential is never claimed.
        let isp=#"{"asn":"AS7922","org":"Comcast Cable Communications, LLC","networkType":"Cable/DSL/ISP","kind":"isp","label":"运营商网络（ISP）；具体 IP 的住宅属性没有核实","measuredAt":"2026-11-09T15:02:21.727Z","ipMatchesGuard":true}"#
        m.consumeProtectionCommand(["desktop","exit-profile-check","x"],isp)
        precondition(m.exitProfile?.recorded==true && m.exitProfile?.looksFine==true)
        precondition(m.exitProfile!.summary.contains("AS7922") && m.exitProfile!.summary.contains("没有核实") && !m.exitProfile!.summary.contains("住宅 IP"))

        let mismatch=#"{"state":"recorded","asn":"AS7922","org":"X","kind":"isp","label":"运营商网络（ISP）；具体 IP 的住宅属性没有核实","measuredAt":"2026-11-09T15:02:21Z","ipMatchesGuard":false}"#
        m.consumeProtectionCommand(["desktop","exit-profile","x"],mismatch)
        precondition(m.exitProfile?.looksFine==false && m.exitProfile!.summary.contains("不一致"),"an address mismatch is shown, never hidden")
        let hosting=#"{"state":"recorded","asn":"AS16509","org":"Amazon","kind":"hosting","label":"托管 / 内容 / 骨干网络，更像机房出口","measuredAt":"2026-11-09T15:02:21Z","ipMatchesGuard":true}"#
        m.consumeProtectionCommand(["desktop","exit-profile","x"],hosting)
        precondition(m.exitProfile?.looksFine==false && m.exitProfile!.summary.contains("机房"))
        m.consumeProtectionCommand(["desktop","exit-profile","x"],#"{"state":"none"}"#)
        precondition(m.exitProfile?.recorded==false && m.exitProfile!.summary.contains("尚未查询"))

        // The stored lookup never survives an environment change.
        m.consumeProtectionCommand(["desktop","exit-profile-check","x"],isp);m.invalidateStatus()
        precondition(m.exitProfile==nil)

        // "全部检查" starts with the fixed exit probe and only while the background runs.
        calls=[];m.backgroundRunning=nil;m.runAllChecks();precondition(calls.isEmpty,"no checks without a running background")
        m.backgroundRunning=true;m.runAllChecks()
        precondition(calls==[["guard","check","--env",m.env]] && m.queue.isEmpty,"the probe runs first; nothing is queued when it does not start")
        // A confirmation cannot open while a command runs; it could only end in an ignored run.
        m.busy=true;m.request(["desktop","tls-diagnose",m.env]);precondition(m.pending==nil)
        m.busy=false;m.request(["desktop","tls-diagnose",m.env]);precondition(m.pending==["desktop","tls-diagnose",m.env]);m.pending=nil
        print("exposure UI checks passed")
    }
}
