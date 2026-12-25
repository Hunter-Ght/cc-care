import Foundation
private final class ImportMemoryDefaults:UserDefaults,@unchecked Sendable {
    var values:[String:Any]=[:]
    init(){super.init(suiteName:"local.cac.import-memory."+UUID().uuidString)!}
    override func object(forKey key:String)->Any? {values[key]}
    override func dictionary(forKey key:String)->[String:Any]? {values[key] as? [String:Any]}
    override func string(forKey key:String)->String? {values[key] as? String}
    override func bool(forKey key:String)->Bool {values[key] as? Bool ?? false}
    override func set(_ value:Any?,forKey key:String){values[key]=value}
    override func set(_ value:Bool,forKey key:String){values[key]=value}
}
@main struct VerifyNodeImportUI {
    @MainActor static func main() throws {
        let defaults=ImportMemoryDefaults();var calls:[[String]]=[]
        let m=Controller(defaults:defaults,commandSink:{calls.append($0)})
        precondition(m.nodeImportKind == .subscription && m.usesPrivateConnection && m.acknowledgeEndpointDNS)
        m.proxyClient="verge";m.proxyClientConfirmed=false;m.chooseNodeImportKind(.party)
        precondition(m.proxyClient=="verge" && !m.proxyClientConfirmed && m.usesPrivateConnection)
        m.readConnectionSources();precondition(calls.last==["desktop","private-engine-info"] && m.queue.last==["desktop","private-engine-sources","party"])
        m.consumeConnectionResult(["desktop","private-engine-info"],#"{"interfaces":["en0"],"bundled":true}"#)
        let hash=String(repeating:"a",count:64),changed=String(repeating:"b",count:64)
        let data="[{\"name\":\"ISP\",\"file\":\"/fixture/isp.yaml\",\"hash\":\"\(hash)\",\"nodes\":[{\"name\":\"Hy2\",\"type\":\"hysteria2\",\"supported\":true}]}]"
        m.consumeConnectionResult(["desktop","private-engine-sources","party"],data);precondition(m.node.isEmpty && m.connectionDraft.file.isEmpty && m.connectionSources.count==1)
        m.selectConnectionSource("/fixture/isp.yaml");m.selectConnectionNode("Hy2");m.country="US";m.binary="/bin/sh";precondition(m.privateNodeReady && m.connectionDraft.client=="party")
        let selected=m.connectionDraft,inputs=m.privateConnectionInputs
        m.chooseNodeImportKind(.subscription);precondition(m.connectionDraft==selected && m.node=="Hy2" && m.privateConnectionInputs==inputs)
        m.chooseNodeImportKind(.verge);precondition(m.privateConnectionInputs==inputs)
        m.consumeConnectionResult(["desktop","private-engine-sources","party"],data);precondition(m.connectionSources.isEmpty,"Stale source results must not cross an import choice")
        m.chooseNodeImportKind(.party);m.readConnectionSources();m.consumeConnectionResult(["desktop","private-engine-sources","party"],data.replacingOccurrences(of:hash,with:changed))
        precondition(m.connectionDraft==selected && m.node=="Hy2" && m.selectedImportSourceChanged && !m.privateNodeReady)
        m.chooseNodeImportKind(.verge);precondition(m.selectedImportSourceChanged && !m.privateNodeReady);m.chooseNodeImportKind(.party);m.readConnectionSources();m.consumeConnectionResult(["desktop","private-engine-sources","party"],data.replacingOccurrences(of:hash,with:changed));m.selectConnectionSource("/fixture/isp.yaml");precondition(m.connectionDraft.hash==changed && m.node=="Hy2" && m.privateNodeReady)
        m.previewPrivateConnection();let value=try JSONSerialization.jsonObject(with:Data(calls.last!.last!.utf8)) as! [String:Any]
        precondition(value["sourceClient"] as? String=="party" && value["proxyClient"]==nil && value["controller"]==nil)
        let protocolRow=try JSONDecoder().decode(PrivateNodeChoice.self,from:Data(#"{"name":"VMess WS","type":"vmess","transport":"ws","supported":true,"requiresEndpointResolution":true}"#.utf8))
        precondition(protocolRow.protocolLabel=="VMess · WebSocket" && protocolRow.requiresEndpointResolution==true)
        let realityRow=try JSONDecoder().decode(PrivateNodeChoice.self,from:Data(#"{"name":"VPS","type":"vless","transport":"tcp","reality":true,"supported":true}"#.utf8))
        precondition(realityRow.protocolLabel=="VLESS · Reality · TCP")
        m.acknowledgeEndpointDNS=true;m.previewPrivateConnection()
        let dnsInput=try JSONSerialization.jsonObject(with:Data(calls.last!.last!.utf8)) as! [String:Any]
        precondition(dnsInput["acknowledgeEndpointDNS"] as? Bool==true)
        let future=Date().timeIntervalSince1970*1000+60000
        m.consumeConnectionResult(["desktop","private-engine-plan"],"{\"id\":\"pin-preview\",\"environment\":\"\(m.env)\",\"node\":\"Hy2\",\"interfaceName\":\"en0\",\"expiresAt\":\(future),\"changes\":[],\"endpoint\":{\"domain\":\"node.example.com\",\"address\":\"8.8.8.8\",\"resolver\":\"https://1.1.1.1/dns-query\"}}")
        precondition(m.privatePlanIsCurrent && m.privateConnectionPlan?.endpoint?.address=="8.8.8.8")
        m.acknowledgeEndpointDNS=false;precondition(!m.privatePlanIsCurrent,"Withdrawing consent invalidates the preview")
        m.connectionNodes.append(protocolRow);m.selectConnectionNode("VMess WS");precondition(!m.acknowledgeEndpointDNS && !m.endpointDNSReady,"Explicitly withdrawing DNS consent stays off until re-enabled")
        m.acknowledgeEndpointDNS=true;m.selectConnectionNode("Hy2");m.selectConnectionNode("VMess WS");precondition(m.acknowledgeEndpointDNS && m.endpointDNSReady,"Default-on DNS consent persists across node switches")
        m.acknowledgeEndpointDNS=false;m.save();let reopened=Controller(defaults:defaults,commandSink:{_ in});precondition(reopened.nodeImportKind == .party && reopened.acknowledgeEndpointDNS)
        m.chooseNodeImportKind(.subscription);m.restoreConnectionSelection([:]);precondition(m.nodeImportKind == .subscription)
        precondition(!calls.contains{$0.contains("private-engine-apply") || $0.contains("clash-setup-apply") || $0.contains("stop")})
        // Independent source readers: Party transit + Verge final + Party ISP.
        m.resetConnectionSelection();precondition(m.acknowledgeEndpointDNS,"Resetting connection selection restores default-on DNS consent")
        m.node="Saved VPS";m.country="US";m.connectionDraft.file="/fixture/vps.yaml";m.connectionDraft.hash=hash
        m.setTransitEnabled(true);precondition(!m.privateNodeReady)
        m.chooseTransitKind(.party);m.readTransitSources()
        let transitRows="{\"environment\":\"\(m.env)\",\"client\":\"party\",\"sources\":[{\"name\":\"Airport\",\"file\":\"/fixture/airport.yaml\",\"hash\":\"\(hash)\",\"nodes\":[{\"name\":\"AnyTLS relay\",\"type\":\"anytls\",\"supported\":false,\"canEnableTLS\":true,\"transport\":\"tcp\",\"reason\":\"source skips TLS\"}]}]}"
        m.consumeTransitResult(["desktop","private-transit-sources","fixture"],transitRows)
        m.selectTransitSource("/fixture/airport.yaml");m.selectTransitNode("AnyTLS relay")
        precondition(m.connectionDraft.file=="/fixture/vps.yaml" && m.node=="Saved VPS")
        precondition(m.connectionDraft.transit?.name=="AnyTLS relay" && m.connectionDraft.transit?.verifyTLS != true)
        m.setTransitTLS(true);precondition(m.connectionDraft.transit?.verifyTLS==true)
        let relay=m.connectionDraft.transit
        m.chooseNodeImportKind(.verge);m.readConnectionSources()
        precondition(m.transitSources.count==1 && m.transitNode=="AnyTLS relay" && m.connectionDraft.transit==relay)
        m.chooseNodeImportKind(.party);m.readConnectionSources();m.consumeConnectionResult(["desktop","private-engine-sources","party"],data)
        m.selectConnectionSource("/fixture/isp.yaml");m.selectConnectionNode("Hy2")
        precondition(m.connectionDraft.transit==relay && m.transitFile=="/fixture/airport.yaml")
        m.chooseTransitKind(.verge);m.readTransitSources();m.consumeTransitResult(["desktop","private-transit-sources","fixture"],transitRows)
        precondition(m.transitSources.isEmpty,"A stale Party result must not populate the Verge transit reader")
        m.chooseTransitKind(.party);precondition(m.transitSources.count==1,"Party transit inventory is retained independently")
        m.setTransitEnabled(false);precondition(m.connectionDraft.transit==nil && m.node=="Hy2" && m.transitNode.isEmpty)
        m.setTransitEnabled(true);precondition(!m.privateNodeReady && m.connectionDraft.transit==nil);m.setTransitEnabled(false)
        let safeRow=try JSONDecoder().decode(PrivateNodeChoice.self,from:Data(#"{"name":"AnyTLS","type":"anytls","supported":false,"canEnableTLS":true}"#.utf8));precondition(safeRow.selectable)
        print("Unified import UI: independent sources, unchanged runtime, stale-read guards, explicit list loading and draft persistence passed")
    }
}
