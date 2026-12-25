import SwiftUI
import AppKit

// Offline screenshots of the connection redesign. Uses a fixture Controller
// with a no-op command sink: nothing is started, read from this Mac or sent.
@MainActor private func fixture(_ name:String)->Controller {
    let suite="local.cac.connection-preview."+name
    let defaults=UserDefaults(suiteName:suite)!
    defaults.removePersistentDomain(forName:suite)
    let m=Controller(defaults:defaults,commandSink:{_ in})
    m.discoveryComplete=true;m.configured=true;m.hasChecked=true
    m.env="isp_2_env_num2";m.environments=["isp_2_env_num2","work","isp-2_test2","test3"]
    m.environmentCatalog=[
        ["environment":"work","label":"日常工作","configured":true],
        ["environment":"isp_2_env_num2","label":"isp_2_env_num2","configured":true,"running":true,"serviceLoaded":true],
        ["environment":"isp-2_test2","label":"isp-2_test2","configured":true],
        ["environment":"test3","label":"test3","state":"draft","configured":false],
    ].compactMap(IndependentEnvironment.init)
    m.environmentCatalogObservedAt=Date()
    m.consumeProfile(["env":"isp_2_env_num2","node":"isp_trans_2-clint_2","country":"US","proxyClient":"party","socket":"/tmp/cccare-preview.sock","controllerURL":"","secret":"","upstream":"http://127.0.0.1:17899","port":"17900","binary":"/bin/sh","extension":"/private/tmp","firefox":"/bin/sh","script":"/tmp/cccare-preview.js","policy":"","code":"/bin/sh"])
    m.savedNode="isp_trans_2-clint_2";m.savedCountry="US";m.savedNodeProvider="isp_2"
    m.dedicatedEngine=true;m.privateEngineProcessState="running"
    m.backgroundLoaded=true;m.backgroundRunning=true;m.backgroundPID=12345;m.observedGuardPID=12345;m.backgroundObservedAt=Date()
    m.guardState="ready";m.guardExpires=Date().timeIntervalSince1970*1000+3_600_000;m.guardCheckedAt=Date().addingTimeInterval(-120)
    m.privacyReady=true;m.vscodeReady=true;m.browserReady=true
    m.privacyState="已准备，打开时重新核对程序";m.vscodeState="专用插件已准备 · 2.1.304";m.browserState="专用 Firefox 已配置"
    m.journeyEstablished=true;m.changeFlowPhase="complete"
    let now=Date().timeIntervalSince1970*1000
    let region=#"{"enabled":true,"mode":"exit-ip","languagePolicy":"en-US","state":"ready","timezone":"America/Los_Angeles","language":"en-US","locale":"en-US","country":"US","ipMasked":"104.28.•.•","checkedAt":\#(now-120000),"expiresAt":\#(now+3_600_000),"geolocation":"browser-policy-denied","browserPolicy":"denied"}"#
    m.regionReport=try? JSONDecoder().decode(RegionReport.self,from:Data(region.utf8))
    m.consumeProtection(try? JSONSerialization.jsonObject(with:Data(#"{"environment":"isp_2_env_num2","paths":[{"id":"vscode","title":"VSCode","state":"prepared","detail":"专用插件已准备；打开前再次核对出口。"},{"id":"cli","title":"终端","state":"prepared","detail":"claude 命令行由 CC Care 启动器接管。"},{"id":"web","title":"网页版","state":"prepared","detail":"专用 Firefox 使用独立资料。"}],"monitor":{"state":"verified"},"dns":{"state":"unknown","detail":"尚无当前连接的专用 DNS 网络实测；不等于已发现泄漏。"},"exitHistory":{"state":"recorded","changes":2,"distinctExits":2,"events":[{"at":\#(now-3_600_000),"maskedIP":"172.67.•.•","country":"US"},{"at":\#(now-86_400_000),"maskedIP":"104.28.•.•","country":"US"}]},"boundaries":[]}"#.utf8)))
    m.progress="检查当前设置已完成。"
    return m
}

@MainActor private func nodeJSON(_ rows:[(String,String,Bool,String?)])->[[String:Any]] {
    rows.map{r in
        var d:[String:Any]=["name":r.0,"type":r.1,"supported":r.2]
        if let reason=r.3 {d["reason"]=reason}
        if r.1=="hysteria2" {d["transport"]="quic"}
        if r.1=="vless" {d["reality"]=true;d["transport"]="tcp"}
        if r.1=="anytls" && !r.2 {d["canEnableTLS"]=true}
        if r.0.hasSuffix("clint_3") {d["requiresEndpointResolution"]=true}
        return d
    }
}
@MainActor private func routeFixture(_ name:String)->Controller {
    let m=fixture(name);m.page="连接与保护";m.connectionTab="更换节点"
    let exit=nodeJSON([("isp_trans_2-clint_2","vless",true,nil),("isp_trans_2-clint_3","vless",true,nil),("US-LA-backup","trojan",true,nil),("HK-old-vmess","vmess",false,"内置代理暂不支持旧版 VMess（alterId）")])
    let airport=nodeJSON([("香港 IPLC 01","anytls",false,"来源关闭了证书验证"),("香港 IPLC 02","trojan",true,nil),("日本 03","hysteria2",true,nil),("新加坡 04","ss",true,nil),("美国 05 洛杉矶","trojan",true,nil),("台湾 06","vmess",false,"gRPC 传输暂不支持")])
    let subs:[[String:Any]]=[["id":"s1","environment":"isp_2_env_num2","name":"isp_2","file":"/tmp/s1","hash":"h1","nodes":exit,"count":4,"supportedCount":3,"updatedAt":1792900000000.0],["id":"s2","environment":"isp_2_env_num2","name":"YepFast 机场","file":"/tmp/s2","hash":"h2","nodes":airport,"count":38,"supportedCount":31,"updatedAt":1792800000000.0]]
    m.subscriptionSources=try! JSONDecoder().decode([ClaudeSubscription].self,from:JSONSerialization.data(withJSONObject:subs));m.subscriptionsLoaded=true
    m.connectionNodes=try! JSONDecoder().decode([PrivateNodeChoice].self,from:JSONSerialization.data(withJSONObject:exit))
    var saved=ConnectionDraft();saved.file="/tmp/s1";saved.hash="h1";saved.label="isp_2";saved.client="subscription";saved.interfaceName="en0";saved.mlkem=true
    m.connectionBaseline=saved;m.connectionDraft=saved;m.connectionAdapters=["en0","en7"]
    return m
}

@MainActor private func render(_ m:Controller,size:CGSize,to path:String) {
    let view=NSHostingView(rootView:MainView().environmentObject(m).frame(width:size.width,height:size.height))
    view.frame=CGRect(origin:.zero,size:size)
    let window=NSWindow(contentRect:view.frame,styleMask:[.borderless],backing:.buffered,defer:false)
    window.contentView=view
    for _ in 0..<6 {RunLoop.main.run(until:Date().addingTimeInterval(0.15));view.layoutSubtreeIfNeeded()}
    guard let rep=view.bitmapImageRepForCachingDisplay(in:view.bounds) else {return}
    view.cacheDisplay(in:view.bounds,to:rep)
    try? rep.representation(using:.png,properties:[:])?.write(to:URL(fileURLWithPath:path))
}

@main struct PreviewConnection {
    @MainActor static func main() {
        _=NSApplication.shared
        NSApp.setActivationPolicy(.prohibited)
        let out=CommandLine.arguments.dropFirst().first ?? "/tmp/cccare-connection-preview"
        try? FileManager.default.createDirectory(atPath:out,withIntermediateDirectories:true)
        let tall=CGSize(width:1180,height:1700)
        var m=fixture("overview");m.page="连接与保护";m.connectionTab="概览";render(m,size:tall,to:out+"/1-connection.png")
        m=fixture("blocked");m.page="连接与保护";m.dedicatedEngine=false;m.savedDNSMode="strict";m.guardState="blocked";m.guardReason="country mismatch";render(m,size:tall,to:out+"/2-connection-external-blocked.png")
        m=fixture("node");m.page="连接与保护";m.connectionTab="更换节点";render(m,size:tall,to:out+"/3-change-node.png")
        m=fixture("language");m.page="连接与保护";m.connectionTab="语言";render(m,size:CGSize(width:1180,height:900),to:out+"/4-language.png")
        m=fixture("settings");m.page="设置与帮助";m.settingsTab="概览";render(m,size:CGSize(width:1180,height:1000),to:out+"/5-settings.png")
        m=fixture("macnet");m.page="设置与帮助";m.settingsTab="Mac 网络";render(m,size:tall,to:out+"/6-mac-network.png")
        m=fixture("claude");m.page="Claude 与账号";m.claudeTab="概览";render(m,size:tall,to:out+"/7-claude.png")
        m=routeFixture("route");render(m,size:CGSize(width:1180,height:1500),to:out+"/8-route-editor.png")
        m=routeFixture("route-transit");m.transitEditingEnabled=true;m.node="";render(m,size:CGSize(width:1180,height:1500),to:out+"/9-route-transit.png")
        m=fixture("source-interface");m.page="连接与保护";m.connectionTab="来源与网卡"
        let review=#"{"environment":"isp_2_env_num2","node":"isp_trans_2-clint_2","interfaceName":"en0","interfaces":["en0","en7"],"source":{"state":"changed","available":true,"changed":true,"expired":false,"expiresAt":0,"label":"isp_2","client":"subscription"},"interfaceAvailable":true,"canRefresh":true,"reason":"来源里的原节点有更新，可以预览后更新副本。","reasonCode":"CC_ENGINE_SOURCE_CHANGED"}"#
        m.privateEngineReview=try? JSONDecoder().decode(PrivateEngineReview.self,from:Data(review.utf8));m.privateRefreshInterface="en0"
        render(m,size:CGSize(width:1180,height:1500),to:out+"/10-source-interface.png")
        // Single cached Clash list: the source bar must still offer re-reading.
        m=routeFixture("route-party");m.chooseNodeImportKind(.party)
        let partyNodes=nodeJSON([("isp_2 / VLESS-US","vless",true,nil),("机场-香港 01","trojan",true,nil)])
        m.connectionSources=try! JSONDecoder().decode([CachedNodeSource].self,from:JSONSerialization.data(withJSONObject:[["name":"isp_2.yaml","file":"/tmp/p1","hash":"ph1","nodes":partyNodes]]))
        var party=ConnectionDraft();party.file="/tmp/p1";party.hash="ph1";party.label="isp_2.yaml";party.client="party";party.interfaceName="en0"
        m.connectionBaseline=party;m.connectionDraft=party;m.node="isp_2 / VLESS-US";m.savedNode=m.node
        render(m,size:CGSize(width:1180,height:1300),to:out+"/11-route-single-party-list.png")
        // Changed node file: the warning's reload button must have an action.
        m=routeFixture("route-file");var file=ConnectionDraft();file.file="/tmp/nodes.yaml";file.hash="old";file.label="nodes.yaml";file.client="file";file.interfaceName="en0"
        m.connectionDraft=file;m.observedImportSourceHashes["/tmp/nodes.yaml"]="new";m.node="isp_trans_2-clint_2"
        render(m,size:CGSize(width:1180,height:1300),to:out+"/12-route-file-changed.png")
        // Certificate diagnosis result and a pass through the fallback probe.
        m=fixture("tls-diagnosis");m.page="连接与保护";m.connectionTab="概览";m.exitProbeFallbackHost="1.1.1.1"
        let diagnosis=#"{"environment":"isp_2_env_num2","checkedAt":"2026-11-01T06:00:00.000Z","rows":[{"host":"www.cloudflare.com","purpose":"exit","path":"direct","bundled":"ok","mac":"ok","issuer":"Google Trust Services","skewSeconds":1},{"host":"www.cloudflare.com","purpose":"exit","path":"node","bundled":"UNABLE_TO_GET_ISSUER_CERT_LOCALLY","mac":"UNABLE_TO_GET_ISSUER_CERT_LOCALLY","issuer":"Example Proxy CA","skewSeconds":null}],"findings":[{"code":"node-interception","severity":"error","text":"出口检查（www.cloudflare.com）：直连时证书正常，经过节点时证书被替换（签发者：Example Proxy CA）。节点或线路在拦截 HTTPS，不要继续使用这个节点。"}]}"#
        m.tlsDiagnosis=try? JSONDecoder().decode(TLSDiagnosis.self,from:Data(diagnosis.utf8))
        render(m,size:CGSize(width:1180,height:1900),to:out+"/13-tls-diagnosis.png")
        // Node certificate decision (option B): pending, then trusted.
        m=fixture("node-cert-pending");m.page="连接与保护";m.connectionTab="概览";m.nodeCertificateFailure="isp_trans_2-clint_2"
        render(m,size:CGSize(width:1180,height:900),to:out+"/14-node-certificate-pending.png")
        m=fixture("node-cert-trusted");m.page="连接与保护";m.connectionTab="概览";m.nodeCertificateTrust=("isp_trans_2-clint_2",false)
        render(m,size:CGSize(width:1180,height:900),to:out+"/15-node-certificate-trusted.png")
        print(out)
    }
}
