package app.cobrowse.cobrowse_app

import android.Manifest
import android.app.NotificationManager
import android.content.Intent
import android.content.pm.PackageManager
import android.hardware.display.DisplayManager
import android.media.projection.MediaProjection
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.Log
import android.view.WindowManager
import android.webkit.CookieManager
import com.cloudwebrtc.webrtc.FlutterWebRTCPlugin
import com.google.firebase.messaging.FirebaseMessaging
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import kotlin.concurrent.thread
import org.webrtc.CapturerObserver

/** What the screen share (lib/screen_share.dart) and the ringing (lib/ringing.dart) need from Android. */
class MainActivity : FlutterActivity() {
    private val main = Handler(Looper.getMainLooper())
    private var channel: MethodChannel? = null
    private var watch: Runnable? = null
    private val marks by lazy { MarkOverlay(applicationContext) }

    private val asker by lazy { Asker(this) }
    private val sound by lazy { Sound(this) }

    // ---- being called while the app was closed
    private var ring: MethodChannel? = null
    private var pageStarted = false

    companion object {
        private var there: java.lang.ref.WeakReference<MainActivity>? = null

        /** Before it is sent an answered call: behind the lock screen it would get that only once the phone is unlocked. */
        fun allowOverLock() { there?.get()?.takeIf { !it.isDestroyed }?.lock(true) }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        there = java.lang.ref.WeakReference(this)
        overLock(callOf(intent))
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        val call = callOf(intent) ?: return
        overLock(call)
        if (!pageStarted) return // it asks for it itself
        done()
        ring?.invokeMethod("call", call)
    }

    override fun onResume() {
        super.onResume()
        Ringer.pageInFront = true
        Ringer(this).stop() // the page rings now
        asker.onResume()
        ShareService.back()
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        if (!asker.onResult(requestCode)) super.onRequestPermissionsResult(requestCode, permissions, grantResults)
    }

    override fun onPause() {
        Ringer.pageInFront = false
        asker.onPause()
        sound.bell(false) // from here on the notification rings
        CookieManager.getInstance().flush() // who this is: written down only now and then, and the app may be swiped away next
        super.onPause()
    }

    override fun onStop() {
        super.onStop()
        lock(false) // only for as long as the answered call is looked at
    }

