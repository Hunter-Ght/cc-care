import SwiftUI
import AppKit
import Foundation

@MainActor extension Controller {
    /// Reading records never applies a recovery or changes the active connection.
    func refreshRecoveryRecords() {
        guard !busy else {return}
        if configured {if dataReport==nil {run(["desktop","data-summary",env])};run(["desktop","data-inventory",env])}
        run(["desktop","history"])
        run(["desktop","system-history"])
    }
}

// 资料与备份 holds only what belongs to the viewed environment: its local data,
// backups, change records and the environment itself. Mac network records live
// in 设置与帮助 because they affect every environment.
extension MainView {
    var environmentDataHub:some View {
        VStack(alignment:.leading,spacing:CareMetrics.pageSpacing) {
          if recoveryTab=="修改记录" {
            subpage(.recovery,"修改记录",lead:"这个环境的启动器、后台保护和外部集成的修改。撤销前请先保存工作，退出这个环境打开的 Claude 终端、VSCode 和 Firefox，再停止保护。") {changeRecordsSection}
          } else {
            dataAttention
            if m.configured {
                localDataSection
                backupsSection
                changeRecordsEntry
            } else {
                CareBanner(title:"先完成这个环境的设置",detail:"之后就能在这里查看本机资料、备份和恢复之前的修改。",tone:.active) {Button("继续设置"){m.openSetupJourney()}.buttonStyle(.carePrimarySmall)}
            }
            thisEnvironmentSection
          }
        }.task(id:m.env) {if (m.dataReadDates["data-inventory"].map{Date().timeIntervalSince($0)>60} ?? true) || m.dataReport==nil {m.refreshRecoveryRecords()}}
    }

    @ViewBuilder private var dataAttention:some View {
        if m.dataReport?.interrupted==true {
            CareBanner(title:"上次资料操作意外中断",detail:"处理完成前，不能从 CC Care 打开 Claude，也不能清理、备份或恢复。若中断的是删除备份，将继续完成删除。") {Button("查看处理方案…"){m.previewLocalData("recover")}.buttonStyle(.carePrimarySmall).disabled(m.busy)}
        }
        if m.dataReport?.temporary?.needsCleanup==true,let temp=m.dataReport?.temporary {
            CareBanner(title:"发现 \(temp.count) 处中断留下的迁移临时资料",detail:"可能包含未加密的工作副本。清理后才能继续导入或导出资料包。") {Button("清理临时资料…"){m.request(["desktop","data-temp-clear",m.env])}.disabled(m.busy)}
        }
    }

    // MARK: Change records

    /// The overview shows one row; undo, interrupted changes and deactivation live in the subpage.
    private var changeRecordsEntry:some View {
        let interrupted=m.interruptedDeployments.count
        return CareGroup(title:"修改记录") {
            CareNavRow(title:"修改记录与撤销",icon:"arrow.uturn.backward",value:interrupted>0 ? "\(interrupted) 项中断待处理":m.history.isEmpty ? "":"\(m.history.count) 条",detail:"撤销写入的修改、处理中断，或停用这个环境的 CC Care 集成",warning:interrupted>0){recoveryTab="修改记录"}
        }
    }

    private var changeRecordsSection:some View {
        let interrupted=m.interruptedDeployments
        return VStack(alignment:.leading,spacing:CareMetrics.pageSpacing) {
            if !interrupted.isEmpty || m.networkNeedsReview {
                CareGroup(title:"需要处理") {
                    ForEach(Array(interrupted.enumerated()),id:\.element) {index,id in
                        if index>0 {CareDivider()}
                        CareItemRow(icon:"exclamationmark.triangle",title:"中断的修改 · "+DesktopText.record(id),detail:"确认相关进程已退出后，先预览；有冲突时停止并保留现场",tone:.attention) {
                            Button("预览"){m.recoveryID=id;m.run(["desktop","recovery-plan",id])}.disabled(m.busy)
                            Button("按预览恢复…"){m.request(["desktop","recovery-apply",id])}.disabled(m.busy || m.recoveryID != id || !m.recoveryReady)
                        }
                    }
                    if m.networkNeedsReview {
                        if !interrupted.isEmpty {CareDivider()}
                        CareNavRow(title:"Mac 网络操作需要核对",icon:"network",value:"去核对",detail:"授权取消或只改了一部分。重新读取当前设置后，再选择对应记录恢复。",warning:true){jump(.settings,tab:"Mac 网络")}
                    }
                }
            }
            CareGroup(title:"写入的修改",detail:"这个环境的启动器、后台保护和外部集成",trailing:{Button("刷新",systemImage:"arrow.clockwise"){m.refreshRecoveryRecords()}.controlSize(.small).disabled(m.busy)}) {
                if m.history.isEmpty {CareText("尚未读到这个环境可撤销的修改记录。完成写入后，记录会显示在这里。")}
                ForEach(Array(m.history.enumerated()),id:\.element) {index,id in
                    if index>0 {CareDivider()}
                    CareItemRow(icon:"arrow.uturn.backward",title:"写入的修改 · "+DesktopText.record(id),detail:index==0 ? "最近一次":"") {Button("撤销…"){m.deployment=id;m.request(["rollback",id])}.disabled(m.busy || !m.configured)}
                }
                CareDivider()
                CareMore("手动填写记录编号") {
                    HStack {TextField("记录 ID",text:$m.deployment);Button("撤销这条记录…"){m.request(["rollback",m.deployment])}.disabled(m.deployment.isEmpty || m.busy)}
                }
            }.careFootnote(m.usesPrivateConnection ? "按最近到最早撤销。撤销前请先保存工作，退出这个环境打开的 Claude 终端、VSCode 和 Firefox，再停止保护。内置代理不需要重载 Clash；只有记录实际恢复了外部 Clash 脚本，才需要重载对应客户端。":"按最近到最早撤销。撤销前请先保存工作，退出这个环境打开的 Claude 终端、VSCode 和 Firefox，再停止保护。外部兼容模式恢复 Clash 脚本后，需要到对应客户端手动重载。")
            CareGroup(title:"停用") {
                CareItemRow(icon:"power",title:"停用这个环境的 CC Care 集成",detail:m.removalPlan.isEmpty ? "保留账号资料、设备身份和程序快照；先预览会改什么":"将按顺序恢复 \(m.removalCount) 次修改，保留账号、设备身份和程序快照") {
                    if m.removalPlan.isEmpty {Button("预览"){m.run(["desktop","remove-plan",m.env])}.disabled(m.busy)}
                    else {Button("按预览停用…"){m.request(["desktop","remove-apply",m.removalPlan])}.disabled(m.busy)}
                }
            }
            CareGroup {
                CareNavRow(title:"Mac 的 DNS 与 IPv6 修改记录",icon:"network",detail:"影响整台 Mac，在“设置与帮助 › DNS 与 IPv6”中恢复"){jump(.settings,tab:"Mac 网络")}
            }
        }
    }

