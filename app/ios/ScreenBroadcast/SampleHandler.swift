import CoreImage
import ReplayKit

/// Runs for as long as the iPhone records its screen for us, whatever app is open. iOS gives it 50 MB in all: one picture at a
/// time, and those that come meanwhile are left out.
final class SampleHandler: RPBroadcastSampleHandler {
  private let line = AppLine()
  private let work = DispatchQueue(label: "pictures")
  private let images = CIContext(options: [.cacheIntermediates: false])
  private let free = DispatchSemaphore(value: 1)
  private var last: (Data, at: TimeInterval)?
  private var again: DispatchSourceTimer?
  private var finished = false

  override func broadcastStarted(withSetupInfo setupInfo: [String: NSObject]?) {
    Signal.stop.listen { [weak self] in self?.finish("화면 공유를 끝냈어요") }
    work.async { [self] in
      guard line.open(patience: 5) else { return finish("상담 전화 앱에서 통화 중에 화면 공유 버튼을 눌러 주세요") }
      Signal.began.send()
      // a screen on which nothing moves brings no pictures, and whoever looks at it later needs one
      let timer = DispatchSource.makeTimerSource(queue: work)
      timer.schedule(deadline: .now() + 1, repeating: 1)
      timer.setEventHandler { [weak self] in
        guard let self, let (picture, at) = self.last, ProcessInfo.processInfo.systemUptime - at > 0.9 else { return }
        self.send(picture)
      }
      timer.resume()
      again = timer
    }
  }

  override func processSampleBuffer(_ sample: CMSampleBuffer, with type: RPSampleBufferType) {
    guard type == .video, line.isOpen, let pixels = CMSampleBufferGetImageBuffer(sample), free.wait(timeout: .now()) == .success else { return }
    let turned = (CMGetAttachment(sample, key: RPVideoSampleOrientationKey as CFString, attachmentModeOut: nil) as? NSNumber)?.uint32Value ?? 1
    work.async { [self] in
      defer { free.signal() }
      autoreleasepool { if let picture = pack(pixels, turned) { send(picture) } }
    }
  }

  override func broadcastFinished() {
    work.async { [self] in
      again?.cancel()
      line.close()
      Signal.ended.send()
    }
    work.sync {} // it is stopped right after this
  }

  private func pack(_ pixels: CVPixelBuffer, _ orientation: UInt32) -> Data? {
    let from = (CVPixelBufferGetWidth(pixels), CVPixelBufferGetHeight(pixels)), to = Frame.size(from.0, from.1)
    let image = CIImage(cvPixelBuffer: pixels)
      .transformed(by: CGAffineTransform(scaleX: CGFloat(to.0) / CGFloat(from.0), y: CGFloat(to.1) / CGFloat(from.1)))
      .cropped(to: CGRect(x: 0, y: 0, width: to.0, height: to.1))
    let quality = [CIImageRepresentationOption(rawValue: kCGImageDestinationLossyCompressionQuality as String): 0.8]
    guard let colors = CGColorSpace(name: CGColorSpace.sRGB), let jpeg = images.jpegRepresentation(of: image, colorSpace: colors, options: quality) else { return nil }
    return Frame.pack(jpeg: jpeg, width: to.0, height: to.1, orientation: orientation)
  }

  private func send(_ picture: Data) {
    last = (picture, ProcessInfo.processInfo.systemUptime)
    if line.isOpen, !line.send(picture) { finish("화면 공유를 끝냈어요") } // the app let go of it, or was closed
  }

  /// iOS shows the text, and has no other way to end it from here.
  private func finish(_ why: String) {
    DispatchQueue.main.async { [self] in
      guard !finished else { return }
      finished = true
      finishBroadcastWithError(NSError(domain: "app.cobrowse", code: 0, userInfo: [NSLocalizedDescriptionKey: why, NSLocalizedFailureReasonErrorKey: why]))
    }
  }
}
