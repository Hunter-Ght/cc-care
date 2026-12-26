import SwiftUI

// The single layout vocabulary for tab pages and their subpages. Pages pick
// from these instead of hand-drawing backgrounds, so radii, padding and type
// stay fixed: sections 10, panels 12, rows padded 14, panels padded 16.
enum CareMetrics {
    static let sectionRadius:CGFloat=10
    static let panelRadius:CGFloat=12
    static let rowInset:CGFloat=14
    static let panelInset:CGFloat=16
    static let labelWidth:CGFloat=112
    static let pageSpacing:CGFloat=22
}

extension CareTone {
    var color:Color {
        switch self {
        case .good:return .careAccent
        case .attention:return Color(red:0.66,green:0.35,blue:0.04)
        case .danger:return Color(red:0.71,green:0.14,blue:0.09)
        case .active:return Color(red:0.14,green:0.39,blue:0.71)
        case .neutral:return .secondary
        }
    }
}

private struct CareBox:ViewModifier {
    var radius:CGFloat=CareMetrics.sectionRadius
    var highlighted=false
    func body(content:Content)->some View {
        content.frame(maxWidth:.infinity,alignment:.leading)
            .background(Color.white,in:RoundedRectangle(cornerRadius:radius,style:.continuous))
            .overlay(RoundedRectangle(cornerRadius:radius,style:.continuous).strokeBorder(highlighted ? Color.careAccent.opacity(0.55):Color.careHairline,lineWidth:highlighted ? 1.5:1))
            .shadow(color:.black.opacity(0.03),radius:1.5,y:1)
    }
}

/// Grouped rows. The title sits outside the box with one caption line and an optional trailing action.
struct CareGroup<Content:View,Trailing:View>:View {
    var title:String=""
    var detail:String=""
    @ViewBuilder var trailing:()->Trailing
    @ViewBuilder var content:()->Content
    var body:some View {
        VStack(alignment:.leading,spacing:7) {
            if !title.isEmpty || !detail.isEmpty {
                ViewThatFits(in:.horizontal) {
                    HStack(alignment:.firstTextBaseline,spacing:8) {
                        heading.fixedSize(horizontal:true,vertical:false)
                        Spacer(minLength:8)
                        trailing().buttonStyle(.careQuietSmall).fixedSize(horizontal:true,vertical:false)
                    }
                    VStack(alignment:.leading,spacing:6) {
                        heading
                        trailing().buttonStyle(.careQuietSmall)
                    }.frame(maxWidth:.infinity,alignment:.leading)
                }.padding(.horizontal,4)
            }
            VStack(alignment:.leading,spacing:0,content:content).modifier(CareBox())
        }
    }

    private var heading:some View {
        ViewThatFits(in:.horizontal) {
            HStack(alignment:.firstTextBaseline,spacing:8) {headingTitle;headingDetail}
                .fixedSize(horizontal:true,vertical:false)
            VStack(alignment:.leading,spacing:3) {headingTitle;headingDetail}
        }
    }

    @ViewBuilder private var headingTitle:some View {
        if !title.isEmpty {Text(title).font(.system(size:13,weight:.semibold)).foregroundStyle(Color.careInk)}
    }

    @ViewBuilder private var headingDetail:some View {
        if !detail.isEmpty {
            Text(detail).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
        }
    }
}
extension CareGroup where Trailing==EmptyView {
    init(title:String="",detail:String="",@ViewBuilder content:@escaping()->Content) {self.init(title:title,detail:detail,trailing:{EmptyView()},content:content)}
}

/// Label / value / one trailing control.
struct CareRow<Trailing:View>:View {
    let title:String
    var value:String=""
    var tone:Color?=nil
    var help:String=""
    @ViewBuilder var trailing:()->Trailing
    var body:some View {
        HStack(alignment:.center,spacing:12) {
            Text(title).font(.callout).frame(width:CareMetrics.labelWidth,alignment:.leading)
            Text(value).font(.callout).foregroundStyle(tone ?? .secondary).lineLimit(3).fixedSize(horizontal:false,vertical:true).frame(maxWidth:.infinity,alignment:.leading).textSelection(.enabled)
            trailing().buttonStyle(.careQuietSmall)
        }.padding(.horizontal,CareMetrics.rowInset).padding(.vertical,8).frame(minHeight:44).help(help)
    }
}
extension CareRow where Trailing==EmptyView {
    init(_ title:String,_ value:String,tone:Color?=nil,help:String="") {self.init(title:title,value:value,tone:tone,help:help,trailing:{EmptyView()})}
}
extension CareRow {
    init(_ title:String,_ value:String,tone:Color?=nil,help:String="",@ViewBuilder trailing:@escaping()->Trailing) {self.init(title:title,value:value,tone:tone,help:help,trailing:trailing)}
}

/// A check result: icon, label, result text and the action that refreshes it.
struct CareStatusRow<Trailing:View>:View {
    let title:String
    let value:String
    let ready:Bool
    let unknown:Bool
    @ViewBuilder var trailing:()->Trailing
    init(_ title:String,_ value:String,ready:Bool,unknown:Bool,@ViewBuilder trailing:@escaping()->Trailing) {self.title=title;self.value=value;self.ready=ready;self.unknown=unknown;self.trailing=trailing}
    var body:some View {
        let color:Color=unknown ? .secondary:ready ? .careAccent:.orange
        HStack(alignment:.center,spacing:10) {
            Image(systemName:unknown ? "circle.dotted":ready ? "checkmark.circle.fill":"exclamationmark.circle.fill").foregroundStyle(color).frame(width:16)
            Text(title).font(.callout).frame(width:CareMetrics.labelWidth-20,alignment:.leading)
            Text(value).font(.callout).foregroundStyle(color).lineLimit(3).fixedSize(horizontal:false,vertical:true).frame(maxWidth:.infinity,alignment:.leading).textSelection(.enabled)
            trailing().buttonStyle(.careQuietSmall)
        }.padding(.horizontal,CareMetrics.rowInset).padding(.vertical,8).frame(minHeight:44)
    }
}
extension CareStatusRow where Trailing==EmptyView {
    init(_ title:String,_ value:String,ready:Bool,unknown:Bool) {self.init(title,value,ready:ready,unknown:unknown){EmptyView()}}
}

/// A row that opens a subpage.
struct CareNavRow:View {
    let title:String
    var icon:String=""
    var value:String=""
    var detail:String=""
    var warning=false
    let action:()->Void
    var body:some View {
        Button(action:action) {
            HStack(spacing:10) {
                if !icon.isEmpty {Image(systemName:icon).font(.callout).foregroundStyle(.secondary).frame(width:22)}
                VStack(alignment:.leading,spacing:2) {Text(title).font(.callout);if !detail.isEmpty {Text(detail).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)}}
                Spacer(minLength:12)
                if !value.isEmpty {Text(value).font(.callout).foregroundStyle(warning ? Color.orange:Color.secondary).lineLimit(1).truncationMode(.middle)}
                Image(systemName:"chevron.right").font(.caption.weight(.semibold)).foregroundStyle(.tertiary)
            }.padding(.horizontal,CareMetrics.rowInset).padding(.vertical,6).frame(minHeight:44).contentShape(Rectangle())
        }.buttonStyle(.plain).careHoverRow(radius:0)
    }
}

/// Plain text inside a section: a short paragraph that belongs to the rows around it.
struct CareText:View {
    let text:String
    var tone:Color = .secondary
    init(_ text:String,tone:Color = .secondary) {self.text=text;self.tone=tone}
    var body:some View {Text(text).font(.caption).foregroundStyle(tone).fixedSize(horizontal:false,vertical:true).frame(maxWidth:.infinity,alignment:.leading).padding(.horizontal,CareMetrics.rowInset).padding(.vertical,8).textSelection(.enabled)}
}

struct CareDivider:View {var body:some View {Divider().padding(.leading,CareMetrics.rowInset)}}

