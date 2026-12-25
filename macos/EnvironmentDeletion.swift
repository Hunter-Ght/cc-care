import SwiftUI

struct EnvironmentDeletionPreview:Decodable,Identifiable {
    struct External:Decodable {let path:String;let action:String}
    struct Credentials:Decodable {let state:String;let present:Int;let label:String}
    let id:String,environment:String,label:String
    let files:Int;let bytes:Int64;let resuming:Bool
    let categories:[String],preserves:[String],external:[External]
    let requiresClashReload:Bool
    let credentials:Credentials?
}
extension Controller {
    func previewEnvironmentDeletion(_ name:String) {
        guard !busy else{return};environmentDeletion=nil
        run(["desktop","environment-delete-plan",name])
    }
    func applyEnvironmentDeletion() {
        guard !busy,let preview=environmentDeletion,
              let data=try? JSONSerialization.data(withJSONObject:["environment":preview.environment,"id":preview.id,"confirmation":preview.label]),let input=String(data:data,encoding:.utf8) else{return}
        environmentDeletion=nil
        run(["desktop","environment-delete-apply",input])
    }
    func finishEnvironmentDeletion(_ name:String) {
        environmentDeletion=nil;pending=nil;queue=[];lastArgs=[]
        for key in ["cac.forms.v2","cac.projects.v1","cac.pluginDrafts.v1","cac.setupLocations.v1","cac.changeFlows.v1","cccare.connectionDrafts.v1","cccare.nodeImportKinds.v1"] {
            var values=defaults.dictionary(forKey:key) ?? [:];values.removeValue(forKey:name);defaults.set(values,forKey:key)
        }
        environmentLabels.removeValue(forKey:name);defaults.set(environmentLabels,forKey:"cac.environment.labels")
        environmentCatalog.removeAll{$0.environment==name};environments.removeAll{$0==name}
        if requestedEnvironment==name {clearEnvironmentSelectionIntent()}
        if name==env {
            clearEnvironmentSelectionIntent()
            // Do not save the removed selection while selecting another profile.
            // A fresh placeholder is only a UI form; no environment is created.
            let next=environmentCatalog.first{!$0.archived && $0.state != "deleting"}
            let nextName=next?.environment ?? "env-"+String(UUID().uuidString.replacingOccurrences(of:"-",with:"").lowercased().prefix(16))
            defaults.removeObject(forKey:"cac.fields")
            selectConfiguration(nextName,fresh:next?.configured != true,saveCurrent:false)
        } else {run(["desktop","environments"])}
        if name==env {page=CareSection.work.rawValue}
    }
}
extension MainView {
    var environmentDeletionSheet:some View {
        Group {
            if let p=m.environmentDeletion {
                CareSheet(title:p.resuming ? "继续删除“"+p.label+"”":"彻底删除“"+p.label+"”？",lead:"这次删除无法在 CC Care 中恢复，也不会再自动备份。这会放弃此环境的登录、历史、浏览器资料和内部备份。服务器上的 Claude 账号仍存在。",width:590) {
                ScrollView {
                    VStack(alignment:.leading,spacing:12) {
                        Text("将删除").font(.headline)
                        ForEach(p.categories,id:\.self){Label($0,systemImage:"minus.circle").font(.callout)}
                        note("本机环境内共 \(p.files) 个文件 · "+ByteCountFormatter.string(fromByteCount:p.bytes,countStyle:.file))
                        if !p.external.isEmpty {
                            Text("同时撤下这个环境的接入").font(.headline)
                            ForEach(Array(p.external.enumerated()),id:\.offset){_,item in VStack(alignment:.leading,spacing:3){Text(item.action).font(.callout);Text(item.path).font(.caption.monospaced()).textSelection(.enabled)}}
                        }
                        if let credentials=p.credentials {
                            Text("Claude Code 登录凭据").font(.headline)
                            Label(credentials.label,systemImage:credentials.state=="scoped" ? "key.slash":"exclamationmark.triangle").font(.callout)
                            if credentials.state=="scoped" {note("只处理此环境专属的两个已知条目：发现 \(credentials.present) 项。不读取密码或令牌，不影响其他环境的登录。")}
                        }
                        Text("保留").font(.headline)
                        ForEach(p.preserves,id:\.self){Label($0,systemImage:"checkmark").font(.callout)}
                        note("项目目录的链接只移除链接本身；项目文件保留。已导出的备份和系统备份需到原位置单独管理。删除不等于磁盘安全擦除。")
                        if p.requiresClashReload {note("这套环境曾使用外部 Clash 接入。撤回它自己的改动后，仍需在对应客户端重载配置。")}
                    }.frame(maxWidth:.infinity,alignment:.leading)
                }.frame(maxHeight:340)
                } footer: {
                    Button("取消",role:.cancel){m.environmentDeletion=nil}.buttonStyle(.careQuiet).keyboardShortcut(.cancelAction)
                    Spacer()
                    Button("彻底删除",role:.destructive){m.applyEnvironmentDeletion()}.buttonStyle(.careDanger).disabled(m.busy)
                }
            }
        }
    }
}