    private fun callOf(intent: Intent?): Map<String, Any?>? {
        val call = intent?.getStringExtra("call") ?: return null
        if (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return null // the same start once more
        val side = intent.getStringExtra("as") ?: return null
        return mapOf("call" to call, "as" to side, "origin" to RingStore(this).origin(side), "accept" to intent.getBooleanExtra("accept", false), "page" to intent.getStringExtra("page"))
    }

    private fun done() { intent = Intent(this, MainActivity::class.java) }
    private fun overLock(call: Map<String, Any?>?) { if (call?.get("accept") == true || call?.get("page") != null) lock(true) }

    private fun lock(over: Boolean) {
        val flags = @Suppress("DEPRECATION") WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
        if (Build.VERSION.SDK_INT >= 27) setShowWhenLocked(over) else if (over) window.addFlags(flags) else window.clearFlags(flags)
    }

    private fun fullScreen() = Build.VERSION.SDK_INT < 34 || getSystemService(NotificationManager::class.java).canUseFullScreenIntent()

    /** The page of Android's settings with the switch for this; false when this phone has none. */
    private fun settingsPage(what: String): Boolean {
        val ours = Uri.parse("package:$packageName")
        val page = when {
            what == "full" && Build.VERSION.SDK_INT >= 34 -> Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, ours)
            what == "alarm" && Build.VERSION.SDK_INT >= 26 -> Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, packageName)
            what == "overlay" -> Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, ours)
            else -> return false
        }
        return runCatching { startActivity(page) }.onFailure { Log.w("settings", what, it) }.isSuccess
    }

    private fun ringChannel(engine: FlutterEngine) = MethodChannel(engine.dartExecutor.binaryMessenger, "cobrowse/ring").apply {
        setMethodCallHandler { call, result ->
            when (call.method) {
                "launch" -> { result.success(callOf(intent)); pageStarted = true; done() }
                "device" -> {
                    CookieManager.getInstance().flush()
                    val store = RingStore(this@MainActivity)
                    store.setOrigin(call.argument<String>("as")!!, call.argument<String>("origin")!!)
                    val answer = { token: String? -> result.success(mapOf("token" to token, "key" to store.key, "full" to fullScreen())) }
                    // without Firebase in the build there is nothing to ask
                    runCatching { FirebaseMessaging.getInstance().token.addOnCompleteListener { if (!it.isSuccessful) Log.w("ring", "token", it.exception); answer(if (it.isSuccessful) it.result else null) } }
                        .onFailure { Log.w("ring", "firebase", it); answer(null) }
                }
                "full" -> {
                    if (!fullScreen()) runCatching { startActivity(Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, Uri.parse("package:$packageName"))) }
                    result.success(null)
                }
                else -> result.notImplemented()
            }
        }
    }

    // ---- sharing the screen
    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        ring = ringChannel(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "cobrowse/permissions").setMethodCallHandler { call, result ->
            when (call.method) {
                "ask" -> asker.ask(call.arguments<List<String>>()!!, result::success)
                "page" -> result.success(settingsPage(call.arguments as String))
                else -> result.notImplemented()
            }
        }
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "cobrowse/sound").setMethodCallHandler { call, result ->
            when (call.method) {
                "bell" -> { sound.bell(call.arguments == true && Ringer.pageInFront); result.success(null) }
                "tone" -> { sound.tone(call.argument("kind"), call.argument<List<List<Number>>>("notes") ?: emptyList(), call.argument<Number>("every")?.toInt()); result.success(null) }
                "look" -> result.success(sound.look())
                "reset" -> { sound.reset(); result.success(null) }
                else -> result.notImplemented()
            }
        }
        channel = MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "cobrowse/share").apply {
            setMethodCallHandler { call, result ->
                when (call.method) {
                    // the call has microphone or camera
                    "call" -> {
                        val allowed = listOf(Manifest.permission.RECORD_AUDIO, Manifest.permission.CAMERA).any { checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED }
                        if (Build.VERSION.SDK_INT < 30 || !allowed) result.success(null) // there is no kind of service for it
                        else serve(result) { ShareService.call(this@MainActivity) }
                    }
                    // before the capture: Android allows one only while such a service is in the foreground
                    "start" -> {
                        ShareService.onStopPressed = { main.post { ended() } }
                        serve(result) { ShareService.share(this@MainActivity) }
                    }
                    "watch" -> { startWatch(call.arguments as String); result.success(null) }
                    "state" -> {
                        val did = runCatching { state() }.getOrElse { "state: $it" }
                        thread { encoderSaid().let { main.post { result.success("$did$it") } } }
                    }
                    "size" -> answer(result) { capturer(shared!!).let { listOf(it.field("width") as Int, it.field("height") as Int) } }
                    "resize" -> answer(result) {
                        val (width, height) = call.arguments<List<Int>>()!!
                        val capturer = capturer(shared!!)
                        // on the capture's own thread: from another one it can wait for this one for ever
                        handlerOf(capturer).post { runCatching { capturer.javaClass.getMethod("changeCaptureFormat", Int::class.java, Int::class.java, Int::class.java).invoke(capturer, width, height, 30) }.onFailure { Log.w("share", "resize", it) } }
                        null
                    }
                    "mark" -> {
                        runCatching { marks.draw(call.argument<Int>("id")!!, call.argument<String>("phase")!!, call.argument("points")!!) }
                            .onFailure { Log.w("share", "mark", it) }
                        result.success(null)
                    }
                    "stop" -> {
                        stopWatch()
                        marks.clear()
                        ShareService.shareOver(Ringer.pageInFront)
                        result.success(null)
                    }
                    "over" -> { ShareService.stop(this@MainActivity); result.success(null) }
                    else -> result.notImplemented()
                }
            }
        }
    }

    private fun answer(result: MethodChannel.Result, get: () -> Any?) {
        runCatching(get).fold({ result.success(it) }, { result.error("share", it.toString(), null) })
    }

    /** Why the phone's encoder does not work is only in this app's own log. */
    private fun encoderSaid() = runCatching {
        ProcessBuilder("logcat", "-d", "-t", "600", "-v", "raw").redirectErrorStream(true).start().inputStream.bufferedReader().useLines { all ->
            all.filter { "HardwareVideoEncoder" in it && ("lign" in it || "fail" in it || "rror" in it || "xception" in it || "initEncode" in it) }.toList().takeLast(2)
        }.joinToString("") { ", " + it.take(120) }
    }.getOrDefault("")

    private fun serve(result: MethodChannel.Result, start: () -> Unit) {
        ShareService.onStarted = { error -> if (error == null) result.success(null) else result.error("service", error, null) }
        runCatching(start).onFailure {
            ShareService.onStarted = null
            result.error("service", it.toString(), null)
        }
    }

    private fun ended() { channel?.invokeMethod("ended", null) }

    /**
     * flutter_webrtc says nothing when the person ends the share from Android's own status bar chip, or locks the phone: so
     * Android tells us as well. Once a second, besides: is the captured display still there. And a screen on which nothing moves gives no frames: whoever starts watching, or lost
     * something on the way, would wait for the next movement. So the last frame goes out again.
     */
    private fun startWatch(trackId: String) {
        stopWatch()
        val displays = getSystemService(DisplayManager::class.java)
        runCatching {
            val projection = capturer(trackId).field("mediaProjection") as MediaProjection
            onStop = object : MediaProjection.Callback() {
                override fun onStop() { if (onStop === this) ended() }
                override fun onCapturedContentVisibilityChanged(isVisible: Boolean) { content = if (isVisible) "seen" else "not seen" }
            }
                .also { projection.registerCallback(it, main) }
        }.onFailure { Log.w("share", "no word of its end", it) }
        val again = runCatching { lastFrameAgain(trackId) }.onFailure { Log.w("share", "no frame source", it) }.getOrNull()
        shared = trackId
        content = "unknown"
        var seen = false
        var missing = 0
        watch = object : Runnable {
            override fun run() {
                val there = displays.displays.any { it.name == "WebRTC_ScreenCapture" }
                seen = seen || there
                missing = if (there || !seen) 0 else missing + 1
                if (missing >= 2) return ended()
                listed = there
                // whether it is listed or not: some phones do not list it, and nobody saw a screen that stood still from the start
                runCatching { again?.invoke() }.onFailure { Log.w("share", "again", it) }
                main.postDelayed(this, 1000)
            }
        }.also { main.postDelayed(it, 1000) }
    }

    private var onStop: MediaProjection.Callback? = null
    private var shared: String? = null
    private var listed = false
    private var content = "unknown" // the app they picked, as far as Android says

    /** No picture goes out: what there is to say about it, for the log. */
    private fun state(): String {
        val display = capturer(shared ?: return "not shared").field("virtualDisplay")
        return "display ${if (display == null) "gone" else "there"}, listed $listed, content $content, app ${if (Ringer.pageInFront) "in front" else "behind"}"
    }

    private fun stopWatch() {
        onStop = null // ended by us
        shared = null
        watch?.let(main::removeCallbacks)
        watch = null
    }

    // flutter_webrtc keeps these to itself; its own keep rules leave the names as they are in a release build
    private fun Any.field(name: String): Any? {
        var type: Class<*>? = javaClass
        while (type != null) {
            type.declaredFields.firstOrNull { it.name == name }?.let { it.isAccessible = true; return it.get(this) }
            type = type.superclass
        }
        error("$name in ${javaClass.name}")
    }

    private fun capturer(trackId: String): Any {
        val media = FlutterWebRTCPlugin.sharedSingleton.field("methodCallHandler")!!.field("getUserMediaImpl")!!
        return (media.field("mVideoCapturers") as Map<*, *>)[trackId]!!.field("capturer")!!
    }

    private fun handlerOf(capturer: Any) = capturer.field("surfaceTextureHelper")!!.let { it.javaClass.getMethod("getHandler").invoke(it) as Handler }

    private fun lastFrameAgain(trackId: String): () -> Unit {
        val capturer = capturer(trackId)
        val source = capturer.field("surfaceTextureHelper")!!
        val force = source.javaClass.getMethod("forceFrame")
        val fresh = FreshFrames(capturer.field("capturerObserver") as CapturerObserver)
        capturer.javaClass.getDeclaredField("capturerObserver").apply { isAccessible = true }.set(capturer, fresh)
        return { if (fresh.any) force.invoke(source) }
    }

    override fun onDestroy() {
        stopWatch()
        marks.clear()
        ShareService.onStopPressed = null
        ShareService.stop(this)
        super.onDestroy()
    }
}