/// Low-frequency actions and long explanations, folded at the end of a section.
/// Full-row clickable with hover tint, spring-rotating chevron and smooth reveal.
struct CareMore<Content:View>:View {
    let title:String
    var primary=false
    private let externalExpanded:Binding<Bool>?
    @State private var localExpanded=false
    @Environment(\.accessibilityReduceMotion) private var reduce
    @ViewBuilder var content:()->Content
    /// `primary` titles read as list items (a list of questions); the default is a quiet fold.
    init(_ title:String,primary:Bool=false,@ViewBuilder content:@escaping()->Content) {self.title=title;self.primary=primary;self.externalExpanded=nil;self.content=content}
    init(_ title:String,isExpanded:Binding<Bool>,primary:Bool=false,@ViewBuilder content:@escaping()->Content) {self.title=title;self.primary=primary;self.externalExpanded=isExpanded;self.content=content}
    var body:some View {
        let binding=externalExpanded ?? $localExpanded
        let open=binding.wrappedValue
        return VStack(alignment:.leading,spacing:0) {
            Button {
                if reduce {binding.wrappedValue.toggle()}
                else {withAnimation(CareMotion.snappy){binding.wrappedValue.toggle()}}
            } label:{
                HStack(spacing:8) {
                    Image(systemName:"chevron.right")
                        .font(.system(size:10,weight:.semibold))
                        .foregroundStyle(.secondary)
                        .rotationEffect(.degrees(open ? 90:0))
                        .frame(width:12)
                        .careAnimation(CareMotion.snappy,value:open)
                    Text(title).font(.callout).foregroundStyle(primary ? Color.primary:Color.secondary)
                        .fixedSize(horizontal:false,vertical:true)
                    Spacer(minLength:0)
                }.padding(.horizontal,CareMetrics.rowInset).padding(.vertical,10).contentShape(Rectangle())
            }.buttonStyle(.plain).careHoverRow(radius:0).accessibilityAddTraits(open ? .isSelected:[])
            if open {
                VStack(alignment:.leading,spacing:10,content:content)
                    .padding(.horizontal,CareMetrics.rowInset)
                    .padding(.top,2).padding(.bottom,12)
                    .frame(maxWidth:.infinity,alignment:.leading)
                    .transition(.opacity)
            }
        }
    }
}

/// One explained action inside CareMore.
struct CareMoreAction<Trailing:View>:View {
    let text:String
    @ViewBuilder var trailing:()->Trailing
    init(_ text:String,@ViewBuilder trailing:@escaping()->Trailing) {self.text=text;self.trailing=trailing}
    var body:some View {
        HStack(spacing:12){Text(text).font(.callout).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true);Spacer(minLength:8);trailing().buttonStyle(.careQuietSmall)}
    }
}

/// Exceptions and notices. Replaces coloured hints and loose orange notes.
struct CareBanner<Actions:View>:View {
    let title:String
    var detail:String=""
    var tone:CareTone = .attention
    @ViewBuilder var actions:()->Actions
    var body:some View {
        HStack(alignment:.top,spacing:12) {
            Image(systemName:tone == .danger ? "exclamationmark.octagon.fill":tone == .attention ? "exclamationmark.triangle.fill":tone == .good ? "checkmark.circle.fill":"info.circle.fill")
                .font(.title3).foregroundStyle(tone.color)
            ViewThatFits(in:.horizontal) {
                HStack(alignment:.center,spacing:8) {
                    message.frame(minWidth:180,idealWidth:210,alignment:.leading)
                    Spacer(minLength:0)
                    HStack(spacing:8,content:actions).buttonStyle(.careQuietSmall)
                        .fixedSize(horizontal:true,vertical:false)
                }
                VStack(alignment:.leading,spacing:8) {
                    message
                    CareFlow(spacing:8) {actions()}.buttonStyle(.careQuietSmall)
                }
            }
        }.padding(14).frame(maxWidth:.infinity,alignment:.leading).background(tone.color.opacity(0.07),in:RoundedRectangle(cornerRadius:CareMetrics.sectionRadius))
    }

    private var message:some View {
        VStack(alignment:.leading,spacing:4) {
            Text(title).font(.callout.weight(.semibold)).fixedSize(horizontal:false,vertical:true)
            if !detail.isEmpty {Text(detail).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)}
        }
    }
}
extension CareBanner where Actions==EmptyView {
    init(_ title:String,detail:String="",tone:CareTone = .attention) {self.init(title:title,detail:detail,tone:tone,actions:{EmptyView()})}
}

/// Flow content (pickers, previews, confirmations).
struct CarePanel<Content:View>:View {
    var highlighted=false
    @ViewBuilder var content:()->Content
    var body:some View {
        VStack(alignment:.leading,spacing:12,content:content).padding(CareMetrics.panelInset).modifier(CareBox(radius:CareMetrics.panelRadius,highlighted:highlighted))
    }
}

/// Every subpage: back, title and one lead line. Nothing is placed above the back row.
struct CareSubpage<Content:View>:View {
    let back:String
    let title:String
    var lead:String=""
    let onBack:()->Void
    @ViewBuilder var content:()->Content
    var body:some View {
        VStack(alignment:.leading,spacing:CareMetrics.pageSpacing-4) {
            Button(action:onBack) {HStack(spacing:4){Image(systemName:"chevron.left").font(.caption.weight(.semibold));Text(back).font(.callout)}.contentShape(Rectangle())}.buttonStyle(.plain).foregroundStyle(Color.accentColor)
            VStack(alignment:.leading,spacing:6) {
                Text(title).font(.system(size:24,weight:.bold)).tracking(-0.4).foregroundStyle(Color.careInk)
                if !lead.isEmpty {Text(lead).font(.system(size:14)).lineSpacing(2).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)}
            }
            content()
        }
    }
}

/// Numbered instructions. Never drawn as status icons.
struct CareSteps:View {
    let steps:[(String,String)]
    var body:some View {
        VStack(alignment:.leading,spacing:0) {
            ForEach(Array(steps.enumerated()),id:\.offset) {index,step in
                if index>0 {CareDivider()}
                HStack(alignment:.top,spacing:12) {
                    Text("\(index+1)").font(.caption.weight(.bold)).foregroundStyle(Color.careAccent).frame(width:22,height:22).background(Color.careAccent.opacity(0.1),in:Circle())
                    VStack(alignment:.leading,spacing:3){Text(step.0).font(.callout.weight(.semibold));Text(step.1).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)}
                    Spacer(minLength:0)
                }.padding(.horizontal,CareMetrics.rowInset).padding(.vertical,10)
            }
        }
    }
}

/// An item with its own actions: icon, name, one detail line, an optional
/// measured value and trailing buttons (data rows, backups, change records).
struct CareItemRow<Trailing:View>:View {
    var icon:String=""
    let title:String
    var detail:String=""
    var value:String=""
    var tone:CareTone = .neutral
    @ViewBuilder var trailing:()->Trailing
    var body:some View {
        HStack(alignment:.top,spacing:10) {
            if !icon.isEmpty {
                Image(systemName:icon).font(.callout).foregroundStyle(tone == .neutral ? Color.secondary:tone.color)
                    .frame(width:22).padding(.top,2)
            }
            ViewThatFits(in:.horizontal) {
                HStack(alignment:.center,spacing:10) {
                    description.frame(minWidth:180,idealWidth:210,alignment:.leading)
                    Spacer(minLength:0)
                    HStack(spacing:6) {measure;trailing()}
                        .buttonStyle(.careQuietSmall).fixedSize(horizontal:true,vertical:false)
                }
                VStack(alignment:.leading,spacing:6) {
                    description
                    CareFlow {measure;trailing()}.buttonStyle(.careQuietSmall)
                }.frame(maxWidth:.infinity,alignment:.leading)
            }
        }.padding(.horizontal,CareMetrics.rowInset).padding(.vertical,8).frame(minHeight:46)
    }

    private var description:some View {
        VStack(alignment:.leading,spacing:2) {
            Text(title).font(.callout).fixedSize(horizontal:false,vertical:true)
            if !detail.isEmpty {
                Text(detail).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true).textSelection(.enabled)
            }
        }
    }

    @ViewBuilder private var measure:some View {
        if !value.isEmpty {
            Text(value).font(.callout).foregroundStyle(.secondary).lineLimit(1)
                .truncationMode(.middle).monospacedDigit().frame(maxWidth:220,alignment:.leading).help(value)
        }
    }
}
extension CareItemRow where Trailing==EmptyView {
    init(icon:String="",title:String,detail:String="",value:String="",tone:CareTone = .neutral) {self.init(icon:icon,title:title,detail:detail,value:value,tone:tone,trailing:{EmptyView()})}
}

