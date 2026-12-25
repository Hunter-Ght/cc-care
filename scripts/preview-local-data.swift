// Native UI acceptance harness. Every core operation is limited to an isolated temporary CAC_HOME.
// This is a test app, not the distributed CAC entry point. No browser, Guard or network is started.
import SwiftUI
import AppKit

private final class ModelBox {weak var model:Controller?}
@MainActor private func fixtureController() -> Controller {
    let file=Bundle.main.resourceURL!.appendingPathComponent("fixture-config.json")
    let input=try! JSONSerialization.jsonObject(with:Data(contentsOf:file)) as! [String:String]
    let home=input["home"]!,resources=input["resources"]!
    precondition(home.hasPrefix("/private/tmp/cac-local-data-ui-"))
    let defaults=UserDefaults(suiteName:"local.cac.fixture."+UUID().uuidString)!
    let box=ModelBox()
    let model=Controller(defaults:defaults,commandSink:{args in
        guard let m=box.model,args.count>=3,args[0]=="desktop",["data-inventory","data-plan","data-apply","data-audit"].contains(args[1]),args[2]=="ui_fixture" else{return}
        let p=Process();p.executableURL=URL(fileURLWithPath:resources+"/node")
        if args[1]=="data-audit" {
            let code="const cfg=require('./runtime/config.cjs');process.stdout.write(JSON.stringify(require('./runtime/local-data-audit.cjs').audit(cfg.load('ui_fixture'),{home:process.env.CAC_HOME,env:{}})))"
            p.currentDirectoryURL=URL(fileURLWithPath:resources+"/core");p.arguments=["-e",code]
        } else {p.arguments=[resources+"/core/bin/desktop.cjs"]+Array(args.dropFirst())}
        p.environment=["PATH":"/usr/bin:/bin","CAC_HOME":home]
        let pipe=Pipe();p.standardOutput=pipe;p.standardError=pipe;p.standardInput=FileHandle.nullDevice
        do {
            try p.run();let bytes=pipe.fileHandleForReading.readDataToEndOfFile();p.waitUntilExit()
            let json=String(data:bytes,encoding:.utf8) ?? ""
            m.output=json;m.failed=p.terminationStatus != 0
            m.progress=m.failed ? m.hint(json):DesktopText.success(args)
            if !m.failed {m.consumeLocalData(args[1],json);if args[1]=="data-apply" {m.dataPreview=nil;m.run(["desktop","data-inventory","ui_fixture"])} }
        }catch{m.output=error.localizedDescription;m.failed=true}
    })
    box.model=model;model.env="ui_fixture";model.page="本地资料";model.configured=true;model.hasChecked=true
    model.run(["desktop","data-inventory","ui_fixture"])
    return model
}
@main struct LocalDataFixtureApp:App {
    @StateObject private var model=fixtureController()
    var body:some Scene {WindowGroup("CAC · 临时资料测试") {MainView().environmentObject(model).frame(minWidth:900,minHeight:680)}.defaultSize(width:1100,height:800)}
}
