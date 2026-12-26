package app.cobrowse.cobrowse_app

import android.content.Intent
import android.hardware.display.DisplayManager
import android.os.Handler
import android.os.Looper
import android.util.Log
import com.cloudwebrtc.webrtc.FlutterWebRTCPlugin
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

/** What the screen share needs from Android beside flutter_webrtc (lib/screen_share.dart). */
class MainActivity : FlutterActivity() {
    private val main = Handler(Looper.getMainLooper())
    private var channel: MethodChannel? = null
    private var watch: Runnable? = null
    private val marks by lazy { MarkOverlay(applicationContext) }

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        channel = MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "cobrowse/share").apply {
            setMethodCallHandler { call, result ->
                when (call.method) {
                    // before the capture: Android allows one only while such a service is in the foreground
                    "start" -> {
                        ShareService.onStarted = { error -> if (error == null) result.success(null) else result.error("service", error, null) }
                        ShareService.onStopPressed = { main.post { ended() } }
                        runCatching { ShareService.start(this@MainActivity) }.onFailure {
                            ShareService.onStarted = null
                            result.error("service", it.toString(), null)
                        }
                    }
                    "watch" -> { startWatch(call.arguments as String); result.success(null) }
                    "mark" -> {
                        runCatching { marks.draw(call.argument<Int>("id")!!, call.argument<String>("phase")!!, call.argument("points")!!) }
                            .onFailure { Log.w("share", "mark", it) }
                        result.success(null)
                    }
                    "stop" -> { stopWatch(); marks.clear(); stopService(Intent(this@MainActivity, ShareService::class.java)); result.success(null) }
                    else -> result.notImplemented()
                }
            }
        }
    }

    private fun ended() { channel?.invokeMethod("ended", null) }

    /**
     * Once a second. flutter_webrtc says nothing when the person ends the share from Android's own status bar chip: then the
     * captured display is gone. And a screen on which nothing moves gives no frames: whoever starts watching, or lost
     * something on the way, would wait for the next movement. So the last frame goes out again.
     */
    private fun startWatch(trackId: String) {
        stopWatch()
        val displays = getSystemService(DisplayManager::class.java)
        val again = runCatching { lastFrameAgain(trackId) }.onFailure { Log.w("share", "no frame source", it) }.getOrNull()
        var seen = false
        var missing = 0
        watch = object : Runnable {
            override fun run() {
                val there = displays.displays.any { it.name == "WebRTC_ScreenCapture" }
                seen = seen || there
                missing = if (there || !seen) 0 else missing + 1
                if (missing >= 2) return ended()
                if (there) runCatching { again?.invoke() }
                main.postDelayed(this, 1000)
            }
        }.also { main.postDelayed(it, 1000) }
    }

    private fun stopWatch() {
        watch?.let(main::removeCallbacks)
        watch = null
    }

    // flutter_webrtc keeps these to itself; its own keep rules leave the names as they are in a release build
    private fun lastFrameAgain(trackId: String): () -> Unit {
        fun Any.field(name: String): Any? {
            var type: Class<*>? = javaClass
            while (type != null) {
                type.declaredFields.firstOrNull { it.name == name }?.let { it.isAccessible = true; return it.get(this) }
                type = type.superclass
            }
            error("$name in ${javaClass.name}")
        }
        val media = FlutterWebRTCPlugin.sharedSingleton.field("methodCallHandler")!!.field("getUserMediaImpl")!!
        val info = (media.field("mVideoCapturers") as Map<*, *>)[trackId]!!
        val source = info.field("capturer")!!.field("surfaceTextureHelper")!!
        val force = source.javaClass.getMethod("forceFrame")
        return { force.invoke(source) }
    }

    override fun onDestroy() {
        stopWatch()
        marks.clear()
        ShareService.onStopPressed = null
        stopService(Intent(this, ShareService::class.java))
        super.onDestroy()
    }
}