extension View {
    /// One explanatory line under a section box, aligned with its title.
    func careFootnote(_ text:String)->some View {
        VStack(alignment:.leading,spacing:7) {
            self
            Text(text).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true).padding(.horizontal,4)
        }
    }
}

/// Every sheet: title, one lead line, content and a footer with Cancel on the
/// left and the single confirming action on the right. A preview sheet is the
/// confirmation: its final button performs the action without a second alert.
struct CareSheet<Content:View,Footer:View>:View {
    let title:String
    var lead:String=""
    var width:CGFloat=520
    @ViewBuilder var content:()->Content
    @ViewBuilder var footer:()->Footer
    var body:some View {
        VStack(alignment:.leading,spacing:14) {
            VStack(alignment:.leading,spacing:5) {
                Text(title).font(.title3.weight(.semibold)).fixedSize(horizontal:false,vertical:true)
                if !lead.isEmpty {Text(lead).font(.callout).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)}
            }
            content()
            HStack(spacing:8,content:footer).padding(.top,4)
        }.padding(24).frame(width:width)
    }
}

// MARK: Motion and identity pieces (0.37)
//
// Motion rules: only transforms, opacity and trim are animated, every animation
// is one-shot and bound to a value change, and nothing repeats while idle. The
// single repeating piece (the spinner arc) exists only while a check runs and
// the window is active. Reduce Motion turns all of them into plain state changes.
enum CareMotion {
    static let snappy=Animation.spring(response:0.32,dampingFraction:0.86)
    static let gentle=Animation.spring(response:0.5,dampingFraction:0.82)
    static let quick=Animation.easeOut(duration:0.16)
}
extension Color {
    static let careInk=Color(red:0.086,green:0.094,blue:0.114)
    static let careHairline=Color.black.opacity(0.08)
    static let careAccentDeep=Color(red:0.04,green:0.33,blue:0.31)
}
extension View {
    /// Applies an animation only when Reduce Motion is off.
    func careAnimation<V:Equatable>(_ animation:Animation,value:V)->some View {modifier(CareAnimated(animation:animation,value:value))}
    /// White surface with a hairline. The shadow belongs to the background shape only, never to the
    /// content, and is rasterised once. Plain cards use a blur-free one-pixel lift; only `lifted` blurs.
    func careSurface(radius:CGFloat=CareMetrics.panelRadius,lifted:Bool=false)->some View {
        let shape=RoundedRectangle(cornerRadius:radius,style:.continuous)
        return background {
            ZStack {
                if lifted {shape.fill(Color.white).shadow(color:.black.opacity(0.07),radius:8,y:4).drawingGroup()}
                else {shape.fill(Color.black.opacity(0.045)).offset(y:1);shape.fill(Color.white)}
            }
        }.overlay(shape.strokeBorder(Color.careHairline,lineWidth:1))
    }
}
private struct CareAnimated<V:Equatable>:ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var reduce
    let animation:Animation
    let value:V
    func body(content:Content)->some View {content.animation(reduce ? nil:animation,value:value)}
}
private struct CareHoverRowModifier:ViewModifier {
    var selected=false
    var radius:CGFloat=8
    @State private var hovered=false
    func body(content:Content)->some View {
        content
            .background(!selected && hovered ? Color.black.opacity(0.038):.clear,in:RoundedRectangle(cornerRadius:radius,style:.continuous))
            .onHover{hovered=$0}
            .careAnimation(CareMotion.quick,value:hovered)
    }
}
extension View {
    /// Tactile desktop hover highlight for clickable list and navigation rows.
    func careHoverRow(selected:Bool=false,radius:CGFloat=8)->some View {modifier(CareHoverRowModifier(selected:selected,radius:radius))}
}

enum CareButtonSize {case small,regular,large}

/// The one filled button of a screen.
struct CarePrimaryButtonStyle:ButtonStyle {
    var size:CareButtonSize = .regular
    init(size:CareButtonSize = .regular) {self.size=size}
    init(large:Bool) {self.size=large ? .large:.regular}
    func makeBody(configuration:Configuration)->some View {CarePrimaryButtonBody(configuration:configuration,size:size)}
}
private struct CarePrimaryButtonBody:View {
    let configuration:ButtonStyleConfiguration
    let size:CareButtonSize
    @Environment(\.isEnabled) private var enabled
    @State private var hovered=false
    var body:some View {
        let radius:CGFloat=size == .large ? 10:size == .small ? 7:8
        let font:Font=size == .large ? .body.weight(.semibold):size == .small ? .caption.weight(.semibold):.callout.weight(.semibold)
        let hPad:CGFloat=size == .large ? 20:size == .small ? 10:14
        let vPad:CGFloat=size == .large ? 10:size == .small ? 4.5:6.5
        let top=hovered && enabled ? Color(red:0.11,green:0.55,blue:0.50):Color(red:0.09,green:0.50,blue:0.46)
        let bottom=hovered && enabled ? Color(red:0.06,green:0.44,blue:0.40):Color(red:0.05,green:0.40,blue:0.37)
        return configuration.label.font(font).foregroundStyle(.white)
            .padding(.horizontal,hPad).padding(.vertical,vPad)
            .background(LinearGradient(colors:[top,bottom],startPoint:.top,endPoint:.bottom),in:RoundedRectangle(cornerRadius:radius,style:.continuous))
            .overlay(RoundedRectangle(cornerRadius:radius,style:.continuous).strokeBorder(LinearGradient(colors:[.white.opacity(hovered ? 0.36:0.28),.white.opacity(0.02)],startPoint:.top,endPoint:.bottom),lineWidth:1))
            .shadow(color:Color.careAccentDeep.opacity(enabled ? (hovered ? 0.34:0.24):0),radius:hovered ? 4:2.5,y:hovered ? 1.5:1)
            .saturation(enabled ? 1:0.2).opacity(enabled ? 1:0.45)
            .scaleEffect(configuration.isPressed ? 0.97:1)
            .careAnimation(CareMotion.quick,value:configuration.isPressed)
            .careAnimation(CareMotion.quick,value:hovered)
            .onHover{hovered=$0}
            .contentShape(RoundedRectangle(cornerRadius:radius,style:.continuous))
    }
}
/// A quiet outlined button for the action next to the primary one.
struct CareQuietButtonStyle:ButtonStyle {
    var size:CareButtonSize = .regular
    init(size:CareButtonSize = .regular) {self.size=size}
    init(large:Bool) {self.size=large ? .large:.regular}
    func makeBody(configuration:Configuration)->some View {CareQuietButtonBody(configuration:configuration,size:size)}
}
private struct CareQuietButtonBody:View {
    let configuration:ButtonStyleConfiguration
    let size:CareButtonSize
    @Environment(\.isEnabled) private var enabled
    @State private var hovered=false
    var body:some View {
        let radius:CGFloat=size == .large ? 10:size == .small ? 7:8
        let font:Font=size == .large ? .body.weight(.medium):size == .small ? .caption.weight(.medium):.callout.weight(.medium)
        let hPad:CGFloat=size == .large ? 18:size == .small ? 10:12
        let vPad:CGFloat=size == .large ? 10:size == .small ? 4.5:6.5
        let fill:Color=configuration.isPressed ? Color.black.opacity(0.055):hovered && enabled ? Color(red:0.968,green:0.970,blue:0.976):Color.white
        return configuration.label.font(font).foregroundStyle(Color.careInk)
            .padding(.horizontal,hPad).padding(.vertical,vPad)
            .background(fill,in:RoundedRectangle(cornerRadius:radius,style:.continuous))
            .overlay(RoundedRectangle(cornerRadius:radius,style:.continuous).strokeBorder(Color.black.opacity(hovered && enabled ? 0.2:0.13),lineWidth:1))
            .shadow(color:.black.opacity(enabled ? (hovered ? 0.06:0.035):0),radius:hovered ? 2:1,y:1).opacity(enabled ? 1:0.45)
            .scaleEffect(configuration.isPressed ? 0.97:1)
            .careAnimation(CareMotion.quick,value:configuration.isPressed)
            .careAnimation(CareMotion.quick,value:hovered)
            .onHover{hovered=$0}
            .contentShape(RoundedRectangle(cornerRadius:radius,style:.continuous))
    }
}
/// A destructive primary button matching CarePrimaryButtonStyle's craft and press feel.
struct CareDangerButtonStyle:ButtonStyle {
    var size:CareButtonSize = .regular
    init(size:CareButtonSize = .regular) {self.size=size}
    init(large:Bool) {self.size=large ? .large:.regular}
    func makeBody(configuration:Configuration)->some View {CareDangerButtonBody(configuration:configuration,size:size)}
}
private struct CareDangerButtonBody:View {
    let configuration:ButtonStyleConfiguration
    let size:CareButtonSize
    @Environment(\.isEnabled) private var enabled
    @State private var hovered=false
    var body:some View {
        let radius:CGFloat=size == .large ? 10:size == .small ? 7:8
        let font:Font=size == .large ? .body.weight(.semibold):size == .small ? .caption.weight(.semibold):.callout.weight(.semibold)
        let hPad:CGFloat=size == .large ? 20:size == .small ? 10:14
        let vPad:CGFloat=size == .large ? 10:size == .small ? 4.5:6.5
        let top=hovered && enabled ? Color(red:0.85,green:0.22,blue:0.17):Color(red:0.80,green:0.20,blue:0.15)
        let bottom=hovered && enabled ? Color(red:0.70,green:0.14,blue:0.10):Color(red:0.66,green:0.12,blue:0.09)
        return configuration.label.font(font).foregroundStyle(.white)
            .padding(.horizontal,hPad).padding(.vertical,vPad)
            .background(LinearGradient(colors:[top,bottom],startPoint:.top,endPoint:.bottom),in:RoundedRectangle(cornerRadius:radius,style:.continuous))
            .overlay(RoundedRectangle(cornerRadius:radius,style:.continuous).strokeBorder(LinearGradient(colors:[.white.opacity(hovered ? 0.34:0.25),.white.opacity(0.02)],startPoint:.top,endPoint:.bottom),lineWidth:1))
            .shadow(color:Color(red:0.66,green:0.12,blue:0.09).opacity(enabled ? (hovered ? 0.34:0.24):0),radius:hovered ? 4:2.5,y:hovered ? 1.5:1)
            .saturation(enabled ? 1:0.2).opacity(enabled ? 1:0.45)
            .scaleEffect(configuration.isPressed ? 0.97:1)
            .careAnimation(CareMotion.quick,value:configuration.isPressed)
            .careAnimation(CareMotion.quick,value:hovered)
            .onHover{hovered=$0}
            .contentShape(RoundedRectangle(cornerRadius:radius,style:.continuous))
    }
}
extension ButtonStyle where Self==CarePrimaryButtonStyle {
    static var carePrimary:CarePrimaryButtonStyle {.init(size:.regular)}
    static var carePrimarySmall:CarePrimaryButtonStyle {.init(size:.small)}
    static var carePrimaryLarge:CarePrimaryButtonStyle {.init(size:.large)}
}
extension ButtonStyle where Self==CareQuietButtonStyle {
    static var careQuiet:CareQuietButtonStyle {.init(size:.regular)}
    static var careQuietSmall:CareQuietButtonStyle {.init(size:.small)}
    static var careQuietLarge:CareQuietButtonStyle {.init(size:.large)}
}
extension ButtonStyle where Self==CareDangerButtonStyle {
    static var careDanger:CareDangerButtonStyle {.init(size:.regular)}
    static var careDangerSmall:CareDangerButtonStyle {.init(size:.small)}
    static var careDangerLarge:CareDangerButtonStyle {.init(size:.large)}
}

