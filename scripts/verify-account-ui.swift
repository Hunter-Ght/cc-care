import Foundation

private final class AccountMemoryDefaults:UserDefaults,@unchecked Sendable {
    private var values:[String:Any]=[:]
    init() {super.init(suiteName:"local.cac.account-ui-memory."+UUID().uuidString)!}
    override func object(forKey key:String)->Any? {values[key]}
    override func dictionary(forKey key:String)->[String:Any]? {values[key] as? [String:Any]}
    override func string(forKey key:String)->String? {values[key] as? String}
    override func bool(forKey key:String)->Bool {values[key] as? Bool ?? false}
    override func set(_ value:Any?,forKey key:String) {values[key]=value}
    override func set(_ value:Bool,forKey key:String) {values[key]=value}
}

@main struct VerifyAccountUI {
    @MainActor static func main() throws {
        var calls:[[String]]=[]
        let defaults=AccountMemoryDefaults()
        let m=Controller(defaults:defaults,commandSink:{calls.append($0)})
        m.configured=true
        precondition(m.currentAccountStatus==nil && m.accountSummary=="尚未读取本地账号")
        m.inspectAccount();precondition(calls.last==["desktop","account-status","work"])
        let beforeLogin=calls.count
        m.requestAccountLoginTerminal()
        precondition(m.pending?.prefix(2)==["desktop","account-login-terminal"] && calls.count==beforeLogin)
        let loginInput=try JSONSerialization.jsonObject(with:Data(m.pending!.last!.utf8)) as! [String:String]
        precondition(loginInput["env"]=="work" && loginInput["project"]==NSHomeDirectory() && loginInput.count==2)
        precondition(DesktopText.confirmation(m.pending!).contains("只运行此环境的 Claude 登录"))
        m.pending=nil
        let loginTerminal=try JSONDecoder().decode(PreparedTerminal.self,from:Data(#"{"commandFile":"/tmp/login.command","requestId":"fixture","environment":"work","project":"/tmp","handoffOnly":true,"purpose":"login"}"#.utf8))
        precondition(loginTerminal.purpose=="login")
        _=m.consumeAccountResult(["desktop","account-status","other"],#"{"environment":"other","state":"match","maskedEmail":"wrong***@example.com"}"#)
        precondition(m.currentAccountStatus==nil)
        _=m.consumeAccountResult(["desktop","account-status","work"],#"{"environment":"work","state":"unbound","maskedEmail":"a***@example.com","displayEmail":"alice@example.com","boundMaskedEmail":"","serverVerified":false}"#)
        precondition(m.currentAccountStatus?.state=="unbound" && m.accountSummary.contains("已读取") && m.accountDisplay=="alice@example.com" && !m.accountAttentionRequired)
        m.previewAccountBinding();precondition(calls.last==["desktop","account-plan","work"])
        let future=Date().timeIntervalSince1970*1000+60000
        _=m.consumeAccountResult(["desktop","account-plan","work"],"{\"environment\":\"work\",\"id\":\"review-id\",\"maskedEmail\":\"a***@example.com\",\"previousMaskedEmail\":\"b***@example.com\",\"expiresAt\":\(future)}")
        precondition(m.accountPreview?.previousMaskedEmail=="b***@example.com")
        m.confirmAccountBinding();precondition(m.pending==["desktop","account-apply","work","review-id"])
        precondition(!calls.contains{$0.contains("account-apply") || $0.contains("login") || $0.contains("logout")})
        m.pending=nil
        _=m.consumeAccountResult(["desktop","account-apply","work"],#"{"environment":"work","state":"match","maskedEmail":"a***@example.com","boundMaskedEmail":"a***@example.com","applied":true,"serverVerified":false}"#)
        precondition(m.accountPreview==nil && m.currentAccountStatus?.state=="match")
        _=m.consumeAccountResult(["desktop","account-status","work"],#"{"environment":"work","state":"mismatch","maskedEmail":"b***@example.com","boundMaskedEmail":"a***@example.com"}"#)
        precondition(m.accountSummary.contains("变化") && m.currentAccountStatus?.needsAttention==false)
        _=m.consumeAccountResult(["desktop","account-plan","work"],#"{"environment":"work","id":"old-id","maskedEmail":"b***@example.com","expiresAt":1}"#)
        m.confirmAccountBinding();precondition(m.pending==nil && m.accountPreview==nil)
        for state in ["signedout","unavailable"] {
            _=m.consumeAccountResult(["desktop","account-status","work"],"{\"environment\":\"work\",\"state\":\"\(state)\"}")
            precondition(m.currentAccountStatus?.needsAttention == (state=="unavailable") && !m.accountSummary.contains("一致"))
        }
        m.project="/tmp/project-a";m.inspectProjectIsolation()
        precondition(calls.last?.prefix(2)==["desktop","isolation-audit"])
        _=m.consumeAccountResult(["desktop","isolation-audit"],#"{"environment":"work","project":"/tmp/project-b","findings":[]}"#)
        precondition(!m.isolationChecked)
        _=m.consumeAccountResult(["desktop","isolation-audit"],#"{"environment":"work","project":"/tmp/project-a","findings":[{"severity":"info","label":"项目设置","message":"会共同读取","path":"/tmp/project-a/CLAUDE.md"}]}"#)
        precondition(m.isolationChecked && m.isolationFindings.count==1)
        m.selectConfiguration("env-0123456789abcdef",fresh:true)
        precondition(m.currentAccountStatus==nil && m.accountPreview==nil && !m.isolationChecked && m.isolationFindings.isEmpty)
        _=m.consumeAccountResult(["desktop","account-status","work"],#"{"environment":"work","state":"match","maskedEmail":"a***@example.com"}"#)
        precondition(m.currentAccountStatus==nil)
        m.accountCommandFailed(["desktop","open-workspace"],reason:"CC_ACCOUNT_MISMATCH")
        precondition(m.accountAttentionRequired && m.accountStatus==nil)
        m.openAccountManagement();precondition(m.page=="Claude 与账号" && m.claudeTab=="账号与登录")
        precondition(defaults.object(forKey:"accountStatus")==nil)
        print("Advisory account display, legacy preview compatibility, stale-response rejection and project audit UI passed")
    }
}
