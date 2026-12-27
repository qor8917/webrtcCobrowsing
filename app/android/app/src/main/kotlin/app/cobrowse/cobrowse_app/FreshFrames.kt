package app.cobrowse.cobrowse_app

import org.webrtc.CapturerObserver
import org.webrtc.VideoFrame

/**
 * Gives every picture the time at which it goes out. One that is sent again still has its first time, and WebRTC then takes it
 * for a picture that comes too soon after the last one, and drops it: a screen on which nothing moves would never go out again.
 */
class FreshFrames(private val next: CapturerObserver) : CapturerObserver {
    /** There is a picture to send again: before the first one, that would be a black one. */
    @Volatile
    var any = false
        private set

    override fun onCapturerStarted(success: Boolean) = next.onCapturerStarted(success)
    override fun onCapturerStopped() = next.onCapturerStopped()

    // the same buffer, which stays the caller's: whoever keeps it holds on to it by itself
    override fun onFrameCaptured(frame: VideoFrame) {
        any = true
        next.onFrameCaptured(VideoFrame(frame.buffer, frame.rotation, System.nanoTime()))
    }
}