/// Small tracked label above a heading.
struct CareEyebrow:View {
    let text:String
    var color:Color = .secondary
    init(_ text:String,color:Color = .secondary) {self.text=text;self.color=color}
    var body:some View {Text(text).font(.system(size:11,weight:.semibold)).tracking(1.2).foregroundStyle(color)}
}

/// The brand mark: a rounded square with the shield glyph.
struct CareMark:View {
    var size:CGFloat=22
    var body:some View {
        RoundedRectangle(cornerRadius:size*0.28,style:.continuous)
            .fill(LinearGradient(colors:[Color(red:0.10,green:0.55,blue:0.51),Color.careAccentDeep],startPoint:.topLeading,endPoint:.bottomTrailing))
            .overlay(RoundedRectangle(cornerRadius:size*0.28,style:.continuous).strokeBorder(.white.opacity(0.18),lineWidth:1))
            .overlay(Image(systemName:"shield.lefthalf.filled").font(.system(size:size*0.52,weight:.semibold)).foregroundStyle(.white))
            .frame(width:size,height:size)
    }
}

/// A spinner arc. It only exists while something runs, so nothing animates at rest.
/// The turn is a Core Animation rotation: the window server plays it, so it stays
/// smooth while the main thread is busy with a command or a redraw.
struct CareSpinner:View {
    var color:Color = .careAccent
    var lineWidth:CGFloat=2
    @Environment(\.accessibilityReduceMotion) private var reduce
    @Environment(\.controlActiveState) private var windowState
    var body:some View {
        ZStack {
            Circle().stroke(color.opacity(0.16),lineWidth:lineWidth)
            CareSpinnerArc(color:NSColor(color),lineWidth:lineWidth,turning:!reduce && windowState != .inactive)
        }
    }
}
private struct CareSpinnerArc:NSViewRepresentable {
    let color:NSColor
    let lineWidth:CGFloat
    let turning:Bool
    final class ArcView:NSView {
        let arc=CAShapeLayer()
        var turning=false {didSet {if turning != oldValue {apply()}}}
        override init(frame:NSRect) {
            super.init(frame:frame);wantsLayer=true
            arc.fillColor=nil;arc.lineCap = .round;arc.strokeStart=0;arc.strokeEnd=0.3;layer?.addSublayer(arc)
        }
        required init?(coder:NSCoder) {nil}
        override func layout() {
            super.layout()
            CATransaction.begin();CATransaction.setDisableActions(true)
            let side=min(bounds.width,bounds.height)
            arc.bounds=CGRect(x:0,y:0,width:side,height:side);arc.position=CGPoint(x:bounds.midX,y:bounds.midY)
            // Starts at twelve o'clock and runs clockwise, like the static arc it replaces.
            let path=CGMutablePath();path.addArc(center:CGPoint(x:side/2,y:side/2),radius:side/2,startAngle:.pi/2,endAngle:.pi/2-2 * .pi,clockwise:true);arc.path=path
            CATransaction.commit()
        }
        // Layers drop their animations when the view leaves a window; start again on return.
        override func viewDidMoveToWindow() {super.viewDidMoveToWindow();apply()}
        func apply() {
            arc.removeAnimation(forKey:"turn")
            guard turning,window != nil else{return}
            let turn=CABasicAnimation(keyPath:"transform.rotation.z")
            turn.fromValue=0;turn.toValue = -2*Double.pi;turn.duration=0.85;turn.repeatCount = .infinity;turn.isRemovedOnCompletion=false
            arc.add(turn,forKey:"turn")
        }
    }
    func makeNSView(context:Context)->ArcView {let view=ArcView();update(view);return view}
    func updateNSView(_ view:ArcView,context:Context) {update(view)}
    private func update(_ view:ArcView) {
        CATransaction.begin();CATransaction.setDisableActions(true)
        view.arc.strokeColor=color.cgColor;view.arc.lineWidth=lineWidth
        CATransaction.commit()
        view.turning=turning
    }
}

/// Content that depends on the current time. `Controller.refreshPresentation` redraws the page
/// whenever a time-derived result changes, so nothing here needs its own per-second timer.
struct CareNow<Content:View>:View {
    @ViewBuilder let content:(Date)->Content
    var body:some View {content(Date())}
}

