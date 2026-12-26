import SwiftUI

/// One step of the setup journey and the line shown under its title.
struct JourneyStep:Identifiable {
    let index:Int
    let title:String
    let lead:String
    var id:Int {index}
}
/// done: finished; current: the work waits here; open: reachable; locked: needs earlier steps first.
enum JourneyStepState {case done,current,open,locked}

@MainActor extension Controller {
    var journeySteps:[JourneyStep] {
        usesPrivateConnection ? [
            .init(index:1,title:"订阅与节点",lead:"选一个节点作为 Claude 的出口节点。连接由 CC Care 内置代理负责，日常 Clash 和其他软件照常使用。"),
            .init(index:2,title:"准备保护",lead:isContainerBackend ? "保存这套连接，准备专用 Firefox 与隔离容器启动器（无需 Mac 版 Claude 程序与预加载），写入后台设置并启动保护。":"保存这套连接，准备专用程序（专用 Claude、插件和 Firefox），写入后台设置，再启动保护。"),
            .init(index:3,title:"检查连接",lead:"启动保护，检查实际出口是否和选的一致。这项检查不访问 Claude 登录或聊天网站。")
        ]:[
            .init(index:0,title:"检查软件",lead:"确认所选 Clash 客户端、VSCode、Firefox 和配套的 Claude 插件。"),
            .init(index:1,title:"选择节点",lead:"从当前 Clash 读取节点，选定一个具体节点，并确认它的出口国家或地区。"),
            .init(index:2,title:"完成设置",lead:"让 Clash 接收 CC Care 的连接，准备专用程序，再确认写入的改动。"),
            .init(index:3,title:"检查连接",lead:"按提示重载 Clash，再检查出口节点和实际出口。")
        ]
    }
    /// The page being viewed; the software page belongs to “准备保护” in private mode.
    var journeyViewedIndex:Int {usesPrivateConnection && journeyPageIndex==0 ? 2:journeyPageIndex}
    func journeyStepState(_ index:Int)->JourneyStepState {
        let current=journeyCurrentIndex
        if !journeyNeedsAttention && configured {return .done}
        if index<current {return .done}
        if index==current {return .current}
        return journeyNeedsAttention ? .locked:.open
    }
    /// Private step 2 is three writes in order; the row shows which one is next.
    var journeyPreparationPhases:[(String,Bool)] {
        let prepared=["deploy","reload","check","complete"].contains(journeyStage) && !hasUnfinishedPreparation
        let deployed=["reload","check","complete"].contains(journeyStage) && !hasUnfinishedPreparation
        if usesPrivateConnection {return [("保存连接",configured && !needsPrivateConnectionConfirmation),(isContainerBackend ? "准备浏览器与保护":"准备专用程序",prepared),("写入后台设置",deployed),("启动并检查",journeyStage=="complete")]}
        return [("准备程序",prepared),("写入 Clash",deployed)]
    }
    /// One line for the chosen route: transit, final node, country and interface.
    var journeyRouteSummary:String {
        var parts:[String]=[]
        if usesPrivateConnection,let transit=connectionDraft.transit {parts.append(transit.name+" → "+(node.isEmpty ? "尚未选择":node))}
        else {parts.append(node.isEmpty ? "尚未选择节点":node)}
        if !country.isEmpty {parts.append("预期 "+country.uppercased())}
        if usesPrivateConnection {parts.append(connectionDraft.interfaceName.isEmpty ? "未选网卡":connectionDraft.interfaceName)}
        return parts.joined(separator:" · ")
    }
    var preparationFailureText:String {
        if !preparationIssue.isEmpty {return preparationIssue}
        if let w=activePreparation,w.environment==env,w.state=="failed" {return hint(w.error ?? "准备没有完成，请查看操作记录。")}
        return ""
    }
    var preparationFailureTitle:String {
        if let w=activePreparation,w.environment==env,w.state=="failed",w.next<w.steps.count {return "准备停在："+w.steps[w.next].label}
        return "还不能继续准备"
    }
}

extension MainView {
    // First use, later edits and unfinished work render the same components.
    // The first private setup arranges them as one task per screen; every
    // command, gate and recovery panel is the same one the standard journey uses.
    @ViewBuilder var configurationJourney:some View {
        if focusedSetup {firstSetupJourney} else {standardJourney}
    }
    var standardJourney:some View {
        let viewing=m.journeyViewedIndex
        let step=m.journeySteps.first{$0.index==viewing} ?? m.journeySteps[0]
        // Before setup finishes only the workbench exists; afterwards return where the journey was opened.
        let returnSection=m.configured ? CareSection.resolve(m.journeyReturnPage,tab:""):.work
        return CareSubpage(back:returnSection.rawValue,title:step.title,lead:step.lead,onBack:{navigate(returnSection)}) {
            journeyStepper(viewing)
            if m.currentEnvironment?.fresh == true && !m.configured {
                CareBanner("这是“"+m.configurationTitle+"”的新资料",detail:"创建时已生成独立设备身份，没有导入旧 Claude 登录、Firefox Cookie 或 VSCode 资料。",tone:.active)
            }
            if m.setupRun != nil {
                CareBanner(title:"正在自动完成设置",detail:m.setupRunSteps.joined(separator:" → ")+"。每一步完成后自动继续；出错或专用窗口没退出时会停下。",tone:.active) {
                    Button("不再自动继续"){if m.busy {m.cancel()} else {m.setupRun=nil}}
                }
            }
            journeyStatusBanner(viewing)
            if m.journeyStage=="recover" {
                CareBanner(title:"上次写入意外中断，需要先处理",detail:"已完成的改动有记录。先在“资料与备份”查看修改记录，决定继续或撤销，再回来继续设置。",tone:.danger) {
                    Button("查看修改记录"){jump(.recovery,tab:"修改记录")}.buttonStyle(.carePrimarySmall)
                }
            } else {
                switch viewing {
                case 0:softwareStep;if m.hasConfigurationDraft {journeyChanges}
                case 1:journeyNodeStep.onAppear {if !m.configured && m.journeyInspection == nil {m.showJourneyStep(1)}}
                case 2:journeyPreparationStep
                default:journeyConnectionCheck
                }
            }
            journeyFooter(viewing)
            if viewing==1 && !m.configured {journeyLegacyMode}
        }
    }

    // MARK: Stepper and banners

