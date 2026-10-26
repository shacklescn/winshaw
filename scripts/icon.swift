import AppKit
import Foundation

let root = URL(fileURLWithPath: FileManager.default.currentDirectoryPath).appendingPathComponent("build")
let iconset = root.appendingPathComponent("icon.iconset")
try FileManager.default.createDirectory(at: iconset, withIntermediateDirectories: true)

func draw(size: Int) -> Data {
    let image = NSImage(size: NSSize(width: size, height: size))
    image.lockFocus()
    let context = NSGraphicsContext.current!.cgContext
    context.scaleBy(x: CGFloat(size) / 1024, y: CGFloat(size) / 1024)
    let base = NSBezierPath(roundedRect: NSRect(x: 32, y: 32, width: 960, height: 960), xRadius: 218, yRadius: 218)
    NSColor(calibratedRed: 0.07, green: 0.11, blue: 0.16, alpha: 1).setFill(); base.fill()
    base.addClip()
    NSGradient(starting: NSColor(calibratedRed: 0.15, green: 0.24, blue: 0.28, alpha: 1), ending: NSColor(calibratedRed: 0.04, green: 0.07, blue: 0.11, alpha: 1))!.draw(in: base, angle: -65)
    let mint = NSColor(calibratedRed: 0.42, green: 0.88, blue: 0.73, alpha: 1)
    let terminal = NSBezierPath(roundedRect: NSRect(x: 174, y: 226, width: 676, height: 580), xRadius: 75, yRadius: 75)
    NSColor(calibratedRed: 0.035, green: 0.065, blue: 0.10, alpha: 0.8).setFill(); terminal.fill()
    mint.withAlphaComponent(0.55).setStroke(); terminal.lineWidth = 12; terminal.stroke()
    for x in [232, 273, 314] { let dot = NSBezierPath(ovalIn: NSRect(x: x, y: 741, width: 18, height: 18)); mint.withAlphaComponent(x == 232 ? 1 : 0.45).setFill(); dot.fill() }
    let separator = NSBezierPath(); separator.move(to: NSPoint(x: 182, y: 699)); separator.line(to: NSPoint(x: 842, y: 699)); mint.withAlphaComponent(0.18).setStroke(); separator.lineWidth = 7; separator.stroke()
    let mark = NSBezierPath(); mark.lineWidth = 38; mark.lineCapStyle = .round; mark.lineJoinStyle = .round
    mark.move(to: NSPoint(x: 274, y: 591)); mark.line(to: NSPoint(x: 374, y: 503)); mark.line(to: NSPoint(x: 274, y: 415)); mint.setStroke(); mark.stroke()
    let arrows = NSBezierPath(); arrows.lineWidth = 31; arrows.lineCapStyle = .round; arrows.lineJoinStyle = .round
    arrows.move(to: NSPoint(x: 483, y: 556)); arrows.line(to: NSPoint(x: 746, y: 556)); arrows.move(to: NSPoint(x: 687, y: 610)); arrows.line(to: NSPoint(x: 746, y: 556)); arrows.line(to: NSPoint(x: 687, y: 502))
    arrows.move(to: NSPoint(x: 746, y: 405)); arrows.line(to: NSPoint(x: 483, y: 405)); arrows.move(to: NSPoint(x: 542, y: 459)); arrows.line(to: NSPoint(x: 483, y: 405)); arrows.line(to: NSPoint(x: 542, y: 351)); mint.setStroke(); arrows.stroke()
    image.unlockFocus()
    let rep = NSBitmapImageRep(data: image.tiffRepresentation!)!
    // NSImage uses screen scale; resize explicitly to exact icon dimensions.
    let output = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: size, pixelsHigh: size, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    NSGraphicsContext.saveGraphicsState(); NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: output)
    NSImage(cgImage: rep.cgImage!, size: NSSize(width: size, height: size)).draw(in: NSRect(x: 0, y: 0, width: size, height: size))
    NSGraphicsContext.restoreGraphicsState()
    return output.representation(using: .png, properties: [:])!
}
for n in [16, 32, 128, 256, 512] {
    try draw(size: n).write(to: iconset.appendingPathComponent("icon_\(n)x\(n).png"))
    try draw(size: n * 2).write(to: iconset.appendingPathComponent("icon_\(n)x\(n)@2x.png"))
}
try draw(size: 1024).write(to: root.appendingPathComponent("icon.png"))
