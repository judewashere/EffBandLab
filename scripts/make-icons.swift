#!/usr/bin/env swift
// Rebuild the native and web icons from the same five-bar signal mark.
import AppKit
import Foundation
import ImageIO
import UniformTypeIdentifiers

let manager = FileManager.default
let root = URL(fileURLWithPath: manager.currentDirectoryPath)
let xcassets = root.appendingPathComponent("Apple/Assets.xcassets")
let icons = xcassets.appendingPathComponent("AppIcon.appiconset")
try manager.createDirectory(at: icons, withIntermediateDirectories: true)
let space = CGColorSpace(name: CGColorSpace.sRGB)!

func color(_ value: UInt32, _ a: CGFloat = 1) -> CGColor {
    CGColor(colorSpace: space, components: [CGFloat(value >> 16 & 255)/255, CGFloat(value >> 8 & 255)/255,
                                          CGFloat(value & 255)/255, a])!
}

func write(_ file: URL, _ pixels: Int, mac: Bool) throws {
    let alpha = mac ? CGImageAlphaInfo.premultipliedLast : CGImageAlphaInfo.noneSkipLast
    let c = CGContext(data: nil, width: pixels, height: pixels, bitsPerComponent: 8,
                      bytesPerRow: pixels * 4, space: space, bitmapInfo: alpha.rawValue)!
    c.scaleBy(x: CGFloat(pixels) / 1024, y: CGFloat(pixels) / 1024)
    let inset: CGFloat = mac ? 94 : 0
    let bounds = CGRect(x: inset, y: inset, width: 1024 - 2 * inset, height: 1024 - 2 * inset)
    let base = CGPath(roundedRect: bounds, cornerWidth: mac ? 195 : 0, cornerHeight: mac ? 195 : 0, transform: nil)
    if mac {
        c.saveGState()
        c.setShadow(offset: CGSize(width: 0, height: -13), blur: 25, color: color(0, 0.34))
        c.addPath(base)
        c.setFillColor(color(0x141416))
        c.fillPath()
        c.restoreGState()
    }
    c.addPath(base)
    c.clip()
    let background = CGGradient(colorsSpace: space, colors: [color(0x101114), color(0x292A2E)] as CFArray, locations: nil)!
    c.drawLinearGradient(background, start: .zero, end: CGPoint(x: 320, y: 1024), options: [.drawsAfterEndLocation])
    if mac {
        c.addPath(base)
        c.setStrokeColor(color(0xFFFFFF, 0.18))
        c.setLineWidth(6)
        c.strokePath()
    }
    c.translateBy(x: 512, y: 512)
    let scale: CGFloat = mac ? 0.93 : 1.08
    c.scaleBy(x: scale, y: scale)
    let paths = CGMutablePath()
    let heights: [CGFloat] = [136, 308, 532, 365, 191]
    for (i, height) in heights.enumerated() {
        let x = CGFloat(i - 2) * 131
        paths.move(to: CGPoint(x: x - height * 0.09, y: -height / 2))
        paths.addLine(to: CGPoint(x: x + height * 0.09, y: height / 2))
    }
    let mark = paths.copy(strokingWithWidth: 85, lineCap: .round, lineJoin: .round, miterLimit: 1)
    c.saveGState()
    c.addPath(mark)
    c.setShadow(offset: CGSize(width: 0, height: -8), blur: 50, color: color(0xFB4B1F, 0.35))
    c.setFillColor(color(0xFF7240))
    c.fillPath()
    c.restoreGState()
    c.addPath(mark)
    c.clip()
    let ink = CGGradient(colorsSpace: space, colors: [color(0xFF461B), color(0xFF8548), color(0xFFD59F)] as CFArray, locations: nil)!
    c.drawLinearGradient(ink, start: CGPoint(x: -130, y: -300), end: CGPoint(x: 30, y: 375),
                         options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
    let target = CGImageDestinationCreateWithURL(file as CFURL, UTType.png.identifier as CFString, 1, nil)!
    CGImageDestinationAddImage(target, c.makeImage()!, nil)
    guard CGImageDestinationFinalize(target) else { throw CocoaError(.fileWriteUnknown) }
}

var images = [[String:String]]()
for size in [16,32,128,256,512] {
    for scale in [1,2] {
        let file = "mac-\(size)@\(scale)x.png"
        try write(icons.appendingPathComponent(file), size * scale, mac: true)
        images.append(["filename":file,"idiom":"mac","scale":"\(scale)x","size":"\(size)x\(size)"])
    }
}
try write(icons.appendingPathComponent("ios.png"), 1024, mac: false)
images.append(["filename":"ios.png","idiom":"universal","platform":"ios","size":"1024x1024"])
let info: [String:Any] = ["author":"xcode","version":1]
func catalog(_ location: URL, _ contents: [String:Any]) throws {
    let data = try JSONSerialization.data(withJSONObject: contents, options: [.prettyPrinted, .sortedKeys])
    try data.write(to: location.appendingPathComponent("Contents.json"), options: .atomic)
}
try catalog(xcassets, ["info":info])
try catalog(icons, ["images":images, "info":info])
for size in [180,192,512] {
    try write(root.appendingPathComponent("Web/icon-\(size).png"), size, mac: false)
}
