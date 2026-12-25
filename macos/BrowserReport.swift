import SwiftUI
/// Firefox's install-wide automatic update switches, as read by `firefox-updates.cjs`.
/// CC Care turns them off by default so an update cannot replace the browser program unseen.
struct FirefoxUpdates:Equatable {
    let state:String,autoUpdate:Bool?,backgroundUpdate:Bool?,locked:Bool,choice:String?,pendingVersion:String?,reason:String?
    init?(_ value:Any?) {
        guard let v=value as? [String:Any],let state=v["state"] as? String else{return nil}
        self.state=state;autoUpdate=v["autoUpdate"] as? Bool;backgroundUpdate=v["backgroundUpdate"] as? Bool;locked=v["locked"] as? Bool ?? false
        choice=v["choice"] as? String;reason=v["reason"] as? String
        pendingVersion=(v["pendingUpdate"] as? [String:Any]).map{$0["version"] as? String ?? ""}
    }
    var off:Bool {state=="off"}
    var canChange:Bool {!locked && ["on","off","partial"].contains(state)}
}
struct BrowserCheckFlags:Decodable {let firefox:Bool;let webRTCDisabled:Bool;let timezoneUTC:Bool?;let timezoneMatchesExit:Bool?;let languageMatchesRegion:Bool?;let localeMatchesRegion:Bool?;let acceptLanguageMatchesRegion:Bool?;let geolocationBlocked:Bool?;let workerTimezoneMatchesExit:Bool?;let workerLanguageMatchesRegion:Bool?;let regionalFontsHidden:Bool?;let profileStorageOwned:Bool?}
struct BrowserObservations:Decodable {let timezone:String;let utcOffsetMinutes:Int;let languages:[String];let browser:String;let browserMajor:Int;let platform:String;let hardwareConcurrency:Int;let canvasAvailable:Bool;let canvasConsistent:Bool?;let audioConsistent:Bool?;let webRTCAvailable:Bool;let geolocationAPI:Bool?;let geolocationPermission:String?;let intlLocale:String?;let workerTimezone:String?;let workerLanguages:[String]?;let workerLocale:String?;let workerUTCOffsetMinutes:Int?;let fontsVisible:[String]?}
struct BrowserConfiguration:Decodable {let settingsMatch:Bool;let process:String;let expectedProxyPort:Int;let cliHandoffSupported:Bool?;let cliHandoffVersion:String?;let fingerprintingMode:String?;let regionReady:Bool?;let geolocationPolicy:String?}
struct BrowserExpectedRegion:Decodable {let timezone:String?;let language:String?;let locale:String?;let languages:[String]?}
struct BrowserGuard:Decodable {let state:String;let fresh:Bool}
struct BrowserCheckReport:Decodable {let browserMeasured:Bool;let measuredAt:String;let observations:BrowserObservations;let checks:BrowserCheckFlags;let configuration:BrowserConfiguration?;let `guard`:BrowserGuard?;let expectedRegion:BrowserExpectedRegion?;let observedAcceptLanguage:String?}
