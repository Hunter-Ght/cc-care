import Foundation
private final class EngineMemoryDefaults:UserDefaults,@unchecked Sendable {
    private var values:[String:Any]=[:]
    init() {super.init(suiteName:"local.cac.engine-ui-memory."+UUID().uuidString)!}
    override func object(forKey key:String)->Any? {values[key]}
    override func dictionary(forKey key:String)->[String:Any]? {values[key] as? [String:Any]}
    override func string(forKey key:String)->String? {values[key] as? String}
    override func bool(forKey key:String)->Bool {values[key] as? Bool ?? false}
    override func set(_ value:Any?,forKey key:String) {values[key]=value}
    override func set(_ value:Bool,forKey key:String) {values[key]=value}
}
@main struct VerifyPrivateEngineUI {
    @MainActor static func main() throws {
        var calls:[[String]]=[]
        let m=Controller(defaults:EngineMemoryDefaults(),commandSink:{calls.append($0)})
        m.consumeDiscovery(["proxyClients":[],"code":"/bin/sh","firefox":"/bin/sh"])
        m.code="/bin/sh";m.binary="/bin/sh";m.firefox="/bin/sh";m.extensionPath="/private/tmp";m.proxyClientConfirmed=false
        precondition(m.usesPrivateConnection && m.softwareRequirementsMet && m.journeyStage=="node")
        precondition(!m.requiredSoftware.contains{$0.id=="clash"})
        m.loadConnectionFile("/fixture/nodes.yaml")
        precondition(calls.last==["desktop","private-engine-info"] && m.queue.last==["desktop","private-engine-source","/fixture/nodes.yaml"])
        let hash=String(repeating:"a",count:64)
        m.consumeConnectionResult(["desktop","private-engine-info"],#"{"interfaces":["en0"],"bundled":true}"#)
        m.consumeConnectionResult(["desktop","private-engine-source","/fixture/nodes.yaml"],"{\"name\":\"nodes.yaml\",\"file\":\"/fixture/nodes.yaml\",\"hash\":\"\(hash)\",\"nodes\":[{\"name\":\"fixed\",\"type\":\"vless\",\"supported\":true}]}")
        m.selectConnectionNode("fixed");m.country="US"
        precondition(m.nodeReady && !m.proxyClientConfirmed && m.connectionDraft.interfaceName=="en0")
        m.previewPrivateConnection();precondition(calls.last?.prefix(2)==["desktop","private-engine-plan"])
        let planned=try JSONSerialization.jsonObject(with:Data(calls.last!.last!.utf8)) as! [String:Any]
        precondition(planned["sourceClient"] as? String=="file" && planned["node"] as? String=="fixed" && planned["controller"]==nil)
        let origin="{\"file\":\"/fixture/nodes.yaml\",\"label\":\"nodes.yaml\",\"hash\":\"\(hash)\",\"client\":\"file\",\"mlkem\":false}"
        let profile=["backend":"private","env":"work","node":"fixed","nodeProvider":"cccare-private","country":"US","binary":"/bin/sh","firefox":"/bin/sh","extension":"/private/tmp","connectionOrigin":origin,"connectionInterface":"en0","connectionRevision":"1","proxyClient":"verge","upstream":"http://127.0.0.1:17899","port":"17900"]
        m.consumeProfile(profile);m.configured=true;m.proxyClientConfirmed=false;m.changeFlowPhase=""
        precondition(!m.hasConfigurationDraft && !m.privateConnectionNeedsSave)
        m.setup();precondition(calls.last==["desktop","environments"])
        precondition(m.consumePreparationCheck(["desktop","environments"],#"[{"environment":"work","configured":true,"serviceLoaded":false,"busy":false,"sessions":[]}]"#,succeeded:true))
        precondition(calls.last?.prefix(2)==["desktop","workflow-start"])
        let workflow=try JSONSerialization.jsonObject(with:Data(calls.last!.last!.utf8)) as! [String:String]
        precondition(workflow["backend"]=="private")
        m.chooseProxyClient("party")
        precondition(m.node=="fixed" && m.country=="US" && !m.proxyClientChangePending && !m.hasConfigurationDraft)
        m.reviewPrivateEngineSource();precondition(calls.last==["desktop","private-engine-review","work"])
        let review=#"{"environment":"work","engine":"mihomo","node":"fixed","interfaceName":"en0","interfaces":["en1"],"source":{"state":"changed","available":true,"changed":true,"expired":true,"expiresAt":1,"label":"nodes.yaml","client":"file"},"interfaceAvailable":false,"canRefresh":true,"reasonCode":"CC_ENGINE_INTERFACE_UNAVAILABLE","reason":"请选择可用物理接口"}"#
        m.consumeConnectionResult(["desktop","private-engine-review","other"],review);precondition(m.privateEngineReview==nil)
        m.consumeConnectionResult(["desktop","private-engine-review","work"],review)
        precondition(m.privateEngineReview?.source.expired==true && m.privateRefreshInterface=="en0")
        m.privateRefreshInterface="en1";m.previewPrivateEngineRefresh()
        precondition(calls.last?.prefix(2)==["desktop","private-engine-refresh-plan"])
        let refresh=try JSONSerialization.jsonObject(with:Data(calls.last!.last!.utf8)) as! [String:Any]
        precondition(refresh["env"] as? String=="work" && refresh["interfaceName"] as? String=="en1" && refresh["acknowledgeEndpointDNS"] as? Bool==true)
        m.acknowledgeEndpointDNS=false;m.previewPrivateEngineRefresh()
        let refreshDenied=try JSONSerialization.jsonObject(with:Data(calls.last!.last!.utf8)) as! [String:Any]
        precondition(refreshDenied["acknowledgeEndpointDNS"] as? Bool==false)
        m.acknowledgeEndpointDNS=true;m.previewPrivateEngineRefresh()
        let future=Date().timeIntervalSince1970*1000+60000
        let preview="{\"id\":\"review123\",\"environment\":\"work\",\"node\":\"fixed\",\"interfaceName\":\"en1\",\"expiresAt\":\(future),\"changes\":[\"保留原节点\"]}"
        m.consumeConnectionResult(["desktop","private-engine-refresh-plan"],preview)
        precondition(m.privateRefreshPlanIsCurrent && m.privateApplyPlanIsCurrent("review123") && !m.privateApplyPlanIsCurrent("wrong"))
        m.applyPrivateEngineRefresh();precondition(m.pending==["desktop","private-engine-apply","work","review123"])
        precondition(!calls.contains{$0.contains("private-engine-apply") || $0.contains("stop") || $0.contains("clash-setup-apply")})
        m.pending=nil;m.privateRefreshInterface="en2";precondition(!m.privateRefreshPlanIsCurrent)
        m.applyPrivateEngineRefresh();precondition(m.pending==nil)
        m.resetConnectionSelection();precondition(m.privateEngineReview==nil && m.privateRefreshPlan==nil)
        m.backgroundLoaded=true;m.privateEngineProcessState="running";precondition(m.privateEngineStateLabel.contains("正在运行"))
        m.privateEngineProcessState="";m.backgroundLoaded=false;precondition(m.privateEngineStateLabel.contains("已暂停"))
        m.consumePrivateNetworkObservation(["kind":"interface-unavailable","reason":"物理接口不再可用"])
        precondition(m.privateNetworkKind=="interface-unavailable" && m.privateNetworkReason=="物理接口不再可用")
        m.consumePrivateNetworkObservation(nil);precondition(m.privateNetworkReason.isEmpty)
        let shared=Controller(defaults:EngineMemoryDefaults(),commandSink:{_ in})
        shared.code="/bin/sh";shared.binary="/bin/sh";shared.firefox="/bin/sh";shared.extensionPath="/private/tmp";shared.proxyClientConfirmed=false
        shared.selectConnectionMethod(shared:true)
        precondition(!shared.usesPrivateConnection && !shared.softwareRequirementsMet && shared.proxySelectionRequired)
        m.resetConnectionSelection();m.dedicatedEngine=false;m.node="VPS";m.country="US"
        m.connectionDraft=ConnectionDraft();m.connectionDraft.file="/fixture/final.yaml";m.connectionDraft.hash=hash;m.connectionDraft.interfaceName="en0"
        m.connectionNodes=[PrivateNodeChoice(name:"VPS",type:"vless",supported:true,reason:nil,reality:nil,mlkem:nil,transport:"tcp",requiresEndpointResolution:false)]
        m.connectionDraft.transit=TransitSelection(name:"Airport",source:"/fixture/airport.yaml",hash:hash,label:"airport",client:"file",mlkem:false)
        let inputs=m.privateConnectionInputs;m.previewPrivateConnection()
        let chained=try JSONSerialization.jsonObject(with:Data(calls.last!.last!.utf8)) as! [String:Any]
        precondition((chained["transit"] as? [String:Any])?["name"] as? String == "Airport")
        precondition((0..<200).allSatisfy{_ in m.privateConnectionInputs==inputs},"Unchanged transit must produce a stable preview key")
        let futurePreview=Date().timeIntervalSince1970*1000+60000
        m.consumeConnectionResult(["desktop","private-engine-plan"],"{\"id\":\"two-hop-review\",\"environment\":\"\(m.env)\",\"node\":\"VPS\",\"interfaceName\":\"en0\",\"expiresAt\":\(futurePreview),\"changes\":[]}")
        precondition(m.privateConnectionPlan?.id=="two-hop-review" && m.privatePlanIsCurrent)
        precondition((0..<200).allSatisfy{_ in m.privatePlanIsCurrent})
        m.configured=true;m.dedicatedEngine=true;m.configurationBaseline=["node":"VPS","country":"US"]
        precondition(m.needsPrivateConnectionConfirmation,"Private edits must render the private save action, not shared profile preview")
        m.applyPrivateConnection(prepare:true)
        precondition(m.pending==["desktop","private-engine-apply",m.env,"two-hop-review"] && m.privatePreparePlanID=="two-hop-review")
        m.pending=nil
        m.connectionDraft.transit?.name="Changed airport";precondition(!m.privatePlanIsCurrent)
        m.transitEditingEnabled=true;m.connectionDraft.transit=nil
        precondition(m.privateConnectionBlockers.contains{$0.contains("为中转选择")})
        m.transitEditingEnabled=false;m.connectionDraft.interfaceName=""
        precondition(m.privateConnectionBlockers.contains{$0.contains("出口网卡")})
        m.connectionDraft.interfaceName="en0"
                m.connectionDraft.transit=nil;precondition(m.privateConnectionInputs != inputs)
        let old=Data(#"{"file":"","label":"","hash":"","client":"file","interfaceName":"","mlkem":false,"refresh":false}"#.utf8)
        let oldDraft=try JSONDecoder().decode(ConnectionDraft.self,from:old);precondition(oldDraft.transit == nil)
        print("Built-in proxy file-only setup, optional Clash import, reviewed fixed-node update and interface UI passed")
    }
}
