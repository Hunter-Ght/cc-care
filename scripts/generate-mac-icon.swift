import AppKit
import Foundation
let directory=URL(fileURLWithPath:CommandLine.arguments[1]);try FileManager.default.createDirectory(at:directory,withIntermediateDirectories:true)
let entries=[("icon_16x16.png",16),("icon_16x16@2x.png",32),("icon_32x32.png",32),("icon_32x32@2x.png",64),("icon_128x128.png",128),("icon_128x128@2x.png",256),("icon_256x256.png",256),("icon_256x256@2x.png",512),("icon_512x512.png",512),("icon_512x512@2x.png",1024)]
for (name,pixels) in entries {
 let rep=NSBitmapImageRep(bitmapDataPlanes:nil,pixelsWide:pixels,pixelsHigh:pixels,bitsPerSample:8,samplesPerPixel:4,hasAlpha:true,isPlanar:false,colorSpaceName:.deviceRGB,bytesPerRow:0,bitsPerPixel:0)!
 let context=NSGraphicsContext(bitmapImageRep:rep)!;NSGraphicsContext.saveGraphicsState();NSGraphicsContext.current=context
 context.cgContext.scaleBy(x:CGFloat(pixels)/1024,y:CGFloat(pixels)/1024)
 let tile=NSBezierPath(roundedRect:NSRect(x:60,y:60,width:904,height:904),xRadius:205,yRadius:205)
 NSGradient(starting:NSColor(calibratedRed:0.04,green:0.22,blue:0.20,alpha:1),ending:NSColor(calibratedRed:0.06,green:0.40,blue:0.37,alpha:1))!.draw(in:tile,angle:55)
 let shield=NSBezierPath();shield.move(to:NSPoint(x:512,y:819));shield.line(to:NSPoint(x:751,y:722));shield.line(to:NSPoint(x:751,y:521));shield.curve(to:NSPoint(x:512,y:277),controlPoint1:NSPoint(x:751,y:412),controlPoint2:NSPoint(x:654,y:320));shield.curve(to:NSPoint(x:273,y:521),controlPoint1:NSPoint(x:370,y:320),controlPoint2:NSPoint(x:273,y:412));shield.line(to:NSPoint(x:273,y:722));shield.close()
 NSColor(calibratedRed:0.62,green:0.88,blue:0.82,alpha:1).setFill();shield.fill()
 let inner=NSBezierPath();inner.move(to:NSPoint(x:512,y:762));inner.line(to:NSPoint(x:698,y:686));inner.line(to:NSPoint(x:698,y:521));inner.curve(to:NSPoint(x:512,y:336),controlPoint1:NSPoint(x:698,y:441),controlPoint2:NSPoint(x:620,y:374));inner.close()
 NSColor(calibratedRed:0.06,green:0.36,blue:0.33,alpha:1).setFill();inner.fill()
 let label="CC Care" as NSString;let attrs:[NSAttributedString.Key:Any]=[.font:NSFont.systemFont(ofSize:94,weight:.bold),.foregroundColor:NSColor.white.withAlphaComponent(0.94),.kern:2]
 let size=label.size(withAttributes:attrs);label.draw(at:NSPoint(x:(1024-size.width)/2,y:140),withAttributes:attrs)
 NSGraphicsContext.restoreGraphicsState();try rep.representation(using:.png,properties:[:])!.write(to:directory.appendingPathComponent(name))
}
