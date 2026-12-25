import Foundation

// Exercise restart restoration against the same memory store without writing
// either the real app defaults or a temporary persisted preferences domain.
private final class EnvironmentMemoryDefaults:UserDefaults,@unchecked Sendable {
    private var values:[String:Any]=[:]
    init() {super.init(suiteName:"local.cac.environment-ui-memory."+UUID().uuidString)!}
    override func object(forKey key:String)->Any? {values[key]}
    override func dictionary(forKey key:String)->[String:Any]? {values[key] as? [String:Any]}
    override func string(forKey key:String)->String? {values[key] as? String}
    override func bool(forKey key:String)->Bool {values[key] as? Bool ?? false}
    override func set(_ value:Any?,forKey key:String) {values[key]=value}
    override func set(_ value:Bool,forKey key:String) {values[key]=value}
}

@main struct VerifyEnvironmentUI {
    @MainActor static func main() throws {
        let defaults=EnvironmentMemoryDefaults()
        var calls:[[String]]=[]
        let m=Controller(defaults:defaults,commandSink:{calls.append($0)})
        // Fresh install: the default work row is already selected. Returning
        // from global pages must navigate, without reloading/losing its draft.
        precondition(m.env=="work" && !m.configured && m.environmentCatalog.isEmpty)
        m.node="unfinished node";m.country="JP"
        for page in ["设置与帮助","应用与系统设置","管理归档环境","设置向导","本地资料","高级与修复"] {
            m.page=page
            let count=calls.count
            m.requestEnvironmentSelection("work",fresh:true)
            precondition(m.page=="工作台" && m.env=="work" && !m.configured)
            precondition(calls.count==count && m.node=="unfinished node" && m.country=="JP")
        }
        m.busy=true;m.page="管理归档环境";m.requestEnvironmentSelection("work")
        precondition(m.page=="管理归档环境");m.busy=false
        m.configured=true;m.node="saved node";m.country="US";m.binary="/bin/sh";m.code="/bin/sh";m.firefox="/bin/sh"
        m.environmentCatalog=[IndependentEnvironment(["environment":"work","label":"日常工作","configured":true,"running":true])!]
        precondition(m.configurationTitle=="日常工作")
        let unknown=IndependentEnvironment(["environment":"env-unknown","busy":true,"sessions":[["kind":"unknown","reason":"无法确认后台是否已停止"]]])!
        precondition(unknown.running && unknown.uncertainStatus && unknown.usageLabel=="待核实" && unknown.sessionReasons==["无法确认后台是否已停止"])
        precondition(Controller.validEnvironmentLabel("新节点测试"))
        precondition(Controller.validEnvironmentLabel(String(repeating:"x",count:48)))
        precondition(Controller.validEnvironmentLabel(String(repeating:"e\u{301}",count:48)))
        for invalid in ["", "   ", "bad\nname","bad\u{200B}name",String(repeating:"x",count:49),String(repeating:"👩‍💻",count:17)] {precondition(!Controller.validEnvironmentLabel(invalid))}
        m.createEnvironment("  新节点测试  ")
        precondition(calls.last?.prefix(2)==["desktop","environment-create"])
        let input=try JSONSerialization.jsonObject(with:Data(calls.last!.last!.utf8)) as! [String:String]
        precondition(input==["label":"新节点测试"] && m.env=="work" && m.node=="saved node")
        let id="env-0123456789abcdef"
        let created="""
        {"environment":"\(id)","label":"新节点测试","state":"draft","configured":false,"kind":"fresh","identity":"generated","loginData":"empty","browserData":"empty"}
        """
        precondition(m.consumeEnvironmentResult(["desktop","environment-create"],created))
        // Creating or viewing a standby profile does not interrupt the active one.
        precondition(calls.last==["desktop","draft",id])
        precondition(m.env==id && m.node.isEmpty && m.requestedEnvironment.isEmpty)
        precondition(m.environmentCatalog.contains{$0.environment==id && !$0.configured && $0.fresh})
        precondition(!calls.contains{$0.contains("stop") || $0.contains("browser-close") || $0.contains("environment-switch-check")})
        let old=defaults.dictionary(forKey:"cac.forms.v2") as! [String:[String:String]]
        precondition(old["work"]?["node"]=="saved node")
        m.configured=true;m.journeyEstablished=true;m.changeFlowPhase="complete"
        m.configurationBaseline=Dictionary(uniqueKeysWithValues:m.fields.map{($0.key,m[keyPath:$0.value])})
        precondition(m.configurationCanLaunch)
        m.requestEnvironmentUse()
        precondition(calls.last==["desktop","environment-switch-check",id] && m.requestedEnvironment==id)
        let blocked="""
        {"environment":"\(id)","allowed":false,"blockers":[{"environment":"work","kind":"guard-service","reason":"后台仍在运行"}]}
        """
        _=m.consumeEnvironmentResult(["desktop","environment-switch-check",id],blocked)
        precondition(m.env==id && m.environmentSwitchBlockers.count==1 && m.requestedEnvironment==id)
        let resumed=Controller(defaults:defaults,commandSink:{_ in})
        precondition(resumed.requestedEnvironment==id)
        precondition(!calls.contains{$0.contains("stop") || $0.contains("browser-close")})
        m.retryEnvironmentSelection()
        precondition(calls.last==["desktop","environment-switch-check",id])
        _=m.consumeEnvironmentResult(["desktop","environment-switch-check","other"],#"{"environment":"other","allowed":true}"#)
        precondition(m.env==id && m.requestedEnvironment==id)
        let allowed="{\"environment\":\"\(id)\",\"allowed\":true,\"blockers\":[]}"
        _=m.consumeEnvironmentResult(["desktop","environment-switch-check",id],allowed)
        precondition(m.env==id && m.requestedEnvironment.isEmpty && calls.last==["desktop","ready",id])
        m.changeFlowPhase="check"
        m.run(["desktop","ready",id])
        precondition(calls.last==["desktop","environment-switch-check",id])
        _=m.consumeEnvironmentResult(["desktop","environment-switch-check",id],allowed)
        precondition(calls.last==["desktop","ready",id])
        m.changeFlowPhase="complete"
        m.page="Claude 与账号";m.claudeTab="浏览器设置"
        // A stale result from an abandoned activation cannot start anything.
        m.requestEnvironmentUse();m.requestEnvironmentSelection("work")
        let beforeStale=calls.count
        _=m.consumeEnvironmentResult(["desktop","environment-switch-check",id],allowed)
        precondition(calls.count==beforeStale && m.env=="work")
        precondition(m.page=="Claude 与账号" && m.claudeTab=="浏览器设置")
        // A different environment selected from global settings also returns
        // to its workbench; ordinary environment tabs above remain preserved.
        m.page="设置与帮助"
        m.requestEnvironmentSelection(id,fresh:true)
        precondition(m.page=="工作台" && calls.last==["desktop","draft",id])
        m.consumeProfile(["env":id,"label":"新节点测试","node":"","country":"","binary":"","firefox":"","extension":"","upstream":"http://127.0.0.1:18001","port":"18002"])
        precondition(m.configurationTitle=="新节点测试" && !m.configured && !m.configurationCanLaunch)
        precondition(!m.launchAvailable && !m.terminalAvailable)
        let beforeDraftLaunch=calls.count
        m.openProjectTerminal()
        precondition(calls.count==beforeDraftLaunch && m.page=="设置向导")
        m.renameEnvironment(id,label:"测试备用")
        precondition(calls.last?.prefix(2)==["desktop","environment-rename"])
        _=m.consumeEnvironmentResult(["desktop","environment-rename"],"{\"environment\":\"\(id)\",\"label\":\"测试备用\"}")
        precondition(m.env==id && m.environmentLabels[id]=="测试备用" && calls.last==["desktop","environments"])
        // Catalog labels are authoritative; archive never reports the environment usable.
        m.consumeEnvironmentCatalog([["environment":id,"label":"测试备用","state":"archived","configured":true,"kind":"fresh"]])
        m.configured=true;m.journeyEstablished=true;m.changeFlowPhase="complete"
        precondition(m.currentEnvironmentArchived && !m.configurationCanLaunch)
        precondition(m.launchBlockReason.contains("归档"))
        precondition(!m.launchAvailable && !m.terminalAvailable)
        let beforeArchivedLaunch=calls.count
        m.openProjectTerminal()
        precondition(calls.count==beforeArchivedLaunch)
        // An archived view is inspectable, but activation still cannot proceed.
        let beforeArchivedUse=calls.count;m.requestEnvironmentUse()
        precondition(calls.count==beforeArchivedUse && m.requestedEnvironment.isEmpty)
        _=m.consumeEnvironmentResult(["desktop","environment-restore"],"{\"environment\":\"\(id)\",\"label\":\"测试备用\"}")
        precondition(calls.last==["desktop","environments"])
        m.consumeEnvironmentCatalog([["environment":id,"label":"测试备用","state":"configured","configured":true,"kind":"fresh"]])
        precondition(!m.currentEnvironmentArchived)
        m.clearEnvironmentSelectionIntent()
        precondition(m.requestedEnvironment.isEmpty && !defaults.bool(forKey:"cac.environment.pendingFresh"))
        // Deletion preview applies to its own target, uses one explicit confirmation,
        // and clears only that target's persisted forms and selection intent.
        let savedHint=IndependentEnvironment(["environment":"work","account":["state":"saved","maskedEmail":"a***@example.test"]])!
        precondition(savedHint.savedAccount=="a***@example.test")
        let preview=#"{"id":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","environment":"work","label":"日常工作","files":10,"bytes":1024,"resuming":false,"categories":["登录资料"],"preserves":["项目文件"],"external":[],"requiresClashReload":false,"credentials":{"state":"scoped","present":2,"label":"只删除本环境条目"}}"#
        m.previewEnvironmentDeletion("work")
        precondition(calls.last==["desktop","environment-delete-plan","work"])
        _=m.consumeEnvironmentResult(["desktop","environment-delete-plan","work"],preview)
        precondition(m.environmentDeletion?.credentials?.state=="scoped" && m.environmentDeletion?.environment=="work")
        let beforeDelete=calls.count
        m.busy=true;m.applyEnvironmentDeletion();precondition(calls.count==beforeDelete && m.environmentDeletion != nil)
        m.busy=false;m.applyEnvironmentDeletion()
        let deletionInput=try JSONSerialization.jsonObject(with:Data(calls.last!.last!.utf8)) as! [String:String]
        precondition(deletionInput["environment"]=="work" && deletionInput["confirmation"]=="日常工作" && deletionInput["id"]==String(repeating:"a",count:32))
        let afterDelete=calls.count;m.applyEnvironmentDeletion();precondition(calls.count==afterDelete,"no preview means no delete")
        precondition(calls.last?.prefix(2)==["desktop","environment-delete-apply"] && m.environmentDeletion==nil)
        _=m.consumeEnvironmentResult(["desktop","environment-delete-apply"],#"{"environment":"work","state":"deleted"}"#)
        precondition(!m.environments.contains("work") && m.env==id)
        precondition(defaults.dictionary(forKey:"cac.forms.v2")?["work"]==nil)
        defaults.set([id:["node":"deleted node"],"other":["node":"keep"]],forKey:"cac.forms.v2")
        m.node="deleted node";m.finishEnvironmentDeletion(id)
        precondition(m.env != id && m.node.isEmpty && !m.configured)
        let formsAfter=defaults.dictionary(forKey:"cac.forms.v2") as! [String:[String:String]]
        precondition(formsAfter[id]==nil && formsAfter["other"]?["node"]=="keep")
        precondition(!m.selectableEnvironments.contains{$0.environment==id})
        m.openAccountManagement()
        precondition(m.page=="Claude 与账号" && m.claudeTab=="账号与登录")
        precondition(CareSection.resolve("备份与恢复",tab:"")==CareSection.recovery)
        precondition(CareDestination.matching("独立环境").contains{$0.page=="资料与备份"})
        let serviceOnly=IndependentEnvironment(["environment":"fixture","running":false,"busy":true,"serviceLoaded":true])!
        precondition(serviceOnly.running && serviceOnly.serviceLoaded && serviceOnly.usageLabel=="使用中")
        print("Environment browsing, deferred activation, stale results, draft isolation, deletion and navigation passed")
    }
}
