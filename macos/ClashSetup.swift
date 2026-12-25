import SwiftUI
import Foundation

struct ClashSetupReport {
    let id:String
    let environment:String
    let proxyClient:String
    let script:String
    let message:String
    let requiresClientRestart:Bool
    let verified:Bool
    let changes:[FileChange]
    let scriptPreview:ScriptPreviewReference?
    init?(_ value:[String:Any]) {
        guard let id=value["id"] as? String,let environment=value["environment"] as? String,let client=value["proxyClient"] as? String,let script=value["script"] as? String else{return nil}
        self.id=id;self.environment=environment;proxyClient=client;self.script=script;message=value["message"] as? String ?? ""
        requiresClientRestart=value["requiresClientRestart"] as? Bool==true;verified=value["verified"] as? Bool==true
        scriptPreview=ScriptPreviewReference(value["scriptPreview"] as? [String:String])
        changes=(value["changes"] as? [[String:String]] ?? []).compactMap{v in guard let path=v["path"] else{return nil};return FileChange(path:path,kind:v["kind"] ?? "file",action:v["action"] ?? "update")}
    }
}
@MainActor extension Controller {
    var clashSetupInputs:String {String(data:(try? JSONSerialization.data(withJSONObject:[env,proxyClient,script,clashSetupManual ? "manual":"automatic"])) ?? Data(),encoding:.utf8) ?? ""}
    var clashSetupReady:Bool {dedicatedEngine || scriptConfirmed && clashSetupContext==clashSetupInputs && clashSetupPlan?.verified==true && clashSetupPlan?.script==script && clashSetupPlan?.environment==env && clashSetupPlan?.proxyClient==proxyClient}
    var clashSetupPreviewCurrent:Bool {clashSetupPlan != nil && clashSetupContext==clashSetupInputs && clashSetupPlan?.environment==env && clashSetupPlan?.proxyClient==proxyClient}
    func invalidateClashSetupIfEdited() {if clashSetupContext != clashSetupInputs {scriptConfirmed=false;clashSetupPlan=nil;clashSetupContext=""}}
    func previewClashSetup() {
        guard !busy,proxyClientConfirmed else {progress="请先选择正在使用的 Clash 客户端。";return}
        let value=["env":env,"proxyClient":proxyClient,"script":clashSetupManual ? script:""]
        guard let data=try? JSONSerialization.data(withJSONObject:value),let json=String(data:data,encoding:.utf8) else{return}
        scriptConfirmed=false;clashSetupPlan=nil;clashSetupContext=clashSetupInputs
        run(["desktop","clash-setup-plan",json])
    }
    func applyClashSetup() {
        guard !busy,clashSetupPreviewCurrent,let plan=clashSetupPlan else {progress="设置已改变，请重新检查接入配置。";return}
        let args=["desktop","clash-setup-apply",env,plan.id]
        if plan.changes.isEmpty {run(args)}else{request(args)}
    }
    func consumeClashSetup(_ args:[String],_ json:String) {
        guard let data=json.data(using:.utf8),let value=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any],let report=ClashSetupReport(value),report.environment==env,report.proxyClient==proxyClient,clashSetupContext==clashSetupInputs else{return}
        clashSetupPlan=report
        if report.verified {
            script=report.script;associatedScript=report.script;clashSetupContext=clashSetupInputs;scriptConfirmed=true;save()
            progress=report.requiresClientRestart ? "CC Care 配置已添加。请重新打开 "+proxyClientTitle+"，再设置专用 Claude 和浏览器。":"Clash 配置已核对，可以继续设置专用 Claude 和浏览器。"
        }
    }
}
extension MainView {
    var clashSetupCard:some View {
        VStack(alignment:.leading,spacing:12) {
            panelHeader("让 Clash 接收 CC Care 的连接","CC Care 会自动写入所需配置。完成设置后，从这里启动的 Claude 会固定使用你选定的出口节点。")
            if !m.clashSetupPreviewCurrent {panelNote(m.proxyClient=="party" ? "Clash Party：添加独立的 CC Care 覆写并关联当前订阅。它的“全局启用”保持关闭即可，原有 ISP 覆写按原设置使用。":"Clash Verge：使用当前订阅的“扩展脚本”，由 CC Care 自动准备；无需额外开启全局脚本。")}
            if !m.clashSetupPreviewCurrent {
                panelActions {
                    Button("普通订阅怎么设置？查看接入指南"){m.openClashSetupHelp()}.buttonStyle(.plain).foregroundStyle(Color.careAccent)
                } primary:{
                    Button("检查 Clash 设置"){m.previewClashSetup()}.buttonStyle(.carePrimary).disabled(!m.proxyClientConfirmed)
                }
            }
            if m.clashSetupPreviewCurrent,let plan=m.clashSetupPlan {
                if !plan.verified {
                    Text(plan.changes.isEmpty ? "已找到可以使用的配置文件，本次不需要新增文件。":m.proxyClient=="party" && !m.clashSetupManual ? "将为当前订阅添加 CC Care 配置。已有机场和 ISP 脚本会保留。":"将准备当前订阅使用的 CC Care 配置，原有设置会保留。").font(.callout.weight(.medium))
                }
                if let reference=plan.scriptPreview {
                    HStack(spacing:8) {
                        ScriptPreviewButton(reference:reference,environment:m.env,title:"查看完整脚本",comparison:false)
                        ScriptPreviewButton(reference:reference,environment:m.env,title:"查看修改前后",comparison:true)
                    }
                    panelNote("这一步先准备配置文件。指定节点和后台保护的完整改动，会在程序准备完成后列出。")
                }
                if !plan.verified {
                    if plan.changes.isEmpty {panelNote("接入位置已找到，使用检测结果即可继续；Claude 专用入口会在后面写入 Clash 时添加。")}
                    else {panelNote("写入前会保存原文件，用于备份与恢复；预览后文件有新改动会停止。")}
                    if plan.requiresClientRestart {CareBanner("先从菜单栏完全退出 "+m.proxyClientTitle+"，再添加配置",detail:"只关窗口不算退出。代理会暂时中断，完成后需要重新打开。",tone:.attention)}
                } else {
                    CareBanner(plan.requiresClientRestart ? "CC Care 配置已添加":"Clash 配置已检查",detail:plan.requiresClientRestart ? "先重新打开 Clash，再准备专用程序。":"下一步准备专用程序。",tone:.active)
                }
                panelActions {
                    Button("普通订阅怎么设置？查看接入指南"){m.openClashSetupHelp()}.buttonStyle(.plain).foregroundStyle(Color.careAccent)
                    Button("重新检查 Clash 设置"){m.previewClashSetup()}.buttonStyle(.plain).foregroundStyle(.careAccent)
                } primary:{
                    if !plan.verified {Button(plan.changes.isEmpty ? "确认使用这个配置文件":"备份并添加 CC Care 配置"){m.applyClashSetup()}.buttonStyle(.carePrimary)}
                    else if plan.requiresClientRestart {Button("重新打开 "+m.proxyClientTitle){m.openProxyClient()}}
                }
            }
            panelMore("高级：配置文件、手动接入与备份") {
                if let plan=m.clashSetupPlan {panelNote(plan.message)}
                Toggle("使用我指定的已关联脚本",isOn:$m.clashSetupManual)
                if m.clashSetupManual {field("当前订阅已关联的脚本",\.script);panelNote("只使用你明确选择的文件。程序仍会检查关联，不会因为手动选择而跳过。")}
                if !m.script.isEmpty {Text(m.clean(m.script)).font(.caption.monospaced()).textSelection(.enabled)}
                if let plan=m.clashSetupPlan {ForEach(plan.changes){change in Text(m.clean(change.path)).font(.caption.monospaced()).textSelection(.enabled)}}
                panelNote("这里准备的是接入位置，还没有证明出口或 DNS 保护生效。写入后仍需在 Clash 重载，再检查连接。接入改动可在“资料与备份”的修改记录中撤回。")
            }
        }
    }
}
@MainActor extension Controller {
    func openClashSetupHelp() {
        guard let root=Bundle.main.resourceURL else{return}
        openExternal(root.appendingPathComponent("Help/普通订阅接入-ClashParty与Verge.md").path)
    }
}