/// The status mark of an environment: ring and core. Entering the good state
/// sends one ripple; a running check shows the spinner arc.
struct CareOrb:View {
    let tone:CareTone
    var size:CGFloat=44
    @Environment(\.accessibilityReduceMotion) private var reduce
    @State private var rippleScale:CGFloat=1
    @State private var rippleOpacity:Double=0
    var body:some View {
        let color:Color=tone == .neutral ? Color.black.opacity(0.32):tone.color
        let stroke=max(2,size*0.07)
        ZStack {
            Circle().stroke(color,lineWidth:1.5).scaleEffect(rippleScale).opacity(rippleOpacity)
            if tone == .active {CareSpinner(color:color,lineWidth:stroke)}
            else {Circle().stroke(color.opacity(tone == .neutral ? 0.45:1),lineWidth:stroke)}
            Circle().fill(color).frame(width:size*0.44,height:size*0.44).scaleEffect(tone == .good ? 1:tone == .neutral ? 0.78:0.9)
                .overlay {
                    let symbol:String = tone == .good ? "checkmark":tone == .danger || tone == .attention ? "exclamationmark":tone == .active ? "bolt.fill":"pause.fill"
                    Image(systemName:symbol)
                        .font(.system(size:size*0.20,weight:.bold))
                        .foregroundStyle(.white.opacity(tone == .neutral ? 0.85:0.96))
                        .contentTransition(.symbolEffect(.replace))
                }
        }.frame(width:size,height:size)
            .careAnimation(CareMotion.gentle,value:tone)
            .onChange(of:tone) {_,value in
                guard value == .good,!reduce else{return}
                rippleScale=1;rippleOpacity=0.55
                withAnimation(.easeOut(duration:0.9)) {rippleScale=1.7;rippleOpacity=0}
            }
            .accessibilityHidden(true)
    }
}

private struct CareCheckShape:Shape {
    func path(in rect:CGRect)->Path {
        var p=Path();let w=rect.width,h=rect.height
        p.move(to:CGPoint(x:w*0.29,y:h*0.52));p.addLine(to:CGPoint(x:w*0.44,y:h*0.67));p.addLine(to:CGPoint(x:w*0.72,y:h*0.36))
        return p
    }
}
enum CareStepState {case waiting,running,done,failed}
/// Step marker of a checklist. The check mark draws itself once when the step completes.
struct CareStepMark:View {
    let state:CareStepState
    var size:CGFloat=20
    var body:some View {
        ZStack {
            switch state {
            case .waiting:Circle().strokeBorder(Color.black.opacity(0.16),lineWidth:1.5)
            case .running:CareSpinner(lineWidth:2)
            case .failed:Circle().fill(CareTone.danger.color);Image(systemName:"exclamationmark").font(.system(size:size*0.55,weight:.bold)).foregroundStyle(.white)
            case .done:Circle().fill(Color.careAccent)
            }
            CareCheckShape().trim(from:0,to:state == .done ? 1:0)
                .stroke(.white,style:StrokeStyle(lineWidth:size*0.1,lineCap:.round,lineJoin:.round))
                .careAnimation(.easeOut(duration:0.28).delay(0.06),value:state)
        }.frame(width:size,height:size)
            .scaleEffect(state == .done ? 1.0 : state == .running ? 1.0 : 0.96)
            .careAnimation(CareMotion.snappy,value:state)
            .accessibilityHidden(true)
    }
}

struct CareChecklistItem:Identifiable {
    let id:String
    let title:String
    let detail:String
    let state:CareStepState
}
/// The one checklist for work that runs several steps after one confirmation: first setup, an update
/// restart and a saved change. A thin bar on top shows how far it got (including sub-step download
/// fraction when available); `accessory` adds a reason or an action under one row, so the problem
/// and its fix stay where they happened.
struct CareChecklist<Accessory:View>:View {
    let items:[CareChecklistItem]
    var activeProgress:Double? = nil
    @ViewBuilder var accessory:(CareChecklistItem)->Accessory
    var body:some View {
        let done=items.filter{$0.state == .done}.count
        let hasRunning=items.contains{$0.state == .running}
        let sub:Double=hasRunning ? min(0.95,max(0,activeProgress ?? 0)):0
        let fraction:CGFloat=items.isEmpty ? 0:min(1,max(0,CGFloat(Double(done)+sub)/CGFloat(items.count)))
        let failed=items.contains{$0.state == .failed}
        VStack(spacing:0) {
            ZStack(alignment:.leading) {
                Rectangle().fill(Color.black.opacity(0.05))
                Rectangle().fill(failed ? CareTone.danger.color:Color.careAccent).scaleEffect(x:fraction,y:1,anchor:.leading).careAnimation(CareMotion.gentle,value:fraction)
            }.frame(height:3)
            ForEach(Array(items.enumerated()),id:\.element.id) {index,item in
                if index>0 {Rectangle().fill(Color.careHairline).frame(height:1).padding(.leading,48)}
                HStack(alignment:.top,spacing:12) {
                    CareStepMark(state:item.state,size:20).padding(.top,1)
                    VStack(alignment:.leading,spacing:6) {
                        VStack(alignment:.leading,spacing:3) {
                            Text(item.title).font(.system(size:14,weight:.semibold)).foregroundStyle(Color.careInk)
                            Text(item.detail).font(.callout).foregroundStyle(item.state == .failed ? CareTone.danger.color:Color.secondary).fixedSize(horizontal:false,vertical:true).contentTransition(.opacity)
                        }
                        accessory(item)
                    }
                    Spacer(minLength:8)
                    Text(item.state == .done ? "完成":item.state == .running ? "进行中":item.state == .failed ? "需要处理":"").font(.caption).foregroundStyle(item.state == .failed ? CareTone.danger.color:item.state == .running ? Color.careAccent:Color.secondary)
                }.padding(.horizontal,16).padding(.vertical,13)
                    .background(item.state == .failed ? CareTone.danger.color.opacity(0.035):Color.clear)
                    .opacity(item.state == .waiting ? 0.55:1).careAnimation(CareMotion.gentle,value:item.state)
                    .accessibilityElement(children:.combine)
            }
        }.clipShape(RoundedRectangle(cornerRadius:14,style:.continuous)).careSurface(radius:14,lifted:true)
    }
}
extension CareChecklist where Accessory==EmptyView {
    init(items:[CareChecklistItem],activeProgress:Double?=nil) {self.items=items;self.activeProgress=activeProgress;self.accessory={_ in EmptyView()}}
}

/// Real visual state of a route topology: idle, actively probing a hop, verified live,
/// or circuit-broken at the failing hop.
enum CareRouteState:Equatable {
    case idle
    case probing(activeHop:Int)
    case live
    case blocked(failedHop:Int)
}

/// Core Animation horizontal light pulse for an actively probing route segment.
/// Mounted only while probing and window is active; zero CPU at rest and respects Reduce Motion.
private struct CareRoutePulse:View {
    let color:Color
    @Environment(\.accessibilityReduceMotion) private var reduce
    @Environment(\.controlActiveState) private var windowState
    var body:some View {
        CareRoutePulseView(color:NSColor(color),active:!reduce && windowState != .inactive)
            .clipShape(Capsule())
    }
}
private struct CareRoutePulseView:NSViewRepresentable {
    let color:NSColor
    let active:Bool
    final class PulseView:NSView {
        let shimmer=CAGradientLayer()
        var active=false {didSet {if active != oldValue {apply()}}}
        override init(frame:NSRect) {
            super.init(frame:frame);wantsLayer=true
            layer?.masksToBounds=true
            shimmer.startPoint=CGPoint(x:0,y:0.5);shimmer.endPoint=CGPoint(x:1,y:0.5)
            layer?.addSublayer(shimmer)
        }
        required init?(coder:NSCoder) {nil}
        override func layout() {
            super.layout()
            CATransaction.begin();CATransaction.setDisableActions(true)
            let w=max(16,bounds.width*0.55)
            shimmer.frame=CGRect(x:-w,y:0,width:w,height:bounds.height)
            CATransaction.commit()
            apply()
        }
        override func viewDidMoveToWindow() {super.viewDidMoveToWindow();apply()}
        func apply() {
            shimmer.removeAnimation(forKey:"sweep")
            guard active,window != nil,bounds.width>0 else {shimmer.opacity=0;return}
            shimmer.opacity=1
            let w=max(16,bounds.width*0.55)
            let anim=CABasicAnimation(keyPath:"position.x")
            anim.fromValue = -w/2;anim.toValue=bounds.width+w/2
            anim.duration=1.15;anim.repeatCount = .infinity;anim.isRemovedOnCompletion=false
            anim.timingFunction=CAMediaTimingFunction(name:.easeInEaseOut)
            shimmer.add(anim,forKey:"sweep")
        }
    }
    func makeNSView(context:Context)->PulseView {let v=PulseView();update(v);return v}
    func updateNSView(_ v:PulseView,context:Context) {update(v)}
    private func update(_ v:PulseView) {
        CATransaction.begin();CATransaction.setDisableActions(true)
        let c=color.cgColor
        v.shimmer.colors=[c.copy(alpha:0)!,c.copy(alpha:0.85)!,NSColor.white.withAlphaComponent(0.95).cgColor,c.copy(alpha:0.85)!,c.copy(alpha:0)!]
        v.shimmer.locations=[0,0.3,0.5,0.7,1]
        CATransaction.commit()
        v.active=active
    }
}

