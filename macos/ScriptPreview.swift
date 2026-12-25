import SwiftUI
import AppKit
import CryptoKit
import Darwin

struct ScriptPreviewReference {
    let path:String
    let sha256:String
    init?(_ value:[String:String]?) {
        guard let value,let path=value["path"],let hash=value["sha256"],hash.range(of:"^[a-f0-9]{64}$",options:.regularExpression) != nil else{return nil}
        self.path=path;sha256=hash
    }
}
struct ScriptPreviewDocument:Decodable,Identifiable {
    var id:String {script+stage}
    let schema:Int
    let environment:String
    let script:String
    let before:String?
    let after:String
    let stage:String
    static func read(_ ref:ScriptPreviewReference,environment:String,root:URL=URL(fileURLWithPath:NSHomeDirectory()+"/.cac")) throws -> Self {
        guard environment.range(of:"^[A-Za-z0-9_-]{1,64}$",options:.regularExpression) != nil else {throw previewError("配置编号无效，请重新生成预览。")}
        let allowed=root.appendingPathComponent("envs/"+environment+"/script-previews").standardizedFileURL
        let url=URL(fileURLWithPath:ref.path).standardizedFileURL
        guard url.path.hasPrefix(allowed.path+"/"),url.resolvingSymlinksInPath().path==url.path else {throw previewError("预览文件位置已改变，请重新生成。")}
        let attributes=try FileManager.default.attributesOfItem(atPath:url.path)
        guard attributes[.type] as? FileAttributeType == .typeRegular,(attributes[.ownerAccountID] as? NSNumber)?.uint32Value==getuid(),let mode=attributes[.posixPermissions] as? NSNumber,mode.intValue & 0o077==0,((attributes[.size] as? NSNumber)?.intValue ?? Int.max) <= 4*1024*1024 else {throw previewError("预览文件权限或大小不符合要求，请重新生成。")}
        let data=try Data(contentsOf:url),hash=SHA256.hash(data:data).map{String(format:"%02x",$0)}.joined()
        guard hash==ref.sha256 else {throw previewError("预览内容已改变，请重新生成后查看。")}
        let value=try JSONDecoder().decode(Self.self,from:data)
        guard value.schema==1,value.environment==environment,["connection","route"].contains(value.stage) else {throw previewError("预览不属于当前配置，请重新生成。")}
        return value
    }
    private static func previewError(_ message:String)->NSError {NSError(domain:"CCCare.ScriptPreview",code:1,userInfo:[NSLocalizedDescriptionKey:message])}
}
struct ScriptPreviewButton:View {
    let reference:ScriptPreviewReference
    let environment:String
    let title:String
    let comparison:Bool
    @State private var document:ScriptPreviewDocument?
    @State private var failure=""
    var body:some View {
        Button(title){do{document=try ScriptPreviewDocument.read(reference,environment:environment)}catch{failure=error.localizedDescription}}
            .sheet(item:$document){value in ScriptPreviewSheet(document:value,initialComparison:comparison)}
            .alert("暂时无法打开预览",isPresented:Binding(get:{!failure.isEmpty},set:{if !$0{failure=""}})){Button("知道了"){failure=""}}message:{Text(failure)}
    }
}
private struct ScriptPreviewSheet:View {
    let document:ScriptPreviewDocument
    @State private var comparison:Bool
    @State private var copied=false
    @Environment(\.dismiss) private var dismiss
    init(document:ScriptPreviewDocument,initialComparison:Bool){self.document=document;_comparison=State(initialValue:initialComparison)}
    var body:some View {
        VStack(alignment:.leading,spacing:16) {
            HStack {VStack(alignment:.leading,spacing:5){Text(document.stage=="route" ? "Claude 节点配置预览":"CC Care 配置文件预览").font(.title2.bold());Text(URL(fileURLWithPath:document.script).lastPathComponent).font(.caption.monospaced()).foregroundStyle(.secondary)};Spacer();Button("关闭"){dismiss()}.buttonStyle(.careQuiet).keyboardShortcut(.cancelAction)}
            Text(document.stage=="connection" ? "这是第一步要使用的配置文件。指定节点和后台保护的改动，会在程序准备完成后列出；目前保护还没有启动。":"这是本次预览计划中的完整脚本。确认写入后，还需要重载 Clash 并检查连接。").font(.callout).foregroundStyle(.secondary)
            Picker("查看方式",selection:$comparison){Text("完整脚本").tag(false);Text("修改前后").tag(true)}.pickerStyle(.segmented)
            if comparison {
                HStack(alignment:.top,spacing:12){codePane("修改前",document.before ?? "原来没有这个文件。",empty:document.before==nil);codePane(document.before==document.after ? "沿用原脚本，不修改":"写入后",document.after)}
            } else {codePane(document.before==document.after ? "沿用的完整脚本":"写入后的完整脚本",document.after)}
            HStack {
                Text("只读预览 · 内容仅在本机查看").font(.caption).foregroundStyle(.secondary)
                Spacer()
                Button {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(document.after,forType:.string)
                    copied=true
                    Task {try? await Task.sleep(for:.seconds(1.5));copied=false}
                } label:{
                    HStack(spacing:6) {
                        Image(systemName:copied ? "checkmark":"doc.on.doc")
                        Text(copied ? "已复制":"复制完整脚本")
                    }.contentTransition(.opacity)
                }.buttonStyle(.carePrimary).careAnimation(CareMotion.quick,value:copied)
            }
        }.padding(24).frame(minWidth:820,idealWidth:1000,minHeight:600,idealHeight:700)
    }
    private func codePane(_ title:String,_ text:String,empty:Bool=false)->some View {
        VStack(alignment:.leading,spacing:8){
            Text(title).font(.callout.weight(.semibold))
            GeometryReader {area in
                ScrollView([.vertical,.horizontal]) {
                    Text(text).font(.system(.caption,design:.monospaced)).foregroundStyle(empty ? Color.secondary:Color.primary).textSelection(.enabled)
                        .fixedSize(horizontal:true,vertical:true)
                        .frame(minWidth:max(0,area.size.width-24),minHeight:max(0,area.size.height-24),alignment:.topLeading).padding(12)
                }
            }.background(Color.primary.opacity(0.035),in:RoundedRectangle(cornerRadius:8))
        }.frame(maxWidth:.infinity,maxHeight:.infinity,alignment:.topLeading)
    }
}
