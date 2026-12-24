// Draws the background of Pill's disk-image window, at 1x and 2x, as PNGs:
//
//   swift render-background.swift <font.woff2> <out@1x.png> <out@2x.png>
//
// Run by generate-bg.sh, which joins the two into background.tiff. Vector
// only (CoreGraphics and CoreText), flat as the brand asks (no gradient,
// glow, shadow or border; surfaces part by a tone step): the whole pill.dev
// wordmark from its stroke geometry (pill-dev-wordmark-on-light.svg,
// viewBox 0 4 679.71 252), two Paper 2 drop zones on Paper, one Signal
// arrow and one Graphite line of Instrument Sans. Every number here is in
// points of the window's 660 x 440 canvas; make-macos-dmg.sh puts the
// icons' centres at the drop zones' (180, 208) and (480, 208).
import AppKit
import CoreText
import Foundation

let W: CGFloat = 660, H: CGFloat = 440
let iconY: CGFloat = 208, appX: CGFloat = 180, appsX: CGFloat = 480

func rgb(_ hex: UInt32, _ a: CGFloat = 1) -> CGColor {
  CGColor(srgbRed: CGFloat((hex >> 16) & 0xff) / 255, green: CGFloat((hex >> 8) & 0xff) / 255,
          blue: CGFloat(hex & 0xff) / 255, alpha: a)
}

// The brand's Ink, Signal (the wordmark's tail and the arrow alike), Paper,
// Paper 2 and Graphite.
let ink = rgb(0x121311), signal = rgb(0xff4019)
let paper = rgb(0xf4f4f1), paper2 = rgb(0xe7e7e2), graphite = rgb(0x5a5c54)

let args = CommandLine.arguments
guard args.count == 4 else {
  FileHandle.standardError.write("usage: render-background.swift <font.woff2> <1x.png> <2x.png>\n".data(using: .utf8)!)
  exit(2)
}

// Instrument Sans (the site's and the app's face), at a given weight.
func font(_ size: CGFloat, weight: CGFloat) -> CTFont {
  guard let data = try? Data(contentsOf: URL(fileURLWithPath: args[1])) as CFData,
        let descs = CTFontManagerCreateFontDescriptorsFromData(data) as? [CTFontDescriptor],
        let base = descs.first else {
    FileHandle.standardError.write("cannot read the font \(args[1])\n".data(using: .utf8)!)
    exit(1)
  }
  let wght = 0x7767_6874 // 'wght'
  let d = CTFontDescriptorCreateCopyWithAttributes(base, [
    kCTFontVariationAttribute: [wght: weight],
  ] as CFDictionary)
  return CTFontCreateWithFontDescriptor(d, size, nil)
}