/// Lightweight floating confirmation pill for instant actions (copy, pin, discard).
/// Never replaces error banners and does not intercept pointer events.
struct CareToast:View {
    let message:String
    var icon:String="checkmark.circle.fill"
    var body:some View {
        HStack(spacing:8) {
            Image(systemName:icon).font(.callout).foregroundStyle(Color(red:0.25,green:0.82,blue:0.76))
            Text(message).font(.callout.weight(.medium)).foregroundStyle(.white)
        }
        .padding(.horizontal,16).padding(.vertical,9)
        .background(Color.careInk.opacity(0.92),in:Capsule())
        .overlay(Capsule().strokeBorder(.white.opacity(0.12),lineWidth:1))
        .shadow(color:.black.opacity(0.16),radius:10,y:4)
        .allowsHitTesting(false)
    }
}

/// 本机 → [中转] → 节点 → Claude as one line.
/// Supports live trace animation, probing light-pulse progression, circuit-breaker failure highlight,
/// and optional per-hop tap interaction so the visual line doubles as a diagnostic map.
struct CareRouteLine:View {
    let hops:[String]
    let state:CareRouteState
    var emphasis:Int? = nil
    var onSelectHop:((Int)->Void)? = nil
    @State private var hoveredHop:Int? = nil

    init(hops:[String],live:Bool,emphasis:Int? = nil) {
        self.hops=hops;self.state=live ? .live:.idle;self.emphasis=emphasis;self.onSelectHop=nil
    }
    init(hops:[String],state:CareRouteState,emphasis:Int? = nil,onSelectHop:((Int)->Void)? = nil) {
        self.hops=hops;self.state=state;self.emphasis=emphasis;self.onSelectHop=onSelectHop
    }

    var body:some View {
        HStack(spacing:0) {
            ForEach(Array(hops.enumerated()),id:\.offset) {index,hop in
                if index>0 {segment(leadingTo:index)}
                hopView(index:index,label:hop)
            }
        }.accessibilityElement(children:onSelectHop==nil ? .combine:.contain)
    }

    private func segment(leadingTo index:Int)->some View {
        let filled:CGFloat
        let tint:Color
        let broken:Bool
        let pulsing:Bool
        switch state {
        case .idle:
            filled=0;tint = .careAccent;broken=false;pulsing=false
        case .live:
            filled=1;tint = .careAccent;broken=false;pulsing=false
        case .probing(let active):
            let target=max(1,active)
            filled=index<=active ? 1:0;tint=CareTone.active.color;broken=false;pulsing=index<=target
        case .blocked(let failed):
            broken=index==failed
            filled=index<failed ? 1:0
            tint=index<failed ? CareTone.neutral.color.opacity(0.45):CareTone.danger.color
            pulsing=false
        }
        return ZStack(alignment:.center) {
            ZStack(alignment:.leading) {
                Capsule().fill(broken ? CareTone.danger.color.opacity(0.22):Color.black.opacity(0.09))
                Capsule().fill(tint.opacity(pulsing ? 0.55:1)).scaleEffect(x:filled,y:1,anchor:.leading)
                    .careAnimation(.easeOut(duration:0.42).delay(state == .live ? Double(index-1)*0.22:0),value:state)
                if pulsing {CareRoutePulse(color:CareTone.active.color)}
            }.frame(height:pulsing ? 2.5:2)
            if broken {
                Image(systemName:"xmark.circle.fill")
                    .font(.system(size:12,weight:.bold))
                    .foregroundStyle(CareTone.danger.color)
                    .background(Color.white,in:Circle())
                    .transition(.scale.combined(with:.opacity))
            }
        }.frame(minWidth:22,idealWidth:44,maxWidth:56).padding(.horizontal,2).careAnimation(CareMotion.snappy,value:broken)
    }

    @ViewBuilder private func hopView(index:Int,label:String)->some View {
        let isLiveEmphasis = state == .live && index == emphasis
        let isProbingHop:Bool = {if case .probing(let active)=state {return index==active};return false}()
        let isBlockedHop:Bool = {if case .blocked(let failed)=state {return index==failed};return false}()
        let isHovered = onSelectHop != nil && hoveredHop == index

        let fg:Color = isBlockedHop ? CareTone.danger.color : isProbingHop ? CareTone.active.color : isLiveEmphasis ? .careAccent : Color.careInk.opacity(0.84)
        let bg:Color = isBlockedHop ? CareTone.danger.color.opacity(isHovered ? 0.12:0.07) : isProbingHop ? CareTone.active.color.opacity(isHovered ? 0.10:0.06) : isHovered ? Color.black.opacity(0.04) : Color.white
        let border:Color = isBlockedHop ? CareTone.danger.color.opacity(0.55) : isProbingHop ? CareTone.active.color.opacity(0.5) : isLiveEmphasis ? Color.careAccent.opacity(0.48) : isHovered ? Color.black.opacity(0.22) : Color.black.opacity(0.11)

        let pill = HStack(spacing:5) {
            if isProbingHop {CareSpinner(color:CareTone.active.color,lineWidth:1.6).frame(width:10,height:10)}
            else if isBlockedHop {Image(systemName:"exclamationmark.triangle.fill").font(.system(size:9.5)).foregroundStyle(CareTone.danger.color)}
            Text(label).font(.caption.weight((isLiveEmphasis || isBlockedHop || isProbingHop) ? .semibold:.regular)).lineLimit(1).truncationMode(.middle)
        }
            .foregroundStyle(fg)
            .padding(.horizontal,11).padding(.vertical,5)
            .background(bg,in:Capsule())
            .overlay(Capsule().strokeBorder(border,lineWidth:(isBlockedHop || isProbingHop) ? 1.25:1))
            .careAnimation(CareMotion.gentle,value:state)
            .careAnimation(CareMotion.quick,value:isHovered)
            .layoutPriority(index==emphasis ? 0:1)

        if let onSelectHop {
            Button {onSelectHop(index)} label:{pill.contentShape(Capsule())}
                .buttonStyle(.plain)
                .onHover{hoveredHop=$0 ? index:(hoveredHop==index ? nil:hoveredHop)}
                .accessibilityLabel(label+(isBlockedHop ? "，连接在此处暂停":isProbingHop ? "，正在检查":""))
        } else {
            pill
        }
    }
}

/// Structured confirmation sheet for multi-step or high-impact actions.
/// Replaces dense 200-character system alerts with scannable steps, preserved guarantees and callouts.
struct CareConfirmSheet:View {
    let icon:String
    let tone:CareTone
    let title:String
    let lead:String
    let steps:[String]
    let preserved:[String]
    var cautionTitle:String=""
    var cautionBody:String=""
    var compareKept:[String]=[]
    var compareChanged:[String]=[]
    var secondaryLabel:String=""
    var secondaryAction:(()->Void)? = nil
    let confirmLabel:String
    let onCancel:()->Void
    let onConfirm:()->Void