    // MARK: This environment

    private func environmentDetail(_ item:IndependentEnvironment)->String {
        if item.archived {return "已归档 · 所有资料保留"}
        if !item.configured {return "尚未完成设置 · 可继续选择节点和准备保护"}
        let state=item.running ? (item.uncertainStatus ? "状态待确认":"运行中"):"未运行"
        return state+(item.node.isEmpty ? "":" · 出口节点 "+item.node)+(item.country.isEmpty ? "":" · "+countryName(item.country))
    }
    private var thisEnvironmentSection:some View {
        CareGroup(title:"这个环境") {
            if let item=m.currentEnvironment {
                CareItemRow(icon:"folder.badge.person.crop",title:item.label,detail:environmentDetail(item),tone:.good) {
                    Menu {
                        Button("改名…"){renameEnvironmentID=item.environment;renameEnvironmentLabel=item.label;showEnvironmentRename=true}
                        if item.archived {Button("恢复环境…"){m.request(["desktop","environment-restore",item.environment])}}
                        else if item.state != "deleting" {Button("归档…"){m.request(["desktop","environment-archive",item.environment])}.disabled(item.running)}
                        Button(item.state=="deleting" ? "继续删除…":"彻底删除…",role:.destructive){m.previewEnvironmentDeletion(item.environment)}.disabled(item.running)
                        Divider()
                        Button("复制环境编号"){NSPasteboard.general.clearContents();NSPasteboard.general.setString(item.environment,forType:.string);m.showToast("已复制环境编号")}
                    } label:{Image(systemName:"ellipsis")}.menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().help("改名、归档或彻底删除；彻底删除会先展示删除范围。")
                }.disabled(m.busy)
                if item.running {
                    ForEach(Array(item.sessionReasons.enumerated()),id:\.offset){_,reason in CareText(reason)}
                    CareText(item.uncertainStatus ? "暂时不能确认它已停止，因此不能归档或删除。请检查这个环境后刷新列表。":"归档或删除前，请先保存工作，退出这个环境打开的 Claude 终端、VSCode 和 Firefox，再停止保护。")
                }
                if !item.savedAccount.isEmpty {CareText("账号记录："+item.savedAccount+"。账号变化不会阻止使用；打开账号页面可刷新当前信息。")}
                if item.fresh {CareText("创建时生成了独立设备身份，没有导入旧登录和浏览器资料。当前登录状态仍需在 Claude 中确认。")}
            } else {
                CareItemRow(icon:"folder",title:"环境列表正在读取",detail:"新环境可以从左侧创建") {Button("刷新环境列表"){m.refreshEnvironmentCatalog()}.disabled(m.busy)}
            }
            CareDivider()
            CareNavRow(title:"环境外的残留",icon:"scope",detail:"资料归属检查，以及普通浏览器、Claude 桌面版和公共目录里的 Claude 资料"){jump(page:"环境外的残留")}
        }.careFootnote("归档保留全部资料；彻底删除会先列出删除范围。项目共享检查在“Claude 与账号 › 账号与登录”。")
    }

    func recoveryNetworkChange(_ plan:NetworkChangePlan)->String {
        func ipv6(_ value:String)->String {switch value {case "off":return "关闭";case "automatic":return "自动";case "link-local only":return "仅本地链路";default:return value}}
        let changed=plan.before.dns != plan.after.dns ? "；DNS 也有修改":"；DNS 保持原值"
        return "IPv6："+ipv6(plan.before.ipv6)+" → "+ipv6(plan.after.ipv6)+changed
    }
}