    func journeyStepper(_ viewing:Int)->some View {
        let steps=m.journeySteps
        return HStack(spacing:0) {
            ForEach(Array(steps.enumerated()),id:\.offset) {position,step in
                if position>0 {
                    Rectangle().fill(m.journeyStepState(step.index) == .done || m.journeyStepState(step.index) == .current ? Color.careAccent.opacity(0.45):Color.primary.opacity(0.1)).frame(height:2).frame(maxWidth:.infinity).padding(.horizontal,6)
                }
                journeyStepButton(step,position:position,viewing:viewing)
            }
        }.padding(.horizontal,16).padding(.vertical,14).modifier(JourneyBox())
    }
    func journeyStepButton(_ step:JourneyStep,position:Int,viewing:Int)->some View {
        let state=m.journeyStepState(step.index),selected=step.index==viewing
        return Button{m.showJourneyStep(step.index)}label:{
            HStack(spacing:8) {
                ZStack {
                    if state == .done && !selected {
                        Circle().fill(Color.careAccent.opacity(0.14));Image(systemName:"checkmark").font(.caption.weight(.bold)).foregroundStyle(.careAccent)
                    } else if selected {
                        Circle().fill(Color.careAccent);Text(String(position+1)).font(.caption.weight(.bold)).foregroundStyle(.white)
                    } else if state == .current {
                        Circle().strokeBorder(Color.careAccent,lineWidth:1.5);Text(String(position+1)).font(.caption.weight(.bold)).foregroundStyle(.careAccent)
                    } else {
                        Circle().fill(Color.primary.opacity(0.06));Text(String(position+1)).font(.caption.weight(.bold)).foregroundStyle(.secondary)
                    }
                }.frame(width:24,height:24)
                VStack(alignment:.leading,spacing:1) {
                    Text(step.title).font(.callout.weight(selected ? .semibold:.regular)).foregroundStyle(state == .locked ? Color.secondary:Color.primary).lineLimit(1)
                    Text(journeyStepCaption(state,selected:selected)).font(.caption2).foregroundStyle(state == .current ? Color.careAccent:Color.secondary).lineLimit(1)
                }
            }.fixedSize().contentShape(Rectangle())
        }.buttonStyle(.plain).disabled(state == .locked || m.busy)
            .help(state == .locked ? "先完成前面的步骤":"查看“"+step.title+"”")
            .accessibilityLabel("第 \(position+1) 步："+step.title+"，"+journeyStepCaption(state,selected:selected))
            .accessibilityAddTraits(selected ? [.isSelected]:[])
    }
    func journeyStepCaption(_ state:JourneyStepState,selected:Bool)->String {
        switch state {case .done:return selected ? "已完成，正在查看":"已完成";case .current:return "现在做这一步";case .locked:return "先完成前一步";case .open:return selected ? "正在查看":"可以查看"}
    }
    /// Saved values, or the step the work waits on when the user views another one.
    @ViewBuilder func journeyStatusBanner(_ viewing:Int)->some View {
        if m.journeyStage != "recover" && m.journeyNeedsAttention && viewing != m.journeyCurrentIndex {
            CareBanner(title:"当前待办："+m.journeyTitle,detail:m.journeyDetail,tone:.active) {
                Button("前往"){m.continueJourney()}.buttonStyle(.carePrimarySmall)
            }
        }
        if viewing==2 {
            if !m.preparationFailureText.isEmpty {
                CareBanner(title:m.preparationFailureTitle,detail:m.preparationFailureText,tone:.danger) {
                    if m.configured {Button("停止保护…"){m.requestProtectionStop()}.disabled(m.busy)}
                    if m.canRetryPreparation {Button("重新检查并继续"){m.retryPreparation()}.buttonStyle(.carePrimarySmall).disabled(m.busy)}
                }.id("preparation-notice")
            } else if m.configured && m.setupRun==nil && !["reload","check","complete"].contains(m.journeyStage) {
                CareBanner(title:m.backgroundLoaded==false ? "保护已停止，可以继续准备":m.dedicatedEngine ? "开始前，请退出专用窗口":"准备前，先停止保护并退出专用窗口",detail:m.backgroundLoaded==false ? "请确认这个环境打开的 Claude 终端、VSCode 和 Firefox 已退出。开始或继续准备前会再检查；已完成的步骤会保留。":m.dedicatedEngine ? "先保存工作，退出这个环境打开的 Claude 终端、VSCode 和 Firefox。点下面的按钮后会先停止保护；账号、节点和已完成的准备都会保留。":"先保存工作，退出这个环境打开的 Claude 终端、VSCode 和 Firefox，再点“停止保护…”。不需要返回工作台；账号、节点和已完成的准备都会保留。",tone:m.backgroundLoaded==false ? .good:.attention) {
                    if !m.dedicatedEngine {
                        if m.backgroundLoaded != false {Button("停止保护…"){m.requestProtectionStop()}.disabled(m.busy)}
                        Button("刷新状态"){m.run(["desktop","live-status",m.env])}.disabled(m.busy)
                    }
                }.id("preparation-notice")
            }
        }
        if m.configured && viewing==1 && m.workbenchCanStop {
            CareBanner(title:"“"+m.configurationTitle+"”正在运行",detail:"可以先浏览和预览。保存前，"+DesktopText.closeWindowsFirst.dropFirst(2)) {
                Button("停止保护…"){m.requestProtectionStop()}.disabled(m.busy)
            }
        }
    }
    /// Back / forward between steps. The steps' own actions stay in their panels.
    func journeyFooter(_ viewing:Int)->some View {
        let indices=m.journeySteps.map(\.index),position=indices.firstIndex(of:viewing) ?? 0
        let next:(String,Int,Bool)? = {
            switch viewing {
            case 0 where !m.hasConfigurationDraft:return ("下一步：选择节点",1,m.discoveryComplete && m.softwareRequirementsMet)
            case 1 where !m.configured:return (m.usesPrivateConnection ? "下一步：准备保护":"下一步：完成设置",2,m.nodeReady && (m.usesPrivateConnection || m.softwareReady))
            case 2 where ["reload","check","complete"].contains(m.journeyStage) && !m.hasConfigurationDraft && !m.hasUnfinishedPreparation:return ("下一步：检查连接",3,true)
            default:return nil
            }
        }()
        return VStack(alignment:.leading,spacing:10) {
            if viewing==1 && !m.configured && !m.nodeReady {journeyBlockers}
            Divider()
            HStack(spacing:12) {
                if position>0 {Button{m.showJourneyStep(indices[position-1])}label:{Label("上一步",systemImage:"chevron.left")}.disabled(m.busy)}
                Text(m.configured ? "已经写入的改动不会自动撤销，可在“资料与备份”的修改记录中查看。":"进度会自动保留，可以随时离开，稍后继续。").font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
                Spacer(minLength:8)
                if let next {Button(next.0){m.showJourneyStep(next.1)}.buttonStyle(.carePrimary).disabled(!next.2 || m.busy)}
            }
        }
    }
    /// What is still missing before step 1 can continue, named one by one.
    var journeyBlockers:some View {
        let items:[String]=m.usesPrivateConnection ? m.privateConnectionBlockers:[m.node.isEmpty ? "请选择具体节点。":"",m.country.range(of:"^[A-Za-z]{2}$",options:.regularExpression)==nil ? "请选择预期出口国家或地区。":"",m.proxyClientConfirmed ? "":"请先选择 Clash 客户端。",!m.socket.isEmpty || !m.controllerURL.isEmpty ? "":"请先读取节点，检测控制接口。"].filter{!$0.isEmpty}
        return VStack(alignment:.leading,spacing:5) {
            Text("继续前还需要").font(.caption.weight(.semibold)).foregroundStyle(.secondary)
            ForEach(items.isEmpty ? ["先读取来源，选择受支持的节点。"]:items,id:\.self) {item in
                Label{Text(item).fixedSize(horizontal:false,vertical:true)}icon:{Image(systemName:"circle").font(.system(size:6,weight:.bold))}.font(.caption).foregroundStyle(.secondary)
            }
        }.padding(.horizontal,4)
    }
    var journeyLegacyMode:some View {
        DisclosureGroup {
            VStack(alignment:.leading,spacing:10) {
                panelNote(m.usesPrivateConnection ? "默认由 CC Care 内置代理独立连接。上方的 Party／Verge 只是节点来源；切换为外部模式后才会依赖 Clash 运行，并需要写入接入配置、手动重载。":"外部兼容模式依赖 Clash 持续运行，并需要写入接入配置和手动重载。它和只导入节点不同。")
                CareOptionCards(options:[
                    CareOption(id:false,title:"内置专用代理",icon:"shield.lefthalf.filled",caption:"自带代理，不改日常网络",badge:"推荐"),
                    CareOption(id:true,title:"外部 Clash 兼容模式",icon:"arrow.triangle.branch",caption:"依赖 Clash 客户端一直运行")
                ],selected:m.sharedSetupRequested) {m.selectConnectionMethod(shared:$0)}
                    .padding(.horizontal,-CareMetrics.rowInset)
                panelNote("两种方式都需要后续准备和连接检查。这里不会自动修改 Clash 或切换日常节点。")
            }.padding(.top,8)
        } label:{Text("旧版兼容：改由外部 Clash 运行连接").font(.caption).foregroundStyle(.secondary)}
    }

    // MARK: Shared pieces

