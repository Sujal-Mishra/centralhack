// Turns the pictures that show.mjs took into one MP4, with a caption under each. Usage: video <folder> <out.mp4>
import AVFoundation
import AppKit

let dir = CommandLine.arguments[1], out = URL(fileURLWithPath: CommandLine.arguments[2])
struct Step { let t: Double, file: String, kind: String, who: String, title: String, sub: String }
let steps: [Step] = try! String(contentsOfFile: dir + "/frames.tsv", encoding: .utf8).split(separator: "\n").map { let p = $0.split(separator: "\t", omittingEmptySubsequences: false).map(String.init); return Step(t: Double(p[0])!, file: p[1], kind: p[2], who: p[3], title: p[4], sub: p[5]) }
let W = 1920, H = 1080, bar = 92, fps = 12
try? FileManager.default.removeItem(at: out)
let w = try! AVAssetWriter(outputURL: out, fileType: .mp4)
let input = AVAssetWriterInput(mediaType: .video, outputSettings: [AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: W, AVVideoHeightKey: H, AVVideoCompressionPropertiesKey: [AVVideoAverageBitRateKey: 3_500_000, AVVideoMaxKeyFrameIntervalKey: fps * 4]])
let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA, kCVPixelBufferWidthKey as String: W, kCVPixelBufferHeightKey as String: H])
w.add(input); w.startWriting(); w.startSession(atSourceTime: .zero)

func text(_ s: String, _ size: CGFloat, _ weight: NSFont.Weight, _ c: NSColor) -> NSAttributedString { NSAttributedString(string: s, attributes: [.font: NSFont.systemFont(ofSize: size, weight: weight), .foregroundColor: c]) }
func draw(_ s: Step) -> CVPixelBuffer {
  var b: CVPixelBuffer?; CVPixelBufferPoolCreatePixelBuffer(nil, adaptor.pixelBufferPool!, &b); let p = b!
  CVPixelBufferLockBaseAddress(p, [])
  let c = CGContext(data: CVPixelBufferGetBaseAddress(p), width: W, height: H, bitsPerComponent: 8, bytesPerRow: CVPixelBufferGetBytesPerRow(p), space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)!
  c.setFillColor(CGColor(red: 0.02, green: 0.03, blue: 0.06, alpha: 1)); c.fill(CGRect(x: 0, y: 0, width: W, height: H))
  c.interpolationQuality = .high
  if let i = NSImage(contentsOfFile: dir + "/" + s.file)?.cgImage(forProposedRect: nil, context: nil, hints: nil) {
    let k = min(CGFloat(W) / CGFloat(i.width), CGFloat(H - bar) / CGFloat(i.height)), iw = CGFloat(i.width) * k, ih = CGFloat(i.height) * k
    c.draw(i, in: CGRect(x: (CGFloat(W) - iw) / 2, y: CGFloat(bar) + (CGFloat(H - bar) - ih) / 2, width: iw, height: ih))
  }
  NSGraphicsContext.current = NSGraphicsContext(cgContext: c, flipped: false)
  let look: [String: (NSColor, NSColor, String)] = ["ok": (NSColor(red: 0.55, green: 0.87, blue: 0.70, alpha: 1), .black, "WORKS"), "no": (NSColor(red: 0.95, green: 0.45, blue: 0.42, alpha: 1), .black, "REFUSED"), "step": (NSColor(red: 0.80, green: 0.83, blue: 0.89, alpha: 1), .black, "STEP")]
  let (back, front, word) = look[s.kind]!, tag = text(word, 24, .bold, front), wide = tag.size().width + 36
  back.setFill(); NSBezierPath(rect: NSRect(x: 28, y: 24, width: wide, height: 44)).fill(); tag.draw(at: NSPoint(x: 46, y: 32))
  text(s.title, 28, .semibold, .white).draw(at: NSPoint(x: 28 + wide + 24, y: 44))
  text(s.sub, 20, .regular, NSColor(white: 0.74, alpha: 1)).draw(at: NSPoint(x: 28 + wide + 24, y: 13))
  let who = text(s.who, 22, .medium, NSColor(white: 0.74, alpha: 1)); who.draw(at: NSPoint(x: CGFloat(W) - 28 - who.size().width, y: 33))
  NSGraphicsContext.current = nil; CVPixelBufferUnlockBaseAddress(p, []); return p
}
var at = 0, shown = -1, buffer: CVPixelBuffer?
let total = Int(steps.last!.t * Double(fps))
for n in 0..<total { autoreleasepool {
  let t = Double(n) / Double(fps)
  while at + 1 < steps.count && steps[at + 1].t <= t { at += 1 }
  if at != shown { buffer = draw(steps[at]); shown = at }
  while !input.isReadyForMoreMediaData { usleep(2000) }
  adaptor.append(buffer!, withPresentationTime: CMTime(value: CMTimeValue(n), timescale: CMTimeScale(fps)))
} }
input.markAsFinished(); let done = DispatchSemaphore(value: 0); w.finishWriting { done.signal() }; done.wait()
print(w.status == .completed ? "made \(total / fps) seconds" : "failed: \(String(describing: w.error))")
