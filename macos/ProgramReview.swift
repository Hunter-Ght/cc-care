import SwiftUI

/// Official latest release and the outcome of this Mac's own review of it.
struct ProgramReviewCheck {
    let official:String;let newestKnown:String;let needsReview:Bool;let previousFailure:[String]
    init?(_ v:[String:Any]) {
        guard let official=v["official"] as? String,let known=v["newestKnown"] as? String else{return nil}
        self.official=official;newestKnown=known;needsReview=v["needsReview"] as? Bool==true
        previousFailure=(v["previousFailure"] as? [[String:Any]] ?? []).compactMap{x in guard let label=x["label"] as? String else{return nil};return label+((x["detail"] as? String).map{"：" + $0} ?? "")}
    }
}
struct ProgramReviewResult {
    struct Item:Identifiable {let id:String;let label:String;let passed:Bool;let detail:String}
    let version:String;let approved:Bool;let items:[Item];let cacheError:String
    init?(_ v:[String:Any]) {
        guard let version=v["version"] as? String else{return nil}
        self.version=version;approved=v["approved"] as? Bool==true;cacheError=v["cacheError"] as? String ?? ""
        items=(v["checks"] as? [[String:Any]] ?? []).enumerated().compactMap{i,x in guard let label=x["label"] as? String else{return nil};return Item(id:"\(i)",label:label,passed:x["passed"] as? Bool==true,detail:x["detail"] as? String ?? "")}
    }
}

extension Controller {
    /// Read-only: asks Anthropic's release bucket for the latest version. Reuses a
    /// result younger than six hours unless forced; never starts a review by itself.
    func checkProgramReview(force:Bool=false) {
        guard !programReviewChecking,!busy else{return}
        if !force,let last=programReviewCheckedAt,Date().timeIntervalSince(last)>=0,Date().timeIntervalSince(last)<6*3600 {return}
        programReviewChecking=true
        readInBackground(["desktop","program-review-check"],timeout:30) {json in
            self.programReviewChecking=false
            guard let json,let data=json.data(using:.utf8),let value=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any],let check=ProgramReviewCheck(value) else {
                if force {self.progress="没能查询官方最新版本，请检查网络后重试。"}
                return
            }
            self.programReview=check;self.programReviewCheckedAt=Date()
        }
    }
    func runProgramReview(_ version:String) {
        guard !busy else{return}
        programReviewResult=nil;programReviewProgress="正在准备审核 \(version)…"
        request(["desktop","program-review-run",version])
    }
    @discardableResult func consumeProgramReviewEvent(_ line:String)->Bool {
        let prefix="CC_CARE_REVIEW_EVENT "
        guard line.hasPrefix(prefix) else{return false}
        guard let bytes=String(line.dropFirst(prefix.count)).data(using:.utf8),let v=(try? JSONSerialization.jsonObject(with:bytes)) as? [String:Any],let stage=v["stage"] as? String else{return true}
        var text=v["label"] as? String ?? ""
        if stage=="download",let received=v["received"] as? Double {
            let mb=Int(received/1_048_576);if let total=v["total"] as? Double,total>0 {text="正在下载官方插件包 \(mb) / \(Int(total/1_048_576)) MB…"} else {text="正在下载官方插件包 \(mb) MB…"}
        } else if stage=="verify",let index=v["index"] as? Int,let total=v["total"] as? Int {text="测试 \(index)/\(total)：\(text)…"}
        else if !text.isEmpty {text+="…"}
        if !text.isEmpty {programReviewProgress=text;progress=text}
        return true
    }
    @discardableResult func consumeProgramReviewResult(_ args:[String],_ json:String)->Bool {
        guard args.prefix(2)==["desktop","program-review-run"] else{return false}
        guard let data=json.data(using:.utf8),let value=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any],let r=ProgramReviewResult(value) else{return true}
        programReviewResult=r;programReviewProgress=""
        progress=r.approved ? "Claude Code \(r.version) 审核通过，已加入可选版本。":"Claude Code \(r.version) 没有通过审核，继续使用当前版本。"
        resultSummary=progress
        programVersions=nil;queue=[["desktop","program-versions",env]]
        programReviewCheckedAt=nil;checkProgramReview(force:true)
        if !queue.isEmpty {let next=queue.removeFirst();run(next)}
        return true
    }
}

struct ProgramReviewSection:View {
    @ObservedObject var m:Controller
    var body:some View {
        CareGroup(title:"官方新版本",detail:"从官方下载并在这台 Mac 上审核",trailing:{Button("检查官方新版本",systemImage:"sparkle.magnifyingglass"){m.checkProgramReview(force:true)}.controlSize(.small).disabled(m.programReviewChecking)}) {
            if m.busy && m.lastArgs.prefix(2)==["desktop","program-review-run"] && !m.programReviewProgress.isEmpty {
                CareRow("正在审核",m.programReviewProgress)
                CareText("可以随时取消；取消后不会加入这个版本，也不会改动正在使用的程序。")
            } else if let r=m.programReview {
                if r.needsReview {
                    CareRow("官方新版本",r.official) {Button("审核并加入…"){m.runProgramReview(r.official)}.buttonStyle(.carePrimarySmall)}
                    CareText("审核约 5–10 分钟：从官方下载，检查 Anthropic 签名和官方发布清单，与已审核的版本逐项对比，再运行离线隐私、账号、浏览器和面板测试。最后一步会短暂打开一个空白 VSCode 窗口，请不要操作它。通过后这一版会出现在下面的列表里，切换仍由你决定。")
                    if !r.previousFailure.isEmpty {CareText("上次审核没有通过：\n"+r.previousFailure.joined(separator:"\n"))}
                } else {CareRow("官方最新版本",r.official+(r.official==r.newestKnown ? " · 已可用":""))}
            } else if m.programReviewChecking {CareRow("官方最新版本","正在查询…")}
            else {CareText("还没有查询到官方最新版本。")}
            if let r=m.programReviewResult {
                CareDivider()
                CareRow(r.approved ? "审核通过":"没有通过审核",r.version)
                ForEach(r.items) {item in
                    CareDivider()
                    CareStatusRow(item.label,item.detail,ready:item.passed,unknown:false)
                }
                if !r.cacheError.isEmpty {CareText("审核已通过，但放进缓存时出错，可以在下面的列表里重新下载这一版。")}
                if !r.approved {CareText("这一版暂时不能用，当前版本保持不变。需要人工核对的变化会随 CC Care 更新处理。")}
            }
        }.onAppear {m.checkProgramReview()}
    }
}