    func panelNote(_ text:String,tone:Color = .secondary)->some View {Text(text).font(.caption).foregroundStyle(tone).fixedSize(horizontal:false,vertical:true).frame(maxWidth:.infinity,alignment:.leading).textSelection(.enabled)}
    func panelHeader(_ title:String,_ detail:String="")->some View {
        VStack(alignment:.leading,spacing:4) {
            Text(title).font(.headline)
            if !detail.isEmpty {Text(detail).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)}
        }
    }
    /// Secondary actions on the left, the single primary action on the right.
    func panelActions<Leading:View,Primary:View>(@ViewBuilder leading:()->Leading,@ViewBuilder primary:()->Primary)->some View {
        HStack(spacing:8) {leading();Spacer(minLength:8);primary()}.padding(.top,4)
    }
    func panelMore<Content:View>(_ title:String,@ViewBuilder content:@escaping()->Content)->some View {
        DisclosureGroup {VStack(alignment:.leading,spacing:10,content:content).padding(.top,8).frame(maxWidth:.infinity,alignment:.leading)} label:{Text(title).font(.callout).foregroundStyle(.secondary)}
    }
    /// The route in one row, with the way back to change it.
    var journeyRouteRow:some View {
        CareGroup {
            CareRow("这套连接",m.journeyRouteSummary,tone:m.nodeReady ? .primary:.orange) {Button("修改节点"){m.showJourneyStep(1)}.disabled(m.busy)}
            if !m.usesPrivateConnection {
                CareDivider()
                CareRow("实际连接由谁负责",m.proxyClientTitle+"（外部兼容模式）")
            }
        }
    }

    // MARK: Step 1

    @ViewBuilder var journeyNodeStep:some View {
        if m.usesPrivateConnection {ClaudeNodeSelection().environmentObject(m)} else {nodeStep}
        if m.configured {journeyChanges}
    }
    @ViewBuilder var journeyChanges:some View {
        if m.needsPrivateConnectionConfirmation {privateConnectionConfirmation}
        else if m.hasConfigurationDraft {
            CarePanel(highlighted:true) {
                panelHeader("确认这次修改","确认后会保存新设置，随后重新准备专用程序、写入并检查连接。正在使用的设置在保存前不会更换。")
                VStack(alignment:.leading,spacing:0) {
                    ForEach(Array(m.configurationChanges.enumerated()),id:\.element.id) {index,change in
                        if index>0 {Divider()}
                        HStack(alignment:.firstTextBaseline,spacing:12) {
                            Text(change.title).font(.callout).frame(width:CareMetrics.labelWidth,alignment:.leading)
                            Text(m.clean(change.before)+"  →  "+m.clean(change.after)).font(.callout).foregroundStyle(.secondary).textSelection(.enabled).fixedSize(horizontal:false,vertical:true).frame(maxWidth:.infinity,alignment:.leading)
                        }.padding(.vertical,8)
                    }
                }
                if !m.profilePlanID.isEmpty {
                    panelNote(m.profileChanges.isEmpty ? "保存后继续准备专用程序。":"将修改："+m.profileChanges)
                    panelNote(DesktopText.closeWindowsFirst)
                }
                panelActions {
                    Button("放弃修改"){m.discardConfigurationChanges()}
                } primary:{
                    if m.profilePlanID.isEmpty {Button("查看这次改动"){m.previewChanges()}.buttonStyle(.carePrimary)}
                    else {action("保存修改，继续设置",["desktop","profile-update-apply",m.env,m.profilePlanID],write:true).buttonStyle(.carePrimary)}
                }
            }
        } else {
            CareGroup(title:"其他设置",detail:"修改后会列出具体改动；未修改的项目沿用原值") {
                CareMore("检查软件与插件") {softwareStep}
                CareDivider()
                CareMore(m.usesPrivateConnection ? "程序位置":"程序位置与外部 Clash 脚本") {journeyProgramPaths}
            }
        }
    }
    var journeyProgramPaths:some View {
        VStack(alignment:.leading,spacing:8) {
            manualPath("Claude 程序",\.binary)
            manualPath("Claude 插件文件夹",\.extensionPath,directory:true)
            manualPath("Firefox 程序",\.firefox,app:true)
            if !m.usesPrivateConnection {manualPath("CC Care 脚本",\.script)}
            panelNote("插件准备时会检查实际内容，手动选择不能跳过版本检查。全局 DNS / IPv6 不在环境设置里修改，请到“设置与帮助 › 这台 Mac”。")
        }
    }
    func manualPath(_ title:String,_ key:ReferenceWritableKeyPath<Controller,String>,directory:Bool=false,app:Bool=false)->some View {
        HStack(spacing:12) {
            Text(title).font(.callout).frame(width:CareMetrics.labelWidth,alignment:.leading)
            Text(m[keyPath:key].isEmpty ? "尚未选择":m.clean(m[keyPath:key])).font(.caption.monospaced()).foregroundStyle(m[keyPath:key].isEmpty ? Color.orange:Color.secondary).lineLimit(1).truncationMode(.middle).frame(maxWidth:.infinity,alignment:.leading).help(m[keyPath:key])
            Button("更改…"){if app {m.appBinary(key)} else {m.choose(key,directory:directory)}}.controlSize(.small).disabled(m.busy)
        }
    }

    // MARK: Step 2

    @ViewBuilder var journeyPreparationStep:some View {
        journeyPhaseRow
        journeyRouteRow
        if !m.configured || !m.softwareReady {softwareStep}
        else {
            CareGroup {
                CareStatusRow("软件",m.isContainerBackend ? "Firefox 已找到（纯容器模式无需 Mac 版 Claude 程序与预加载）":"VSCode、Firefox 和 Claude 程序都已找到",ready:true,unknown:false) {Button("重新检查"){m.run(["desktop","discover"])}.disabled(m.busy)}
                if m.isContainerBackend {
                    let s=m.strictStatus
                    let needsContainerPrep = s == nil || s?.containerReady != true || (s?.context == "embedded-vz" && s?.vz.needsRebuild == true)
                    if needsContainerPrep {
                        let r=m.strictReadiness
                        CareDivider()
                        CareItemRow(icon:r.fix == .prepare ? "shippingbox":"cpu",title:r.title,detail:r.detail,tone:r.tone == .neutral ? .neutral:.attention) {
                            switch r.fix {
                            case .prepareVZ?:
                                Button(s?.vz.needsRebuild == true ? "更新内置虚拟机…":"准备内置虚拟机…"){m.prepareEmbeddedVZ()}.buttonStyle(.carePrimarySmall).disabled(m.busy)
                            case .migrateVZ?:
                                Button("切换到内置虚拟机…"){m.migrateEnvToEmbeddedVZ()}.buttonStyle(.carePrimarySmall).disabled(m.busy)
                            case .prepare?:
                                Button(s?.imageReady == true ? "下载程序…":"准备镜像…"){m.prepareStrictImage()}.buttonStyle(.carePrimarySmall).disabled(m.busy)
                            case .recheck?:
                                Button("重新检查"){m.refreshStrictStatusInBackground(force:true)}.buttonStyle(.careQuietSmall).disabled(m.busy || m.strictChecking)
                            default:
                                EmptyView()
                            }
                        }
                        .onAppear {if m.strictStatus == nil {m.refreshStrictStatusInBackground(force:true)}}
                    }
                }
            }
        }
        journeyPreparation
    }
    var journeyPhaseRow:some View {
        let phases=m.journeyPreparationPhases,next=phases.firstIndex{!$0.1}
        return HStack(spacing:8) {
            ForEach(Array(phases.enumerated()),id:\.offset) {index,phase in
                if index>0 {Image(systemName:"chevron.right").font(.caption2.weight(.semibold)).foregroundStyle(.tertiary)}
                HStack(spacing:5) {
                    Image(systemName:phase.1 ? "checkmark.circle.fill":index==next ? "circle.inset.filled":"circle").font(.caption).foregroundStyle(phase.1 || index==next ? Color.careAccent:Color.secondary)
                    Text(phase.0).font(.caption.weight(index==next ? .semibold:.regular)).foregroundStyle(index==next ? Color.primary:Color.secondary)
                }
            }
            Spacer(minLength:0)
        }.padding(.horizontal,4).accessibilityElement(children:.combine)
    }
    var privateConnectionConfirmation:some View {
        CarePanel(highlighted:true) {
            panelHeader("保存这套连接","先预览，再保存。不会修改 Clash 订阅、TUN 或 Mac 网络设置。")
            if m.endpointDNSRequired {EndpointDNSConsent().environmentObject(m)}
            if !m.softwareReady {
                panelNote("先补齐上方缺少的软件，再预览这套连接。已经选择的订阅和节点会保留。",tone:.orange)
            } else if !m.privateNodeReady {
                ForEach(m.privateConnectionBlockers,id:\.self){panelNote($0,tone:.orange)}
                panelActions {EmptyView()} primary:{Button("返回修改节点"){m.showJourneyStep(1)}.buttonStyle(.carePrimary)}
            } else if m.privatePlanIsCurrent,let plan=m.privateConnectionPlan {
                if let endpoint=plan.endpoint {panelNote("服务器："+endpoint.domain+" → "+endpoint.address+"。预览 10 分钟内有效，保存后固定使用这个地址。")}
                VStack(alignment:.leading,spacing:5) {ForEach(plan.changes,id:\.self){Text("• "+$0).font(.callout).fixedSize(horizontal:false,vertical:true)}}
                panelNote("保存后会自动准备专用程序、写入后台设置，再启动保护并检查连接，出错会停在那一步。已保存的节点会一直使用，需要时再更换。")
                panelActions {
                    Button("重新预览"){m.previewPrivateConnection()}.disabled(m.busy || !m.endpointDNSReady)
                } primary:{
                    Button("保存并完成设置"){m.applyPrivateConnection(prepare:true)}.buttonStyle(.carePrimary).disabled(m.busy || !m.endpointDNSReady)
                }
            } else {
                panelActions {EmptyView()} primary:{Button("预览本次设置"){m.previewPrivateConnection()}.buttonStyle(.carePrimary).disabled(m.busy || !m.endpointDNSReady)}
            }
        }
    }
    @ViewBuilder var journeyPreparation:some View {
        if m.needsPrivateConnectionConfirmation {privateConnectionConfirmation}
        else if m.hasConfigurationDraft || m.pluginUpdatePending {journeyChanges}
        else if let workflow=m.activePreparation,m.hasUnfinishedPreparation {
            CarePanel(highlighted:true) {
                panelHeader("继续准备 Claude 和浏览器","从上次未完成的位置继续。文件发生变化时会停止，并提示重新检查。")
                workflowProgress(workflow)
            }
        } else if m.journeyStage=="deploy" {deploymentCard}
        else if ["reload","check","complete"].contains(m.journeyStage) {
            CarePanel {
                panelHeader("程序和配置已准备","下一步检查连接。程序更新或配置损坏时，才需要重新准备。")
                panelMore("重新准备专用程序") {
                    panelNote(DesktopText.closeWindowsFirst)
                    Button("检查并重新准备"){m.journeyInspection=nil;m.changeFlowPhase="prepare";m.save()}.disabled(m.busy)
                }
            }
        } else if !m.softwareReady || !m.nodeReady {
            CarePanel(highlighted:true) {
                panelHeader("还需要补齐设置",m.softwareReady ? "具体节点和出口国家确认后，才能准备专用程序。":"补齐上方缺少的软件后，才能准备专用程序。")
                if m.softwareReady {panelActions {EmptyView()} primary:{Button("去选择节点"){m.showJourneyStep(1)}.buttonStyle(.carePrimary)}}
            }
        } else {
            CarePanel(highlighted:true) {
                panelHeader(m.backgroundNeedsUpdate ? "CC Care 已更新，重新准备专用程序":m.dedicatedEngine ? "准备专用程序并启动保护":"设置专用 Claude 和浏览器",m.dedicatedEngine ? "一次确认后依次完成："+m.setupRunSteps.joined(separator:" → ")+"。节点、账号和设备身份保留。":"CC Care 会检查程序并创建独立设置。插件安装文件已经准备好时，会继续使用。")
                if !m.dedicatedEngine {clashSetupCard}
                panelNote("这一步不会更改 Clash 的 DNS、IPv6、TUN 协议栈或 Mac 网络设置。")
                if m.clashSetupReady {
                    panelActions {EmptyView()} primary:{
                        Button(m.dedicatedEngine ? (m.workbenchCanStop ? "重新准备并启动…":"准备并启动…"):"设置专用 Claude 和浏览器"){m.request(["desktop-setup"])}.buttonStyle(.carePrimary).disabled(!m.softwareReady || !m.nodeReady || m.proxyClientChangePending || m.pluginUpdatePending || m.busy)
                    }
                }
                panelMore("上次程序准备记录") {
                    action("读取准备记录",["desktop","workflow-list",m.env])
                    if let workflow=m.workflow {workflowProgress(workflow)}
                }
            }
        }
    }

    // MARK: Step 3

    var journeyConnectionCheck:some View {
        VStack(alignment:.leading,spacing:CareMetrics.pageSpacing-4) {
            if m.needsPluginPreparationRepair {
                CareBanner(title:"启动器已更新，需要重新准备专用程序",detail:"重新准备后再写入后台设置。不会清空账号，也不用重新选节点。") {
                    Button("重新准备专用程序"){m.reviewBackgroundUpdate()}.buttonStyle(.carePrimarySmall).disabled(m.busy)
                }
            }
            if ["software","node","edit","prepare","deploy"].contains(m.journeyStage) {
                CareBanner(title:"先完成前面的设置",detail:m.journeyDetail,tone:.active) {
                    Button("前往"){m.continueJourney()}.buttonStyle(.carePrimarySmall)
                }
            } else {
                CarePanel(highlighted:m.journeyNeedsAttention) {
                    panelHeader(m.journeyStage=="reload" ? "让 Clash 使用刚才的改动":"检查 Claude 的连接",m.journeyStage=="reload" ? m.proxyReloadInstruction:"启动这个环境的保护，检查出口节点和实际出口。")
                    CareNow {now in
                        CareStatusRow("连接",m.guardLabel(now),ready:m.backgroundFresh(now),unknown:!m.hasChecked)
                    }
                    if m.journeyStage=="reload" {
                        panelActions {
                            Button("打开 "+m.proxyClientTitle){m.openProxyClient()}
                        } primary:{
                            Button(m.proxyClient=="party" ? "我已重启内核，继续检查":"我已重新使用订阅，继续检查"){m.acknowledgeClashReload()}.buttonStyle(.carePrimary)
                        }
                    } else {
                        CareNow {now in
                            let passed=m.backgroundFresh(now) && !m.journeyNeedsAttention
                            panelActions {
                                if passed {action("重新检查连接",["desktop","ready",m.env]).disabled(!m.configured || m.hasConfigurationDraft || m.proxyClientChangePending || m.pluginUpdatePending)}
                            } primary:{
                                if passed {Button("回工作台打开项目"){navigate(.work)}.buttonStyle(.carePrimary)}
                                else {action("启动保护",["desktop","ready",m.env]).buttonStyle(.carePrimary).disabled(!m.configured || m.hasConfigurationDraft || m.proxyClientChangePending || m.pluginUpdatePending)}
                            }
                        }
                    }
                }
            }
            if m.configured {
                CareGroup(title:"其他检查",detail:"连接检查通过后，可以逐项查看；各项结果分别保留") {
                    CareNavRow(title:"出口、地区与检查",icon:"shield.lefthalf.filled",detail:"出口节点、时区语言与定位，以及专用 DNS 等检查结果"){navigate(.connection)}
                    CareDivider()
                    CareNavRow(title:"Claude 插件与浏览器",icon:"macwindow",detail:"支持的版本、浏览器检查和登录说明"){navigate(.claude)}
                }
            }
        }
    }
}