func draw(_ cg: CGContext) {
  cg.setFillColor(paper)
  cg.fill(CGRect(x: 0, y: 0, width: W, height: H))

  // The pill.dev wordmark, whole: viewBox units, 28-unit strokes, 30 points
  // tall (82 wide), centred.
  cg.saveGState()
  let s: CGFloat = 0.12
  cg.translateBy(x: ((W - 679.71 * s) / 2).rounded(), y: 44 - 4 * s)
  cg.scaleBy(x: s, y: s)
  cg.setLineWidth(28)
  cg.setStrokeColor(ink)
  cg.setFillColor(ink)
  func dot(_ x: CGFloat, _ y: CGFloat) { cg.fillEllipse(in: CGRect(x: x - 14, y: y - 14, width: 28, height: 28)) }
  func bar(_ x0: CGFloat, _ y0: CGFloat, _ x1: CGFloat, _ y1: CGFloat, _ cap: CGLineCap) {
    cg.setLineCap(cap)
    cg.strokeLineSegments(between: [CGPoint(x: x0, y: y0), CGPoint(x: x1, y: y1)])
  }
  // p: bowl, stem, its top, and the Signal descender.
  cg.strokeEllipse(in: CGRect(x: 56 - 42, y: 144 - 42, width: 84, height: 84))
  bar(14, 102, 14, 200, .butt)
  dot(14, 102)
  // i, l, l and the full stop.
  bar(140.01, 102, 140.01, 186, .round)
  dot(140.01, 56.64)
  bar(185.97, 18, 185.97, 186, .round)
  bar(231.93, 18, 231.93, 186, .round)
  dot(279.33, 186)
  // d: bowl and stem.
  cg.strokeEllipse(in: CGRect(x: 371.78 - 42, y: 144 - 42, width: 84, height: 84))
  bar(413.78, 18, 413.78, 186, .round)
  // e: the arc from (541.58, 144) the long way round to (524.27, 177.98),
  // and its bar.
  let e = CGPoint(x: 499.58, y: 144)
  let arc = CGMutablePath()
  arc.addArc(center: e, radius: 42, startAngle: 0,
             endAngle: atan2(177.98 - 144, 524.27 - 499.58), clockwise: true)
  cg.setLineCap(.round)
  cg.addPath(arc)
  cg.strokePath()
  bar(457.58, 144, 541.58, 144, .butt)
  // v.
  cg.setLineCap(.round)
  cg.setLineJoin(.round)
  cg.addLines(between: [CGPoint(x: 583.95, y: 102), CGPoint(x: 624.83, y: 186), CGPoint(x: 665.71, y: 102)])
  cg.strokePath()
  cg.setStrokeColor(signal)
  cg.setFillColor(signal)
  bar(14, 200, 14, 242, .butt)
  dot(14, 242)
  cg.restoreGState()

  // Two drop zones, the same size, around each icon and its name: a tone
  // step, nothing more.
  for x in [appX, appsX] {
    let zone = CGRect(x: x - 100, y: iconY - 92, width: 200, height: 196)
    cg.addPath(CGPath(roundedRect: zone, cornerWidth: 34, cornerHeight: 34, transform: nil))
    cg.setFillColor(paper2)
    cg.fillPath()
  }

  // The arrow between them: one Signal stroke, shaft and head.
  let y = iconY - 6
  let x0 = appX + 100 + 22, x1 = appsX - 100 - 22
  let arrow = CGMutablePath()
  arrow.move(to: CGPoint(x: x0, y: y))
  arrow.addLine(to: CGPoint(x: x1, y: y))
  arrow.move(to: CGPoint(x: x1 - 9, y: y - 9))
  arrow.addLine(to: CGPoint(x: x1, y: y))
  arrow.addLine(to: CGPoint(x: x1 - 9, y: y + 9))
  cg.addPath(arrow)
  cg.setStrokeColor(signal)
  cg.setLineWidth(2.25)
  cg.setLineCap(.round)
  cg.setLineJoin(.round)
  cg.strokePath()

  // One line under the zones.
  let text = NSAttributedString(string: "Drag Pill to Applications", attributes: [
    NSAttributedString.Key(kCTFontAttributeName as String): font(14, weight: 500),
    NSAttributedString.Key(kCTForegroundColorAttributeName as String): graphite,
    NSAttributedString.Key(kCTKernAttributeName as String): -0.12,
  ])
  let line = CTLineCreateWithAttributedString(text)
  let bounds = CTLineGetTypographicBounds(line, nil, nil, nil)
  cg.textMatrix = CGAffineTransform(scaleX: 1, y: -1)
  cg.textPosition = CGPoint(x: ((W - CGFloat(bounds)) / 2).rounded(), y: 348)
  CTLineDraw(line, cg)
}

func render(scale: CGFloat, to path: String) {
  let pw = Int(W * scale), ph = Int(H * scale)
  let cg = CGContext(data: nil, width: pw, height: ph, bitsPerComponent: 8, bytesPerRow: 0,
                     space: CGColorSpace(name: CGColorSpace.sRGB)!,
                     bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
  cg.interpolationQuality = .high
  cg.setShouldSmoothFonts(false)
  // Top-left origin, y down, in points.
  cg.translateBy(x: 0, y: CGFloat(ph))
  cg.scaleBy(x: scale, y: -scale)
  draw(cg)
  let rep = NSBitmapImageRep(cgImage: cg.makeImage()!)
  rep.size = NSSize(width: W, height: H) // 72 dpi at 1x, 144 at 2x
  guard let png = rep.representation(using: .png, properties: [:]) else { exit(1) }
  do { try png.write(to: URL(fileURLWithPath: path)) } catch {
    FileHandle.standardError.write("cannot write \(path): \(error)\n".data(using: .utf8)!)
    exit(1)
  }
}

render(scale: 1, to: args[2])
render(scale: 2, to: args[3])
