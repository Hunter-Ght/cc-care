import Foundation
private final class SubscriptionMemoryDefaults:UserDefaults,@unchecked Sendable {
    var values:[String:Any]=[:]
    init(){super.init(suiteName:"local.cac.subscription-memory."+UUID().uuidString)!}
    override func object(forKey key:String)->Any? {values[key]}
    override func dictionary(forKey key:String)->[String:Any]? {values[key] as? [String:Any]}
    override func string(forKey key:String)->String? {values[key] as? String}
    override func bool(forKey key:String)->Bool {values[key] as? Bool ?? false}
    override func set(_ value:Any?,forKey key:String){values[key]=value}
    override func set(_ value:Bool,forKey key:String){values[key]=value}
}
@main struct VerifySubscriptionsUI {
    @MainActor static func main() throws {
        let defaults=SubscriptionMemoryDefaults();var calls:[[String]]=[]
        let m=Controller(defaults:defaults,commandSink:{calls.append($0)})
        let id=String(repeating:"a",count:24),hash=String(repeating:"b",count:64),file="/fixture/subscriptions/"+id+"/nodes.yaml"
        let result="{\"id\":\"\(id)\",\"environment\":\"work\",\"name\":\"工作订阅\",\"file\":\"\(file)\",\"hash\":\"\(hash)\",\"nodes\":[{\"name\":\"fixed\",\"type\":\"vless\",\"supported\":true,\"mlkem\":true}],\"count\":1,\"supportedCount\":1,\"updatedAt\":1000}"
        m.addSubscription(name:"工作订阅",url:"https://example.invalid/private-token?token=secret",acknowledgeDirect:false,allowLocal:false)
        precondition(calls.isEmpty)
        m.addSubscription(name:"工作订阅",url:"https://example.invalid/private-token?token=secret",acknowledgeDirect:true,allowLocal:false)
        precondition(calls.last==["desktop","subscription-add","work"])
        precondition(!calls.description.contains("secret") && !defaults.values.description.contains("private-token"))
        m.consumeSubscriptionResult(["desktop","subscription-add","other"],result);precondition(m.subscriptionSources.isEmpty)
        m.consumeSubscriptionResult(["desktop","subscription-add","work"],result)
        precondition(m.subscriptionImportSerial==1 && m.connectionDraft.client=="subscription" && m.connectionDraft.hash==hash && m.node.isEmpty)
        precondition(m.queue.last==["desktop","private-engine-info"])
        m.consumeConnectionResult(["desktop","private-engine-info"],#"{"interfaces":["en0"],"bundled":true}"#)
        m.selectConnectionNode("fixed");m.country="US";precondition(m.privateNodeReady && m.connectionDraft.mlkem && !m.proxyClientConfirmed)
        let origin="{\"file\":\"\(file)\",\"hash\":\"\(hash)\",\"label\":\"工作订阅\",\"client\":\"subscription\",\"mlkem\":true}"
        m.consumeProfile(["env":"work","backend":"private","node":"fixed","country":"US","nodeProvider":"cccare-private","binary":"/bin/sh","firefox":"/bin/sh","connectionInterface":"en0","connectionOrigin":origin,"connectionRevision":"1"])
        m.configured=true;m.queue=[]
        let before=m.connectionDraft,oldNode=m.node
        let changed=result.replacingOccurrences(of:hash,with:String(repeating:"c",count:64)).replacingOccurrences(of:"\"updatedAt\":1000",with:"\"updatedAt\":2000,\"changed\":true")
        m.consumeSubscriptionResult(["desktop","subscription-update","work"],changed)
        precondition(m.connectionDraft==before && m.node==oldNode && !m.privateConnectionNeedsSave)
        precondition(m.queue.last==["desktop","private-engine-review","work"])
        m.updateSubscription(id);precondition(calls.last==["desktop","subscription-update","work"])
        m.consumeSubscriptionResult(["desktop","subscription-add","work"],changed)
        precondition(m.connectionDraft==before && m.node==oldNode,"Adding a source must not retarget a saved environment")
        m.selectSubscription(id)
        precondition(m.node==oldNode && m.connectionDraft.hash != before.hash && m.connectionDraft.mlkem)
        precondition(m.privateConnectionNeedsSave)
        m.privateConnectionPlanInputs="stale";m.resetConnectionSelection()
        precondition(m.subscriptionSources.isEmpty && !m.subscriptionsLoaded && m.subscriptionNotice.isEmpty)
        precondition(!calls.contains{$0.contains("stop") || $0.contains("private-engine-apply") || $0.contains("clash-setup-apply")})

        // Manual static proxy (IP:port:user:pass) UI parser, secret stdin, draft selection & removal
        let preview1=StaticProxyParser.preview("191.116.125.248:12324:ispuser:secret_pw_42",protocolKind:"socks5")
        precondition(preview1 == .valid(protocolKind:"socks5",server:"191.116.125.248",port:12324,hasAuth:true,detectedScheme:nil))
        precondition(!String(describing:preview1).contains("secret_pw_42") && !String(describing:preview1).contains("ispuser"))
        let preview2=StaticProxyParser.preview("user@mail.com:p@ss:1@203.0.113.5:12323",protocolKind:"http")
        precondition(preview2 == .valid(protocolKind:"http",server:"203.0.113.5",port:12323,hasAuth:true,detectedScheme:nil))
        let preview3=StaticProxyParser.preview("socks5://u:p@198.51.100.8:12324",protocolKind:"http")
        precondition(preview3 == .valid(protocolKind:"socks5",server:"198.51.100.8",port:12324,hasAuth:true,detectedScheme:"socks5"))
        if case .warning = StaticProxyParser.preview("https://u:p@191.116.125.248:12323",protocolKind:"http") {} else {preconditionFailure("https:// must warn")}
        if case .warning = StaticProxyParser.preview("vless://uuid@1.2.3.4:443",protocolKind:"socks5") {} else {preconditionFailure("vless:// must warn")}

        m.addManualStaticProxy(raw:"191.116.125.248:12324:ispuser:secret_pw_42",protocolKind:"socks5",name:"IPRoyal-US-ISP")
        precondition(calls.last==["desktop","private-manual-node-add","work"])
        precondition(!calls.description.contains("secret_pw_42") && !defaults.values.description.contains("secret_pw_42"))
        let mid=String(repeating:"d",count:24),mhash=String(repeating:"e",count:64),mfile="/fixture/manual-nodes/"+mid+"/nodes.yaml"
        let manualResult="{\"id\":\"\(mid)\",\"environment\":\"work\",\"name\":\"IPRoyal-US-ISP\",\"type\":\"socks5\",\"server\":\"191.116.125.248\",\"port\":12324,\"hasAuth\":true,\"createdAt\":1000,\"file\":\"\(mfile)\",\"hash\":\"\(mhash)\",\"nodes\":[{\"name\":\"IPRoyal-US-ISP\",\"type\":\"socks5\",\"supported\":true}]}"
        m.consumeManualNodeResult(["desktop","private-manual-node-add","other"],manualResult);precondition(m.manualNodes.isEmpty)
        m.consumeManualNodeResult(["desktop","private-manual-node-add","work"],manualResult)
        precondition(m.manualNodes.count==1 && m.manualNodeImportSerial==1 && m.lastAddedManualNodeID==mid)
        precondition(m.connectionDraft.file==mfile && m.connectionDraft.client=="file" && m.node=="IPRoyal-US-ISP")
        precondition(m.queue.last==["desktop","private-engine-info"])
        m.consumeManualNodeResult(["desktop","private-manual-node-remove","{\"env\":\"work\",\"id\":\"\(mid)\"}"],"{\"id\":\"\(mid)\",\"environment\":\"work\",\"removed\":true,\"file\":\"\(mfile)\"}")
        precondition(m.manualNodes.isEmpty && m.connectionDraft.file.isEmpty && m.node.isEmpty)
        precondition(!calls.contains{$0.contains("private-engine-apply") || $0.contains("stop")})
        print("Subscription & Manual Static Proxy UI: secret stdin, isolated sources, explicit selection, fixed running connection and reviewed updates passed")
    }
}