// MARK: First setup, one task per screen

/// Compact inline error details toggle used inside a failed checklist row.
private struct SetupErrorDetailToggle:View {
    let excerpt:String
    let busy:Bool
    let onExport:()->Void
    @State private var expanded=false
    var body:some View {
        VStack(alignment:.leading,spacing:6) {
            HStack(spacing:10) {
                Button {withAnimation(CareMotion.quick){expanded.toggle()}} label:{
                    HStack(spacing:4) {
                        Image(systemName:expanded ? "chevron.down":"chevron.right").font(.system(size:9,weight:.semibold))
                        Text(expanded ? "收起错误详情":"查看错误详情").font(.caption)
                    }
                }.buttonStyle(.plain).foregroundStyle(.secondary)
                if expanded {
                    Button("导出当前记录…",action:onExport).buttonStyle(.plain).font(.caption).foregroundStyle(.careAccent).disabled(busy)
                }
            }
            if expanded && !excerpt.isEmpty {
                ScrollView {
                    Text(excerpt).font(.system(.caption2,design:.monospaced)).foregroundStyle(.secondary).textSelection(.enabled).frame(maxWidth:.infinity,alignment:.leading)
                }.frame(maxHeight:92).padding(9)
                    .background(Color.black.opacity(0.03),in:RoundedRectangle(cornerRadius:8,style:.continuous))
                    .overlay(RoundedRectangle(cornerRadius:8,style:.continuous).strokeBorder(Color.careHairline,lineWidth:1))
                    .transition(.opacity)
            }
        }
    }
}

extension MainView {
    var firstSetupJourney:some View {
        let viewing=m.journeyViewedIndex,finished=m.configured && !m.journeyNeedsAttention
        let baseReady=m.containerBaseFullyReady
        // Before setup finishes only the workbench exists; afterwards return where the setup page was opened.
        let back=m.configured ? CareSection.resolve(m.journeyReturnPage,tab:""):.work
        let stepProgress:Int = {
            if viewing==1 {return 0}
            if finished && baseReady && m.isAccountLoggedIn {return 4}
            if finished && baseReady {return 3}
            if m.setupRun == .start || m.visibleSetupRun?.failed == .start || m.journeyStage == "check" {return 2}
            return 1
        }()
        return VStack(alignment:.leading,spacing:22) {
            HStack(alignment:.center) {
                backRow(back.rawValue){m.revealSetupAdvanced=false;navigate(back)}
                Spacer(minLength:12)
                if m.configured {
                    HStack(spacing:6) {
                        Circle().fill(finished && baseReady ? Color.careAccent:CareTone.active.color).frame(width:7,height:7)
                        Text(finished && baseReady ? "已就绪 · "+m.configurationTitle:"正在调整 · "+m.configurationTitle).font(.caption.weight(.medium)).foregroundStyle(.secondary)
                    }.padding(.horizontal,10).padding(.vertical,4.5).background(Color.black.opacity(0.04),in:Capsule())
                } else {
                    firstSetupProgress(stepProgress)
                }
            }
            if m.journeyStage=="recover" {
                CareBanner(title:"上次写入意外中断，需要先处理",detail:"已完成的改动有记录。先在“资料与备份”查看修改记录，决定继续或撤销，再回来继续设置。",tone:.danger) {
                    Button("查看修改记录"){jump(.recovery,tab:"修改记录")}.buttonStyle(.carePrimary)
                }.disabled(m.busy)
            } else {
                ZStack(alignment:.topLeading) {
                    if viewing==1 {
                        firstSetupNode.disabled(m.busy)
                            .id("setup-step-1")
                            .transition(.asymmetric(insertion:.opacity.combined(with:.offset(x:-14)),removal:.opacity))
                    } else {
                        firstSetupFinish(finished)
                            .id("setup-step-2")
                            .transition(.asymmetric(insertion:.opacity.combined(with:.offset(x:14)),removal:.opacity))
                    }
                }.careAnimation(CareMotion.snappy,value:viewing == 1)
            }
        }.padding(.top,2)
    }
    /// 选节点 · 准备环境 · 启动检查 · 登录使用. `current` 4 means everything including login is done.
    func firstSetupProgress(_ current:Int)->some View {
        let labels=["选节点","准备环境","启动检查","登录使用"]
        return HStack(spacing:6) {
            ForEach(Array(labels.enumerated()),id:\.offset) {index,name in
                if index>0 {
                    ZStack(alignment:.leading) {
                        Capsule().fill(Color.black.opacity(0.09))
                        Capsule().fill(Color.careAccent).scaleEffect(x:current>=index ? 1:0,y:1,anchor:.leading)
                    }.frame(width:22,height:2).careAnimation(CareMotion.gentle,value:current)
                }
                let canJumpBack = index==0 && current>0 && !m.busy && m.setupRun==nil
                let content = HStack(spacing:5) {
                    ZStack {
                        Circle().fill(index<current ? Color.careAccent.opacity(0.14):index==current ? Color.careInk:Color.black.opacity(0.06))
                        if index<current {Image(systemName:"checkmark").font(.system(size:8.5,weight:.bold)).foregroundStyle(Color.careAccent)}
                        else {Text(String(index+1)).font(.system(size:10,weight:.bold)).foregroundStyle(index==current ? Color.white:Color.secondary)}
                    }.frame(width:18,height:18)
                    Text(name).font(.caption.weight(index==current ? .semibold:.regular)).foregroundStyle(index==current ? Color.careInk:canJumpBack ? Color.careAccent:Color.secondary)
                }.careAnimation(CareMotion.gentle,value:current)
                if canJumpBack {
                    Button {m.showJourneyStep(1)} label:{content.contentShape(Rectangle())}.buttonStyle(.plain).help("返回修改节点")
                } else {
                    content
                }
            }
        }.accessibilityElement(children:.ignore).accessibilityLabel("第 \(min(current,3)+1) 步，共 4 步")
    }
    func firstSetupTitle(_ title:String,_ lead:String)->some View {
        VStack(alignment:.leading,spacing:8) {
            Text(title).font(.system(size:26,weight:.bold)).tracking(-0.5).foregroundStyle(Color.careInk).fixedSize(horizontal:false,vertical:true).contentTransition(.opacity)
            Text(lead).font(.system(size:14)).lineSpacing(2).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
        }
    }

