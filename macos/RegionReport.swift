import Foundation
import SwiftUI

// Older dashboards and incomplete checks stay unknown rather than becoming a pass.
struct RegionTimestamp:Decodable,Equatable {
    let date:Date?
    init(from decoder:Decoder)throws {
        let value=try decoder.singleValueContainer()
        if let number=try? value.decode(Double.self) {date=Date(timeIntervalSince1970:number>10_000_000_000 ? number/1000:number)}
        else if let string=try? value.decode(String.self) {
            let formatter=ISO8601DateFormatter();formatter.formatOptions=[.withInternetDateTime,.withFractionalSeconds]
            date=formatter.date(from:string) ?? ISO8601DateFormatter().date(from:string)
        } else {date=nil}
    }
}
struct RegionProcessProbe:Decodable,Equatable {
    let timezone:String?
    let locale:String?
    let language:String?
    let timezoneMatches:Bool?
    let languageMatches:Bool?
    let geolocationDenied:Bool?
    let source:String?
}
struct RegionReport:Decodable,Equatable {
    let enabled:Bool?
    let mode:String?
    let languagePolicy:String?
    let state:String?
    let timezone:String?
    let language:String?
    let locale:String?
    let country:String?
    let ipMasked:String?
    let checkedAt:RegionTimestamp?
    let expiresAt:RegionTimestamp?
    let geolocation:String?
    let browserPolicy:String?
    let nativeLocation:String?
    let processProbe:RegionProcessProbe?
    func isFresh(_ date:Date)->Bool {
        enabled==true && mode=="exit-ip" && state=="ready" && TimeZone(identifier:timezone ?? "") != nil && language != nil && language==locale && (expiresAt?.date.map{$0>date} ?? false)
    }
    func label(_ date:Date)->String {
        if enabled != true {return "尚未启用出口地区保护"}
        if isFresh(date) {return (timezone ?? "")+" · "+(language ?? "")}
        if state=="ready" {return "地区记录已过期，打开项目前会重新检查"}
        return "尚未取得可用的出口时区，不能按本机时区放行"
    }
}