    var body:some View {
        CareSheet(title:title,lead:lead,width:520) {
            VStack(alignment:.leading,spacing:14) {
                if !steps.isEmpty {
                    VStack(alignment:.leading,spacing:8) {
                        CareEyebrow("将依次执行")
                        VStack(alignment:.leading,spacing:0) {
                            ForEach(Array(steps.enumerated()),id:\.offset) {index,step in
                                if index>0 {Divider().padding(.leading,38)}
                                HStack(spacing:10) {
                                    Text("\(index+1)").font(.caption2.weight(.bold)).foregroundStyle(Color.careAccent)
                                        .frame(width:20,height:20).background(Color.careAccent.opacity(0.11),in:Circle())
                                    Text(step).font(.callout).foregroundStyle(Color.careInk)
                                    Spacer(minLength:0)
                                }.padding(.horizontal,12).padding(.vertical,8)
                            }
                        }.careSurface(radius:10)
                    }
                }
                if !compareKept.isEmpty || !compareChanged.isEmpty {
                    HStack(alignment:.top,spacing:10) {
                        if !compareKept.isEmpty {
                            VStack(alignment:.leading,spacing:6) {
                                Label("仍然核查",systemImage:"checkmark.shield.fill").font(.caption.weight(.semibold)).foregroundStyle(Color.careAccent)
                                ForEach(compareKept,id:\.self) {item in
                                    Text("• "+item).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
                                }
                            }.padding(12).frame(maxWidth:.infinity,alignment:.leading)
                                .background(Color.careAccent.opacity(0.06),in:RoundedRectangle(cornerRadius:10,style:.continuous))
                        }
                        if !compareChanged.isEmpty {
                            VStack(alignment:.leading,spacing:6) {
                                Label("不再核实",systemImage:"exclamationmark.triangle.fill").font(.caption.weight(.semibold)).foregroundStyle(CareTone.attention.color)
                                ForEach(compareChanged,id:\.self) {item in
                                    Text("• "+item).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
                                }
                            }.padding(12).frame(maxWidth:.infinity,alignment:.leading)
                                .background(CareTone.attention.color.opacity(0.08),in:RoundedRectangle(cornerRadius:10,style:.continuous))
                        }
                    }
                }
                if !preserved.isEmpty {
                    VStack(alignment:.leading,spacing:6) {
                        CareEyebrow("保持不变")
                        CareFlow(spacing:6) {
                            ForEach(preserved,id:\.self) {item in
                                HStack(spacing:5) {
                                    Image(systemName:"checkmark.circle.fill").font(.caption2).foregroundStyle(Color.careAccent)
                                    Text(item).font(.caption).foregroundStyle(Color.careInk)
                                }.padding(.horizontal,9).padding(.vertical,4.5)
                                    .background(Color.careAccent.opacity(0.07),in:Capsule())
                            }
                        }
                    }
                }
                if !cautionBody.isEmpty {
                    HStack(alignment:.top,spacing:10) {
                        Image(systemName:tone == .danger ? "exclamationmark.octagon.fill":"exclamationmark.triangle.fill")
                            .font(.callout).foregroundStyle(tone == .danger ? CareTone.danger.color:CareTone.attention.color).padding(.top,1)
                        VStack(alignment:.leading,spacing:3) {
                            if !cautionTitle.isEmpty {Text(cautionTitle).font(.callout.weight(.semibold)).foregroundStyle(Color.careInk)}
                            Text(cautionBody).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
                        }
                    }.padding(12).frame(maxWidth:.infinity,alignment:.leading)
                        .background((tone == .danger ? CareTone.danger.color:CareTone.attention.color).opacity(0.07),in:RoundedRectangle(cornerRadius:10,style:.continuous))
                }
            }
        } footer: {
            Button("取消",action:onCancel).buttonStyle(.careQuiet).keyboardShortcut(.cancelAction)
            Spacer(minLength:8)
            if !secondaryLabel.isEmpty,let secondaryAction {
                Button(secondaryLabel,action:secondaryAction).buttonStyle(.careQuiet)
            }
            if tone == .danger {
                Button(confirmLabel,action:onConfirm).buttonStyle(.careDanger).keyboardShortcut(.defaultAction)
            } else {
                Button(confirmLabel,action:onConfirm).buttonStyle(.carePrimary).keyboardShortcut(.defaultAction)
            }
        }
    }
}

/// Wrapping row for chips.
struct CareFlow:Layout {
    var spacing:CGFloat=6
    func sizeThatFits(proposal:ProposedViewSize,subviews:Subviews,cache:inout ())->CGSize {arrange(proposal.width ?? .infinity,subviews).size}
    func placeSubviews(in bounds:CGRect,proposal:ProposedViewSize,subviews:Subviews,cache:inout ()) {
        let points=arrange(bounds.width,subviews).points
        for (index,point) in points.enumerated() {subviews[index].place(at:CGPoint(x:bounds.minX+point.x,y:bounds.minY+point.y),proposal:.unspecified)}
    }
    private func arrange(_ width:CGFloat,_ subviews:Subviews)->(size:CGSize,points:[CGPoint]) {
        var x:CGFloat=0,y:CGFloat=0,row:CGFloat=0,widest:CGFloat=0
        var points:[CGPoint]=[]
        for view in subviews {
            let size=view.sizeThatFits(.unspecified)
            if x>0 && x+size.width>width {x=0;y+=row+spacing;row=0}
            points.append(CGPoint(x:x,y:y));x+=size.width+spacing;row=max(row,size.height);widest=max(widest,x-spacing)
        }
        return (CGSize(width:widest,height:y+row),points)
    }
}
/// A selectable chip. `suggested` is a dashed proposal that still needs a click.
struct CareChip:View {
    let title:String
    var selected=false
    var suggested=false
    let action:()->Void
    var body:some View {
        Button(action:action) {
            Text(title).font(.callout.weight(selected ? .semibold:.regular)).foregroundStyle(selected ? Color.white:suggested ? Color.careAccent:Color.careInk)
                .padding(.horizontal,11).padding(.vertical,4.5)
                .background(selected ? Color.careAccent:Color.white,in:Capsule())
                .overlay(Capsule().strokeBorder(selected ? Color.clear:suggested ? Color.careAccent:Color.black.opacity(0.13),style:StrokeStyle(lineWidth:1,dash:suggested ? [3.5,2.5]:[])))
                .contentShape(Capsule())
        }.buttonStyle(.plain).careAnimation(CareMotion.quick,value:selected).accessibilityAddTraits(selected ? .isSelected:[])
    }
}

/// One choice of a `CareOptionCards` group. `path` draws a short route ("Mac → 中转 → 出口").
struct CareOption<ID:Hashable>:Identifiable {
    let id:ID
    let title:String
    var icon:String="circle"
    var caption:String=""
    var badge:String?=nil
    var path:[String]=[]
    var caution=false
    var enabled=true
}