    // Screen 1: the route. Transit, sources, country and interface all live in ClaudeNodeSelection.
    var firstSetupNode:some View {
        let readyToContinue = m.nodeReady && m.endpointDNSReady
        return VStack(alignment:.leading,spacing:18) {
            firstSetupTitle(m.configured ? "换一个出口节点":"Claude 从哪个节点出去？",m.configured ? "只改这个环境的 Claude 出口。保存前一直使用原来的节点；日常 Clash、账号和设备身份不变。":"选定后固定使用这一个节点。出口不对会暂停，不会自动换节点或直连。日常 Clash 和其他软件照常使用。")
            if m.currentEnvironment?.fresh == true && !m.configured {
                CareBanner("这是“"+m.configurationTitle+"”的新资料",detail:"创建时已生成独立设备身份，没有导入旧 Claude 登录、Firefox Cookie 或 VSCode 资料。",tone:.active)
            }
            ClaudeNodeSelection().environmentObject(m)
            HStack(alignment:.center,spacing:14) {
                if readyToContinue {
                    Label("节点、国家和网卡都已选好",systemImage:"checkmark.circle.fill").font(.callout).foregroundStyle(Color.careAccent)
                } else if m.nodeReady && !m.endpointDNSReady {
                    Label("请先勾选上方的域名解析确认，再继续下一步。",systemImage:"exclamationmark.circle.fill").font(.callout).foregroundStyle(CareTone.attention.color)
                } else {
                    journeyBlockers
                }
                Spacer(minLength:12)
                Button{firstSetupContinue()}label:{HStack(spacing:6){Text("下一步");Image(systemName:"arrow.right").font(.callout.weight(.semibold))}}
                    .buttonStyle(.carePrimaryLarge).disabled(!readyToContinue || m.busy)
            }.padding(.top,4)
            CareGroup {
                CareMore("高级选项：本地端口"+(m.configured ? "":"与兼容模式")) {
                    HStack(spacing:12) {
                        VStack(alignment:.leading,spacing:4) {
                            Text("内置代理本地入口").font(.caption.weight(.medium))
                            TextField("例如 http://127.0.0.1:17899",text:$m.upstream)
                        }
                        VStack(alignment:.leading,spacing:4) {
                            Text("后台保护端口").font(.caption.weight(.medium))
                            TextField("例如 17900",text:$m.port)
                        }.frame(width:140)
                    }
                    panelNote("默认端口已自动分配；只有碰到本机端口冲突时才需要修改。")
                    if !m.configured {
                        Divider()
                        journeyLegacyMode
                    }
                }
            }
        }
        .onAppear {if !m.configured && m.journeyInspection == nil {m.showJourneyStep(1)}}
        .onChange(of:m.env) {_,_ in if !m.configured && m.journeyInspection == nil {m.showJourneyStep(1)}}
    }
    /// Leaves the node screen. The connection preview and container base status are read here so the next screen opens ready to start.
    func firstSetupContinue() {
        guard m.nodeReady,m.endpointDNSReady,!m.busy else{return}
        m.showJourneyStep(2)
        if m.isContainerBackend && m.strictStatus == nil {m.refreshStrictStatusInBackground(force:true)}
        if !m.discoveryComplete {m.run(["desktop","discover"])}
        else if m.softwareReady && m.needsPrivateConnectionConfirmation && !m.privatePlanIsCurrent {m.previewPrivateConnection()}
    }

    // Screen 2: single unified checklist combining software check, shared Apple VM / Linux Claude base,
    // connection save, browser & guard prep, and final login handoff.
    func firstSetupFinish(_ finished:Bool)->some View {
        let softwareOK=m.discoveryComplete && m.softwareReady
        let baseReady=m.containerBaseFullyReady
        let allFinished=finished && baseReady
        let record=m.visibleSetupRun
        let running=m.busy || m.setupRun != nil || setupStartPending
        let items:[CareChecklistItem]
        if let record,!(record.finished && allFinished) {
            items=(m.configured ? []:[CareChecklistItem(id:"software",title:"需要的软件",detail:m.isContainerBackend ? "Firefox 已就绪（纯容器模式无需 Mac 版 Claude 程序与预加载）":"VSCode、Firefox 和 Claude 程序都已找到",state:.done)])+setupRunItems(record)
        } else {
            let phases=m.journeyPreparationPhases
            let saved=phases.first?.1 ?? false,prepared=phases.count>1 && phases[1].1,written=phases.count>2 && phases[2].1
            let softwareDetail:String = {
                if softwareOK {return m.isContainerBackend ? "Firefox 已就绪（纯容器模式无需 Mac 版 Claude 程序与预加载）":"VSCode、Firefox 和 Claude 程序都已找到"}
                if !m.pluginInstallProgress.isEmpty {return m.pluginInstallProgress}
                let missing=m.requiredSoftware.filter{!$0.ready}.map(\.title)
                if !missing.isEmpty {return "还缺少："+missing.joined(separator:"、")}
                return m.isContainerBackend ? "检查登录用 Firefox（纯容器模式无需 Mac 版 Claude 插件）":"检查 VSCode、Firefox 和配套 Claude 插件"
            }()
            let containerDetail:String = {
                guard let s=m.strictStatus else {return m.strictChecking ? "正在检查本机内置 Apple 虚拟机与 Linux 版 Claude 状态…":"将检查本机内置 Apple 虚拟机与 Linux 版 Claude"}
                if baseReady {return "已共用本机底座（\(s.runtimeTitle) · Claude Code \(s.claudeVersion)），跳过下载"}
                if m.legacyBoundWithUnverifiedSessions {return "\(s.runtimeTitle) 中有未核对的旧会话，需先打开核对或停止"}
                let boundLegacy = !s.available && !s.context.isEmpty && s.context != "embedded-vz"
                if boundLegacy && s.vz.supported && s.vz.migrationReady {return "内置 Apple 虚拟机已就绪，可直接一键切换"}
                if m.strictNeedsVZStep && m.strictNeedsImageStep {
                    return s.vz.needsRebuild ? "内置 Apple 虚拟机有组件更新（约 2 分钟），并核对 Linux 版 Claude":"首次全机准备：内置 Apple 虚拟机（约 230 MB）+ Linux 版 Claude（约 200 MB）"
                }
                if m.strictNeedsVZStep {return s.vz.baseImageReady ? "Debian 13 镜像已就绪，点击即可初始化内置 Apple 虚拟机":"首次全机准备：下载官方 Debian 13 镜像（约 230 MB，支持断点续传）"}
                if m.strictNeedsImageStep {return s.imageReady ? "系统镜像已就绪，还需下载 Linux 版 Claude（约 200 MB，SHA-256 校验）":"核对隔离系统镜像与 Linux 版 Claude（约 200 MB）"}
                return s.reason.isEmpty ? "当前 Mac 暂不支持内置 Apple 虚拟机":s.reason
            }()
            var rows:[(String,String,String,Bool)]=[
                ("software","需要的软件",softwareDetail,softwareOK)
            ]
            if m.isContainerBackend {
                rows.append(("container","全机隔离底座（准备一次）",containerDetail,baseReady))
            }
            rows += [
                ("save","保存这套连接","节点、出口国家和网卡",softwareOK && saved),
                ("prepare",m.isContainerBackend ? "准备浏览器与保护":"准备专用程序",prepared && !written ? "已准备，接着写入后台设置":(m.isContainerBackend ? "专用 Firefox 与隔离容器启动器":"专用 Claude、插件和 Firefox"),softwareOK && saved && prepared),
                ("deploy","写入后台设置","启动器和后台保护的设置",softwareOK && saved && written),
                ("start","启动保护并检查连接","检查实际出口是否和选的一致",finished)
            ]
            rows = rows.filter { row in
                if m.configured && row.0 == "software" {return false}
                if m.configured && row.0 == "container" && baseReady {return false}
                return true
            }
            let current=allFinished ? nil:rows.firstIndex{!$0.3}
            let failure = !running && !allFinished && (m.failed || !m.preparationFailureText.isEmpty)
            items=rows.enumerated().map {index,row in
                let isSoftwareRow = row.0 == "software"
                let isContainerRow = row.0 == "container"
                let state:CareStepState = {
                    if row.3 || allFinished {return .done}
                    if isContainerRow && running && !m.strictBuildProgress.isEmpty {return .running}
                    if isContainerRow && m.legacyBoundWithUnverifiedSessions {return .failed}
                    if isContainerRow && !baseReady && finished {return .waiting}
                    if index != current {return .waiting}
                    if isSoftwareRow && !softwareOK && !running {return m.discoveryComplete ? .failed:.waiting}
                    if isContainerRow && !running {return .waiting}
                    if failure {return .failed}
                    return running ? .running : .waiting
                }()
                let reason=m.preparationFailureText.isEmpty ? m.progress:m.preparationFailureText
                let detail:String = {
                    if isContainerRow && state == .running && !m.strictBuildProgress.isEmpty {return m.strictBuildProgress}
                    if state == .running && !m.progress.isEmpty {return m.progress}
                    if state == .failed && !isSoftwareRow && !isContainerRow && !reason.isEmpty {return reason}
                    return row.2
                }()
                return .init(id:row.0,title:row.1,detail:detail,state:state)
            }
        }
        let stopped=items.first{$0.state == .failed}
        let (title,lead)=firstSetupHeading(finished:finished,baseReady:baseReady,running:running,stopped:stopped)
        let hasTransit = m.connectionDraft.transit != nil
        return VStack(alignment:.leading,spacing:18) {
            firstSetupTitle(title,lead)
            CareNow {now in
                let routeState:CareRouteState = finished ? .live : m.routeState(now,hasTransit:hasTransit)
                HStack(spacing:12) {
                    CareRouteLine(hops:firstSetupHops,state:routeState,emphasis:firstSetupHops.count-2,onSelectHop:running ? nil:{hop in
                        if hop==0 && m.dedicatedEngine {jump(.connection,tab:"来源与网卡")}
                        else if hop>0 && hop<firstSetupHops.count-1 {m.showJourneyStep(1)}
                    })
                    Spacer(minLength:8)
                    if !finished {Button(m.configured ? "换节点":"修改节点"){m.showJourneyStep(1)}.buttonStyle(.plain).foregroundStyle(Color.careAccent).font(.callout).disabled(running)}
                }
            }
            CareChecklist(items:items,activeProgress:m.strictBuildFraction ?? m.pluginInstallFraction) {item in
                if item.id=="software" && !softwareOK {
                    firstSetupSoftwareAccessory
                } else if item.id=="container" && !baseReady {
                    firstSetupContainerAccessory(finished:finished,running:running)
                } else if let record {
                    if (item.id=="vzPrepare" || item.id=="strictPrepare") && item.state == .running && !m.strictBuildProgress.isEmpty {
                        CareDownloadProgressBar(title:m.strictBuildProgress,fraction:m.strictBuildFraction,active:m.busy)
                            .padding(.top,4)
                    } else {
                        setupRunFix(record,item)
                    }
                } else if item.state == .failed {
                    SetupErrorDetailToggle(excerpt:m.lastErrorExcerpt,busy:m.busy,onExport:{m.export()})
                }
            }
            firstSetupAction(finished:finished,baseReady:baseReady,running:running,softwareOK:softwareOK).careAnimation(CareMotion.gentle,value:running)
            firstSetupAdvancedDrawer(running:running)
        }.onAppear {
            if m.isContainerBackend && m.strictStatus == nil {m.refreshStrictStatusInBackground(force:true)}
            if finished && m.currentAccountStatus == nil {m.refreshAccountInBackground(force:true)}
        }
    }
    /// Inline controls inside the unified "全机隔离底座" checklist row for slow-network local imports,
    /// legacy runtime handoff, or finishing missing container prep after protection started.
    @ViewBuilder func firstSetupContainerAccessory(finished:Bool,running:Bool)->some View {
        let s=m.strictStatus
        let vz=s?.vz ?? .empty
        let boundLegacy = s.map{!$0.available && !$0.context.isEmpty && $0.context != "embedded-vz"} ?? false
        VStack(alignment:.leading,spacing:8) {
            if !m.strictBuildProgress.isEmpty && running {
                CareDownloadProgressBar(title:m.strictBuildProgress,fraction:m.strictBuildFraction,active:m.busy)
            } else if s == nil {
                HStack(spacing:8) {
                    if m.strictChecking {CareSpinner(color:.careAccent,lineWidth:1.6).frame(width:12,height:12)}
                    Button("重新检查底座"){m.refreshStrictStatusInBackground(force:true)}.buttonStyle(.careQuietSmall).disabled(m.busy || m.strictChecking)
                }
            } else if m.legacyBoundWithUnverifiedSessions {
                Button("重新检查"){m.refreshStrictStatusInBackground(force:true)}.buttonStyle(.carePrimarySmall).disabled(m.busy || m.strictChecking)
            } else if boundLegacy && vz.supported && vz.migrationReady {
                Button("一键切换到内置虚拟机…"){m.migrateEnvToEmbeddedVZ()}.buttonStyle(.carePrimarySmall).disabled(m.busy)
            } else {
                CareFlow(spacing:8) {
                    if finished {
                        if m.strictNeedsVZStep {
                            Button(vz.needsRebuild ? "更新内置虚拟机…":"准备内置虚拟机…"){m.prepareEmbeddedVZ()}.buttonStyle(.carePrimarySmall).disabled(m.busy)
                        } else if m.strictNeedsImageStep {
                            Button(s?.imageReady == true ? "下载 Linux 版 Claude…":"准备镜像与程序…"){m.prepareStrictImage()}.buttonStyle(.carePrimarySmall).disabled(m.busy)
                        }
                    }
                    if vz.supported && vz.available && m.strictNeedsVZStep {
                        Button("网速慢？导入本地镜像…"){m.importEmbeddedVZImage()}.buttonStyle(.plain).font(.caption).foregroundStyle(Color.careAccent).disabled(m.busy)
                    }
                    if s?.available == true && s?.claudeBinaryReady != true {
                        Button("网速慢？从文件导入 Claude…"){m.importContainerClaude()}.buttonStyle(.plain).font(.caption).foregroundStyle(Color.careAccent).disabled(m.busy)
                    }
                    if !finished && !(vz.supported && vz.available) && s?.available != true {
                        Button("重新检查"){m.refreshStrictStatusInBackground(force:true)}.buttonStyle(.careQuietSmall).disabled(m.busy || m.strictChecking)
                    }
                }
            }
        }.padding(.top,2)
    }
    /// Inline fixes fused into the "需要的软件" checklist row when software or plugin is missing.
    var firstSetupSoftwareAccessory:some View {
        let report=m.managedExtension
        let missingItems=m.requiredSoftware.filter{!$0.ready}
        return VStack(alignment:.leading,spacing:10) {
            if !m.discoveryComplete {
                HStack(spacing:8) {
                    Button("检查本机软件"){m.run(["desktop","discover"])}.buttonStyle(.carePrimary).disabled(m.busy)
                    Text("只读取安装位置，不修改任何东西。").font(.caption).foregroundStyle(.secondary)
                }
            } else {
                ForEach(missingItems) {item in
                    HStack(spacing:10) {
                        Image(systemName:"exclamationmark.circle.fill").font(.caption).foregroundStyle(.orange)
                        VStack(alignment:.leading,spacing:2) {
                            Text(item.title).font(.callout.weight(.medium))
                            Text(item.detail).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
                        }
                        Spacer(minLength:8)
                        if item.id=="plugin" {
                            Button(m.pluginInstallFailed ? "重试下载":report?.ready==true ? "选用这套程序":"下载配套程序") {m.prepareManagedExtension()}
                                .buttonStyle(.carePrimary).disabled(m.busy)
                        } else {
                            softwareFix(item).buttonStyle(.careQuiet)
                        }
                    }
                }
                if !m.pluginInstallProgress.isEmpty && m.busy {
                    Text(m.pluginInstallProgress).font(.caption).foregroundStyle(Color.careAccent)
                }
                HStack(spacing:10) {
                    Button("重新检查软件"){m.run(["desktop","discover"])}.buttonStyle(.careQuiet).disabled(m.busy)
                    Button("手动选择软件位置"){withAnimation(CareMotion.snappy){m.revealSetupAdvanced=true}}.buttonStyle(.plain).font(.caption).foregroundStyle(Color.careAccent)
                }.padding(.top,2)
            }
        }.padding(.top,4)
    }
    /// Always-available progressive disclosure drawer for software paths, manual controls & diagnostics.
    func firstSetupAdvancedDrawer(running:Bool)->some View {
        CareGroup {
            CareMore("高级与排查：本机软件路径、手动步骤与排查报告",isExpanded:$m.revealSetupAdvanced) {
                softwareStep
                if m.configured && !running {
                    Divider()
                    VStack(alignment:.leading,spacing:8) {
                        Text("手动控制与准备记录").font(.callout.weight(.semibold))
                        CareFlow(spacing:8) {
                            if m.workbenchCanStop {Button("停止保护…"){m.requestProtectionStop()}.buttonStyle(.careQuiet)}
                            Button("读取准备记录"){m.run(["desktop","workflow-list",m.env])}.buttonStyle(.careQuiet)
                            Button("生成排查报告"){m.run(["desktop","diagnostic",m.env])}.buttonStyle(.careQuiet)
                            Button("导出报告…"){m.export()}.buttonStyle(.careQuiet)
                        }.disabled(m.busy)
                        if let workflow=m.workflow,m.hasUnfinishedPreparation {
                            workflowProgress(workflow).padding(.top,4)
                        }
                    }
                }
            }
        }.id("setup-advanced-drawer").disabled(running)
    }
    func firstSetupHeading(finished:Bool,baseReady:Bool,running:Bool,stopped:CareChecklistItem?)->(String,String) {
        if finished && !baseReady {
            return ("保护已启动，还差准备隔离底座","实际出口已检查通过。补齐上方的内置 Apple 虚拟机与 Linux 版 Claude 后，就能在隔离容器里登录和使用。")
        }
        if finished {
            if !m.isAccountLoggedIn && (m.journeyIsFirst || m.isAccountSignedOut) {
                return ("保护已启动，最后一步：登录 Claude",m.isContainerBackend ? "实际出口已检查通过。在隔离容器里登录一次，终端、Orca、Cindy 和专用 VSCode 共用这份登录；授权页只在本环境的专用 Firefox 打开。":"实际出口已检查通过。登录一次后，终端和专用 VSCode 共用这份登录；授权页只在本环境的专用 Firefox 打开。")
            }
            if m.isAccountLoggedIn {
                return ("一切就绪，可以开始使用了","保护运行中，当前账号：\(m.accountDisplay)。选择你习惯的入口，或回到工作台管理项目。")
            }
            return ("保护已重新启动","实际出口已检查。可以回工作台继续打开项目或接入 Orca / 网页版。")
        }
        if running {return ("正在完成设置","每一步完成后自动继续。专用 VSCode 或 Firefox 没退出、或出错时会停下，不会替你关闭窗口。")}
        if let stopped {return ("停在："+stopped.title,"已完成的步骤会保留。处理下面标出的问题后，从这一步继续。")}
        if m.journeyIsFirst {
            if m.isContainerBackend && m.firstSetupNeedsContainerBase {
                return ("准备好了，一键完成","点一次开始，CC Care 依次准备全机隔离底座、保存节点并启动保护。不修改日常 Clash、TUN 或 Mac 网络设置。")
            }
            return ("准备好了，一次完成","点一次开始，CC Care 依次完成下面几件事。不修改 Clash 订阅、TUN 或 Mac 的网络设置。")
        }
        if m.backgroundNeedsUpdate && m.journeyStage=="prepare" {return ("CC Care 已更新，重新启动保护","保护还在用旧程序。确认一次，CC Care 依次重新准备、写入并启动；节点、账号和设备身份保留。")}
        return (m.journeyTitle,m.journeyDetail)
    }
    var firstSetupHops:[String] {
        let exit=m.node.isEmpty ? "尚未选择节点":m.node+(m.country.isEmpty ? "":" · "+m.country.uppercased())
        return ["本机"]+(m.connectionDraft.transit.map{[$0.name]} ?? [])+[exit,"Claude"]
    }
    @ViewBuilder func firstSetupAction(finished:Bool,baseReady:Bool,running:Bool,softwareOK:Bool)->some View {
        if finished && !baseReady {
            HStack(spacing:10) {
                if m.strictNeedsVZStep {
                    Button(m.strictStatus?.vz.needsRebuild == true ? "更新内置虚拟机…":"准备内置虚拟机…"){m.prepareEmbeddedVZ()}.buttonStyle(.carePrimaryLarge)
                } else if m.strictNeedsImageStep {
                    Button(m.strictStatus?.imageReady == true ? "下载 Linux 版 Claude…":"准备镜像与程序…"){m.prepareStrictImage()}.buttonStyle(.carePrimaryLarge)
                }
                Button("先回工作台"){m.revealSetupAdvanced=false;navigate(.work)}.buttonStyle(.careQuietLarge)
                Spacer(minLength:0)
            }.disabled(m.busy).transition(.opacity.combined(with:.offset(y:6)))
        } else if finished {
            if !m.isAccountLoggedIn && (m.journeyIsFirst || m.isAccountSignedOut) {
                HStack(spacing:10) {
                    Button{m.requestAccountLoginTerminal()}label:{Label("登录 Claude…",systemImage:"terminal")}.buttonStyle(.carePrimaryLarge)
                    Button("稍后进入工作台"){m.revealSetupAdvanced=false;navigate(.work)}.buttonStyle(.careQuietLarge)
                    Button("刷新登录状态"){m.inspectAccount()}.buttonStyle(.plain).font(.callout).foregroundStyle(Color.careAccent)
                    Spacer(minLength:0)
                }.disabled(m.busy).transition(.opacity.combined(with:.offset(y:6)))
            } else {
                HStack(spacing:10) {
                    Button{m.revealSetupAdvanced=false;navigate(.work)}label:{HStack(spacing:6){Text("进入工作台");Image(systemName:"arrow.right").font(.callout.weight(.semibold))}}.buttonStyle(.carePrimaryLarge)
                    if m.isContainerBackend && !m.currentEnvironmentArchived {
                        Button{m.openOrcaSetup()}label:{Label("接入 Orca…",systemImage:"arrow.up.forward.app")}.buttonStyle(.careQuietLarge)
                    }
                    if m.browserWebCanLaunch {
                        Button{m.openClaudeWeb()}label:{Label("Claude 网页版",systemImage:"globe")}.buttonStyle(.careQuietLarge)
                    }
                    Spacer(minLength:0)
                }.disabled(m.busy).transition(.opacity.combined(with:.offset(y:6)))
            }
        } else if running {
            setupRunControls
        } else if m.visibleSetupRun?.failed != nil {
            // The fix sits on the stopped row; here only the quiet dismiss action.
            HStack {Spacer();Button("收起此次记录"){withAnimation(CareMotion.snappy){m.dismissSetupRun()}}.buttonStyle(.careQuiet)}
        } else if !softwareOK {
            // Software fixes are already fused inside Row 1 of CareChecklist above.
            EmptyView()
        } else if m.needsPrivateConnectionConfirmation {
            let waitingContainerCheck = !m.configured && m.isContainerBackend && m.strictStatus == nil && m.strictChecking
            VStack(alignment:.leading,spacing:12) {
                if m.endpointDNSRequired && !m.endpointDNSReady {EndpointDNSConsent().environmentObject(m)}
                if !m.privateNodeReady {
                    ForEach(m.privateConnectionBlockers,id:\.self){panelNote($0,tone:.orange)}
                    HStack {Spacer();Button("返回修改节点"){m.showJourneyStep(1)}.buttonStyle(.carePrimaryLarge)}
                } else {
                    if m.privatePlanIsCurrent,let plan=m.privateConnectionPlan {
                        CareGroup {
                            CareMore("将要改动什么？") {
                                if let endpoint=plan.endpoint {panelNote("服务器："+endpoint.domain+" → "+endpoint.address+"。预览 10 分钟内有效，保存后固定使用这个地址。")}
                                ForEach(plan.changes,id:\.self){Text("• "+$0).font(.callout).fixedSize(horizontal:false,vertical:true)}
                                panelNote("只写入这个环境的私有目录和后台保护设置。已保存的节点会一直使用，需要时再更换。")
                            }
                        }
                    }
                    HStack(spacing:14) {
                        let helperText:String = {
                            if !m.endpointDNSReady {return "请先勾选上方的域名解析确认。"}
                            if waitingContainerCheck {return "正在检查本机隔离底座状态…"}
                            if m.configured {return "开始前会请你确认一次。"}
                            if m.isContainerBackend && m.firstSetupNeedsContainerBase {return "全机首次下载约 430 MB（内置虚拟机 + Linux 版 Claude），可随时停止；不改日常 Clash。"}
                            return "依次保存连接、配置专用 Firefox 并启动保护；不改日常 Clash。"
                        }()
                        Text(helperText).font(.callout).foregroundStyle(!m.endpointDNSReady ? CareTone.attention.color:.secondary).fixedSize(horizontal:false,vertical:true)
                        Spacer(minLength:8)
                        if m.hasConfigurationDraft {Button("放弃修改"){m.discardConfigurationChanges()}.buttonStyle(.careQuietLarge)}
                        Button{startSaveAndRestart()}label:{Text(m.configured ? "保存并重新启动…":(waitingContainerCheck ? "正在检查底座…":m.firstSetupNeedsContainerBase ? "一键准备并启动":"开始设置并启动"))}.buttonStyle(.carePrimaryLarge).disabled(!m.endpointDNSReady || waitingContainerCheck)
                    }
                }
            }.disabled(m.busy)
        } else if m.dedicatedEngine && m.journeyStage=="prepare" && !m.hasUnfinishedPreparation && !m.hasConfigurationDraft && !m.pluginUpdatePending {
            // An update or a manual redo: the same one confirmed run.
            HStack(spacing:14) {
                Text(m.workbenchCanStop ? DesktopText.runKeepsClaudeTasks:"开始前会请你确认一次。账号、节点和设备身份保留。").font(.callout).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
                Spacer(minLength:8)
                Button(m.backgroundNeedsUpdate ? "更新并重新启动…":m.workbenchCanStop ? "重新准备并启动…":"准备并启动…"){m.request(m.backgroundNeedsUpdate ? ["desktop-update"]:["desktop-setup"])}.buttonStyle(.carePrimaryLarge)
            }.disabled(m.busy)
        } else if m.dedicatedEngine && ["deploy","check"].contains(m.journeyStage) && !m.hasUnfinishedPreparation && !m.hasConfigurationDraft {
            // Keep the clean checklist aesthetic for pending write or check states too.
            HStack(spacing:14) {
                Text(m.journeyStage=="deploy" ? "程序已准备，下一步写入后台设置并启动保护。":"配置已写入，点右侧启动保护并检查实际出口。").font(.callout).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
                Spacer(minLength:8)
                if m.journeyStage=="deploy" {
                    Button("写入并启动…"){m.request(["desktop-setup"])}.buttonStyle(.carePrimaryLarge)
                } else {
                    Button("启动保护并检查"){m.run(["desktop","ready",m.env])}.buttonStyle(.carePrimaryLarge).disabled(!m.protectionCanStart)
                }
            }.disabled(m.busy)
        } else {
            // Unfinished workflow repair or plugin draft review keeps the focused repair card.
            VStack(alignment:.leading,spacing:CareMetrics.pageSpacing-4) {
                journeyStatusBanner(2)
                if ["reload","check","complete"].contains(m.journeyStage) && !m.hasUnfinishedPreparation {journeyConnectionCheck} else {journeyPreparation}
            }.disabled(m.busy)
        }
    }
}