/// Mutually exclusive choices shown as cards: the current state is the highlighted card and
/// clicking another card asks for that change (the caller keeps every confirmation and check).
/// Presentation only: never treat the selection as applied until the backend reports it.
struct CareOptionCards<ID:Hashable>:View {
    let options:[CareOption<ID>]
    let selected:ID?
    var disabled=false
    var pending:ID?=nil
    let onSelect:(ID)->Void
    @State private var hovered:ID?=nil
    @Namespace private var selectionNS
    var body:some View {
        HStack(alignment:.top,spacing:8) {
            ForEach(options) {option in card(option)}
        }
        .padding(.horizontal,CareMetrics.rowInset)
        .padding(.vertical,12)
        .careAnimation(CareMotion.snappy,value:selected)
    }
    @ViewBuilder private func card(_ option:CareOption<ID>)->some View {
        let isSelected=option.id==selected
        let isPending=option.id==pending && !isSelected
        let off=disabled || !option.enabled
        let isHovered=hovered==option.id && !isSelected && !off
        let tint:Color=option.caution ? CareTone.attention.color:Color.careAccent
        Button {
            if !isSelected {onSelect(option.id)}
        } label:{
            VStack(alignment:.leading,spacing:6) {
                HStack(spacing:6) {
                    Image(systemName:option.icon).font(.system(size:13,weight:.semibold)).foregroundStyle(isSelected ? tint:.secondary)
                    Text(option.title).font(.system(size:13,weight:.semibold)).foregroundStyle(Color.careInk).lineLimit(1)
                    if let badge=option.badge {
                        Text(badge).font(.system(size:10,weight:.semibold)).foregroundStyle(tint)
                            .padding(.horizontal,5).padding(.vertical,1.5)
                            .background(tint.opacity(0.12),in:Capsule())
                    }
                    Spacer(minLength:2)
                    if isPending {CareSpinner(color:tint,lineWidth:1.6).frame(width:12,height:12)}
                    else if isSelected {Image(systemName:"checkmark.circle.fill").font(.system(size:13)).foregroundStyle(tint).transition(.scale.combined(with:.opacity))}
                }
                if !option.caption.isEmpty {
                    Text(option.caption).font(.caption).foregroundStyle(.secondary).lineLimit(2).fixedSize(horizontal:false,vertical:true)
                }
                if !option.path.isEmpty {
                    HStack(spacing:3) {
                        ForEach(Array(option.path.enumerated()),id:\.offset) {i,step in
                            if i>0 {Image(systemName:"arrow.right").font(.system(size:8,weight:.bold)).foregroundStyle(.tertiary)}
                            Text(step).font(.system(size:10,weight:.medium)).foregroundStyle(isSelected ? tint:.secondary)
                                .padding(.horizontal,5).padding(.vertical,2)
                                .background((isSelected ? tint:Color.secondary).opacity(0.1),in:RoundedRectangle(cornerRadius:4,style:.continuous))
                                .lineLimit(1)
                        }
                    }
                }
            }
            .padding(10)
            .frame(maxWidth:.infinity,minHeight:64,alignment:.topLeading)
            .background {
                ZStack {
                    RoundedRectangle(cornerRadius:8,style:.continuous).fill(isHovered ? Color.black.opacity(0.035):Color.black.opacity(0.015))
                    if isSelected {
                        RoundedRectangle(cornerRadius:8,style:.continuous)
                            .fill(tint.opacity(0.085))
                            .overlay(RoundedRectangle(cornerRadius:8,style:.continuous).strokeBorder(tint.opacity(0.65),lineWidth:1.5))
                            .matchedGeometryEffect(id:"careOptionSelected",in:selectionNS)
                    } else {
                        RoundedRectangle(cornerRadius:8,style:.continuous)
                            .strokeBorder(isHovered ? Color.black.opacity(0.15):Color.careHairline,lineWidth:1)
                    }
                }
            }
            .contentShape(RoundedRectangle(cornerRadius:8,style:.continuous))
            .opacity(off && !isSelected ? 0.55:1)
            .careAnimation(CareMotion.quick,value:isHovered)
        }
        .buttonStyle(CareCardPressStyle())
        .disabled(off)
        .onHover {inside in hovered=inside ? option.id:(hovered==option.id ? nil:hovered)}
        .accessibilityLabel(option.title)
        .accessibilityAddTraits(isSelected ? .isSelected:[])
    }
}
private struct CareCardPressStyle:ButtonStyle {
    func makeBody(configuration:Configuration)->some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? 0.985:1)
            .careAnimation(CareMotion.quick,value:configuration.isPressed)
    }
}

/// Visual download/preparation progress bar: determinate bar with rolling numeric percentage,
/// or Core Animation one-way sweep when indeterminate. Zero CPU when inactive or unmounted.
struct CareDownloadProgressBar:View {
    let title:String
    var detail:String=""
    var fraction:Double? = nil
    var active:Bool = true
    var tone:CareTone = .active
    var body:some View {
        let clamped=fraction.map{min(1,max(0,$0))}
        let color:Color=tone == .good ? Color.careAccent:tone.color
        VStack(alignment:.leading,spacing:6) {
            HStack(spacing:8) {
                if active {CareSpinner(color:color,lineWidth:1.7).frame(width:12,height:12)}
                Text(title).font(.caption.weight(.medium)).foregroundStyle(Color.careInk).lineLimit(1).truncationMode(.tail)
                Spacer(minLength:8)
                if let clamped {
                    Text("\(Int((clamped*100).rounded()))%")
                        .font(.system(.caption,design:.monospaced).weight(.semibold))
                        .foregroundStyle(color)
                        .contentTransition(.numericText())
                }
            }
            GeometryReader {geo in
                ZStack(alignment:.leading) {
                    Capsule().fill(Color.black.opacity(0.06))
                    if let clamped {
                        let fillWidth=max(8,geo.size.width*CGFloat(clamped))
                        Capsule().fill(LinearGradient(colors:[color.opacity(0.85),color],startPoint:.leading,endPoint:.trailing))
                            .frame(width:fillWidth)
                            .overlay {if active && clamped < 0.995 {CareRoutePulse(color:color)}}
                            .careAnimation(CareMotion.snappy,value:clamped)
                    } else if active {
                        CareRoutePulse(color:color).opacity(0.85)
                    }
                }
            }.frame(height:6).clipShape(Capsule())
            if !detail.isEmpty {
                Text(detail).font(.caption2).foregroundStyle(.secondary).lineLimit(2).fixedSize(horizontal:false,vertical:true)
            }
        }
    }
}

/// One stacked horizontal bar with a legend: how a total splits into parts. Empty parts are omitted.
struct CareUsageBar:View {
    let segments:[(String,Int64,Color)]
    let format:(Int64)->String
    var body:some View {
        let parts=segments.filter{$0.1>0}
        let total=max(1,parts.reduce(Int64(0)){$0+$1.1})
        VStack(alignment:.leading,spacing:8) {
            GeometryReader {geo in
                HStack(spacing:1.5) {
                    ForEach(Array(parts.enumerated()),id:\.offset) {_,p in
                        Rectangle().fill(p.2).frame(width:max(3,geo.size.width*CGFloat(Double(p.1)/Double(total))-1.5))
                    }
                }.frame(width:geo.size.width,alignment:.leading).clipShape(RoundedRectangle(cornerRadius:4,style:.continuous))
            }.frame(height:10)
            CareFlow(spacing:12) {
                ForEach(Array(parts.enumerated()),id:\.offset) {_,p in
                    HStack(spacing:5) {
                        RoundedRectangle(cornerRadius:2).fill(p.2).frame(width:9,height:9)
                        Text(p.0).font(.caption)
                        Text(format(p.1)).font(.caption).foregroundStyle(.secondary)
                    }
                }
            }
        }
        .padding(.horizontal,CareMetrics.rowInset).padding(.vertical,12)
        .accessibilityElement(children:.combine)
    }
}

/// A segmented choice inside a row: shows the current value and changes it with one click.
struct CareSegmented<ID:Hashable>:View {
    let title:String
    let options:[(ID,String)]
    let selected:ID
    var disabled=false
    var width:CGFloat=240
    let onSelect:(ID)->Void
    var body:some View {
        Picker(title,selection:Binding(get:{selected},set:{if $0 != selected {onSelect($0)}})) {
            ForEach(Array(options.enumerated()),id:\.offset) {_,o in Text(o.1).tag(o.0)}
        }.labelsHidden().pickerStyle(.segmented).frame(maxWidth:width).disabled(disabled).accessibilityLabel(title)
    }
}

/// Step progress for a multi-part preparation: done ✓, current (spinner when running), todo.
struct CareStepTrack:View {
    struct Step:Identifiable {let id:String;let title:String;let done:Bool;var detail:String=""}
    let steps:[Step]
    var running=false
    var body:some View {
        let current=steps.firstIndex{!$0.done}
        HStack(alignment:.top,spacing:0) {
            ForEach(Array(steps.enumerated()),id:\.element.id) {i,step in
                if i>0 {
                    Rectangle().fill(steps[i-1].done ? Color.careAccent.opacity(0.6):Color.careHairline)
                        .frame(height:2).frame(maxWidth:.infinity).padding(.top,10)
                }
                VStack(spacing:5) {
                    ZStack {
                        Circle().fill(step.done ? Color.careAccent:i==current ? Color.careAccent.opacity(0.14):Color.black.opacity(0.05)).frame(width:22,height:22)
                        if step.done {Image(systemName:"checkmark").font(.system(size:10,weight:.bold)).foregroundStyle(.white)}
                        else if i==current && running {ProgressView().controlSize(.mini)}
                        else {Text("\(i+1)").font(.system(size:10,weight:.semibold)).foregroundStyle(i==current ? Color.careAccent:.secondary)}
                    }
                    Text(step.title).font(.caption.weight(i==current ? .semibold:.regular)).foregroundStyle(step.done || i==current ? Color.careInk:.secondary).lineLimit(1)
                    if !step.detail.isEmpty {Text(step.detail).font(.system(size:10)).foregroundStyle(.secondary).lineLimit(2).multilineTextAlignment(.center).frame(maxWidth:140)}
                }.fixedSize(horizontal:true,vertical:false)
            }
        }
        .padding(.horizontal,CareMetrics.rowInset).padding(.vertical,12)
        .accessibilityElement(children:.combine)
    }
}