// MARK: One confirmed run, as a checklist

extension MainView {
    /// Starts the save-and-restart run. Brand-new first setup runs directly as one unified track
    /// (the checklist page itself is the transparent preview); modifying an existing environment asks once.
    func startSaveAndRestart() {
        guard !m.busy,m.privateNodeReady,m.endpointDNSReady else{return}
        if m.privatePlanIsCurrent {
            if !m.configured {m.saveAndRestart(includeContainerBase:true)}
            else {m.request(["desktop-save-restart"])}
        } else {
            setupStartPending=true;m.previewPrivateConnection()
        }
    }
    /// Called when a command ends: a preview read for “保存并重新启动…” or first setup then starts.
    func continueSaveAndRestart() {
        guard !m.busy,setupStartPending else{return}
        setupStartPending=false
        if !m.failed,m.privatePlanIsCurrent {
            if !m.configured {m.saveAndRestart(includeContainerBase:true)}
            else {m.request(["desktop-save-restart"])}
        }
    }
    func setupRunText(_ step:SetupRun)->(String,String) {
        switch step {
        case .vzPrepare:return ("准备内置 Apple 虚拟机","下载并初始化官方 Debian 13 镜像（约 230 MB，全机共用一次）")
        case .strictPrepare:return ("准备隔离镜像与 Linux 版 Claude","核对隔离镜像并下载官方 Linux 版 Claude（约 200 MB，SHA-256 校验）")
        case .stop:return ("停止保护","断开这个环境的 Claude 连接；账号、节点和工作资料保留")
        case .save:
            switch m.setupRunSaveKind {
            case .transitRefresh:return ("刷新中转入口","只更新两跳的第一跳中转地址，最终出口 VPS 保持不变")
            case .devAcceleration:return ("保存开发下载加速","更新受控公开代码／包仓库加速白名单")
            case .backend:return ("改为隔离容器","之后新打开的终端、Cindy 和 VSCode 面板都进容器")
            case .privateConnection:return ("保存这套连接","节点、出口国家和网卡")
            }
        case .prepare:
            return m.isContainerBackend
                ? ("准备浏览器与保护","专用 Firefox 与隔离容器启动器；文件有变化时会停下")
                : ("准备专用程序","专用 Claude、插件和 Firefox；文件有变化时会停下")
        case .deploy:return ("写入后台设置","启动器和后台保护的设置")
        case .start:return ("启动保护并检查连接","检查实际出口是否和选的一致")
        }
    }
    func setupRunItems(_ record:SetupRunRecord)->[CareChecklistItem] {
        let current=m.setupRun ?? record.failed
        let at=current.flatMap{record.steps.firstIndex(of:$0)}
        let reason=m.preparationFailureText.isEmpty ? m.progress:m.preparationFailureText
        return record.steps.enumerated().map {index,step in
            let state:CareStepState=record.finished ? .done:at.map{index<$0 ? .done:index==$0 ? (m.setupRun != nil ? .running:.failed):.waiting} ?? .waiting
            let text=setupRunText(step)
            let runningDetail:String = {
                if (step == .vzPrepare || step == .strictPrepare),!m.strictBuildProgress.isEmpty {return m.strictBuildProgress}
                return !m.progress.isEmpty ? m.progress:text.1
            }()
            return .init(id:"\(step)",title:text.0,detail:state == .running ? runningDetail:state == .failed && !reason.isEmpty ? reason:text.1,state:state)
        }
    }
    var setupRunHeadline:String {
        guard let record=m.visibleSetupRun else{return ""}
        if record.finished {return "保护已重新启动"}
        if m.setupRun != nil {return "正在重新准备并启动"}
        let step=record.failed.map{setupRunText($0).0} ?? ""
        return step.isEmpty ? "自动设置已停下":"停在："+step
    }
    /// Context-aware inline fixes for the row where the run stopped, plus expandable raw error excerpt.
    @ViewBuilder func setupRunFix(_ record:SetupRunRecord,_ item:CareChecklistItem)->some View {
        if item.state == .failed,let step=record.failed {
            let kind=m.setupFailureKind
            VStack(alignment:.leading,spacing:8) {
                CareFlow(spacing:8) {
                    switch step {
                    case .vzPrepare:
                        Button("重试准备"){startSaveAndRestart()}.buttonStyle(.carePrimary)
                        Button("导入本地镜像…"){m.importEmbeddedVZImage()}.buttonStyle(.careQuiet)
                    case .strictPrepare:
                        Button("重试准备"){startSaveAndRestart()}.buttonStyle(.carePrimary)
                        Button("从文件导入 Claude…"){m.importContainerClaude()}.buttonStyle(.careQuiet)
                    case .start:
                        switch kind {
                        case .certificate:
                            Button("证书诊断…"){m.request(["desktop","tls-diagnose",m.env])}.buttonStyle(.careQuiet)
                            Button("信任此节点…"){m.request(["desktop","node-certificate-trust",m.env])}.buttonStyle(.carePrimary)
                            Button("重新检查连接"){m.run(["desktop","ready",m.env])}.buttonStyle(.careQuiet).disabled(!m.protectionCanStart)
                        case .interfaceIssue:
                            Button("更换出口网卡"){jump(.connection,tab:"来源与网卡")}.buttonStyle(.carePrimary)
                            Button("重新检查连接"){m.run(["desktop","ready",m.env])}.buttonStyle(.careQuiet).disabled(!m.protectionCanStart)
                        case .outerUnreachable(let isTransit):
                            Button(isTransit ? "更换中转节点":"更换出口节点"){openRouteEditor(isTransit ? .transit:.exit)}.buttonStyle(.carePrimary)
                            Button("检查来源与网卡"){jump(.connection,tab:"来源与网卡")}.buttonStyle(.careQuiet)
                            Button("重新检查连接"){m.run(["desktop","ready",m.env])}.buttonStyle(.careQuiet).disabled(!m.protectionCanStart)
                        default:
                            if case .windowsOpen(let hasBrowser,_,let hasContainers)=kind {
                                if hasContainers {Button("停止隔离容器…"){m.stopStrict()}.buttonStyle(.careQuiet)}
                                if hasBrowser {Button("退出专用 Firefox…"){m.request(["desktop","browser-close",m.env])}.buttonStyle(.careQuiet)}
                            }
                            Button("重新检查连接"){m.run(["desktop","ready",m.env])}.buttonStyle(.carePrimary).disabled(!m.protectionCanStart)
                            Button("查看原因"){navigate(.connection)}.buttonStyle(.careQuiet)
                        }
                    case .save:
                        if m.setupRunSaveKind == .privateConnection {
                            if case .windowsOpen(let hasBrowser,let guardLoaded,let hasContainers)=kind {
                                if guardLoaded {Button("停止保护…"){m.requestProtectionStop()}.buttonStyle(.careQuiet)}
                                if hasContainers {Button("停止隔离容器…"){m.stopStrict()}.buttonStyle(.careQuiet)}
                                if hasBrowser {Button("退出专用 Firefox…"){m.request(["desktop","browser-close",m.env])}.buttonStyle(.careQuiet)}
                            }
                            Button("回到节点"){openRouteEditor(.exit)}.buttonStyle(.carePrimary)
                        } else {
                            if case .windowsOpen(let hasBrowser,let guardLoaded,let hasContainers)=kind {
                                if guardLoaded {Button("停止保护…"){m.requestProtectionStop()}.buttonStyle(.careQuiet)}
                                if hasContainers {Button("停止隔离容器…"){m.stopStrict()}.buttonStyle(.careQuiet)}
                                if hasBrowser {Button("退出专用 Firefox…"){m.request(["desktop","browser-close",m.env])}.buttonStyle(.careQuiet)}
                            }
                            if m.setupRunSaveKind == .transitRefresh {
                                Button("更换中转节点"){openRouteEditor(.transit)}.buttonStyle(.carePrimary)
                                Button("重新尝试…"){m.request(["desktop-transit-refresh"])}.buttonStyle(.careQuiet)
                            } else {
                                Button("重新尝试…"){if m.setupRunSaveKind == .backend {m.openBackendMigration()} else {m.request(["desktop-dev-accel-save"])}}.buttonStyle(.carePrimary)
                            }
                        }
                    case .prepare where m.canRetryPreparation:
                        if case .windowsOpen(let hasBrowser,let guardLoaded,let hasContainers)=kind {
                            if guardLoaded {Button("停止保护…"){m.requestProtectionStop()}.buttonStyle(.careQuiet)}
                            if hasContainers {Button("停止隔离容器…"){m.stopStrict()}.buttonStyle(.careQuiet)}
                            if hasBrowser {Button("退出专用 Firefox…"){m.request(["desktop","browser-close",m.env])}.buttonStyle(.careQuiet)}
                        }
                        Button("重新检查并继续"){m.retryPreparation()}.buttonStyle(.carePrimary)
                    default:
                        if case .windowsOpen(let hasBrowser,let guardLoaded,let hasContainers)=kind {
                            if guardLoaded {Button("停止保护…"){m.requestProtectionStop()}.buttonStyle(.careQuiet)}
                            if hasContainers {Button("停止隔离容器…"){m.stopStrict()}.buttonStyle(.careQuiet)}
                            if hasBrowser {Button("退出专用 Firefox…"){m.request(["desktop","browser-close",m.env])}.buttonStyle(.careQuiet)}
                        } else if case .softwareMissing=kind {
                            Button("检查本机软件与路径"){m.openSetupJourney(revealAdvanced:true);m.showJourneyStep(2)}.buttonStyle(.careQuiet)
                        }
                        Button("重新尝试…"){m.request(m.backgroundNeedsUpdate ? ["desktop-update"]:["desktop-setup"])}.buttonStyle(.carePrimary).disabled(m.hasConfigurationDraft)
                    }
                }.disabled(m.busy).padding(.top,2)
                SetupErrorDetailToggle(excerpt:m.lastErrorExcerpt,busy:m.busy,onExport:{m.export()})
            }.transition(.opacity)
        }
    }
    /// While a run is going: where it is safe to leave, and how to stop it.
    var setupRunControls:some View {
        HStack(spacing:12) {
            Text("可以离开这个页面，进度会保留。不会替你关闭窗口。").font(.callout).foregroundStyle(.secondary)
            Spacer(minLength:8)
            Button(m.busy ? (m.cancellable ? "停止":"本步完成后停止"):"不再自动继续"){setupStartPending=false;if m.busy {m.cancel()} else {m.setupRun=nil}}.buttonStyle(.careQuiet)
        }
    }
}

/// The stepper sits in the same box as a section, without a title.
private struct JourneyBox:ViewModifier {
    func body(content:Content)->some View {
        content.frame(maxWidth:.infinity,alignment:.leading)
            .background(Color(nsColor:.controlBackgroundColor),in:RoundedRectangle(cornerRadius:CareMetrics.sectionRadius))
            .overlay(RoundedRectangle(cornerRadius:CareMetrics.sectionRadius).stroke(Color.primary.opacity(0.08),lineWidth:1))
    }
}
