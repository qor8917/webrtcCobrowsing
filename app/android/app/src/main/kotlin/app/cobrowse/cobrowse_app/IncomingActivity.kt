package app.cobrowse.cobrowse_app

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.content.res.ColorStateList
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.ImageButton
import android.widget.LinearLayout
import android.widget.TextView
import com.google.firebase.messaging.FirebaseMessaging
import org.json.JSONObject

/**
 * Someone calls: the whole screen, also over the lock screen. It is the ringing of our own page (web/phone.html?ringing). Should
 * that not come up, e.g. with Tailscale off, plain buttons take its place, so that the call can at least be turned down.
 */
class IncomingActivity : Activity() {
    private var call = ""
    private var side = ""
    private lateinit var who: TextView
    private lateinit var plain: View
    private lateinit var root: FrameLayout
    private var web: WebView? = null
    private val main = Handler(Looper.getMainLooper())
    private val giveUp = Runnable { showPlain() }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        @Suppress("DEPRECATION")
        if (Build.VERSION.SDK_INT < 27) window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        plain = screen().apply { visibility = View.INVISIBLE }
        root = FrameLayout(this).apply { setBackgroundColor(Color.WHITE); addView(plain) }
        setContentView(root)
        take(intent)
        Ringer.onOver = { over -> runOnUiThread { if (over == call) finish() } }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        take(intent)
    }

    override fun onResume() {
        super.onResume()
        if (!Ringer(this).rings(call)) finish() // over in the meantime
    }

    override fun onDestroy() {
        if (isFinishing) Ringer.onOver = null
        main.removeCallbacks(giveUp)
        web?.destroy()
        web = null
        super.onDestroy()
    }

    private fun take(intent: Intent) {
        call = intent.getStringExtra("call").orEmpty()
        side = intent.getStringExtra("as").orEmpty()
        who.text = intent.getStringExtra("name").orEmpty().ifEmpty { "상담 전화" }
        main.removeCallbacks(giveUp)
        val origin = RingStore(this).origin(side) ?: return showPlain()
        main.postDelayed(giveUp, 6000)
        runCatching { page(origin).loadUrl("$origin/phone.html?as=$side&ringing") }.onFailure { showPlain() }
    }

    private fun showPlain() {
        web?.visibility = View.INVISIBLE
        plain.visibility = View.VISIBLE
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun page(origin: String): WebView = web ?: WebView(this).also { w ->
        web = w
        w.visibility = View.INVISIBLE // until there is something to see
        w.settings.javaScriptEnabled = true
        w.settings.domStorageEnabled = true
        if (side != "agent") w.settings.textZoom = 100 // it has sizes of its own (web/zoom.js)
        w.settings.userAgentString += " CobrowseApp/1"
        w.addJavascriptInterface(Bridge(), "CobrowseApp")
        w.webViewClient = object : WebViewClient() {
            // answered: the page goes on to the call, which is the app's
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val to = request.url
                if (to.path == "/phone.html" && "${to.scheme}://${to.encodedAuthority}" == origin) return false
                if ("${to.scheme}://${to.encodedAuthority}" == origin && to.path == "/$side.html") open(Ringer(this@IncomingActivity).openCall(call, side, accept = false).putExtra("page", "${to.path}?${to.encodedQuery}"))
                return true
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame) showPlain()
            }
        }
        root.addView(w, FrameLayout.LayoutParams(-1, -1))
    }

    /** What the page tells the app, as in the app's own web view (lib/web_page.dart). */
    private inner class Bridge {
        @JavascriptInterface
        fun postMessage(text: String) {
            val type = runCatching { JSONObject(text).getString("type") }.getOrNull() ?: return
            main.post {
                when (type) {
                    "ring-shown" -> { main.removeCallbacks(giveUp); plain.visibility = View.INVISIBLE; web?.visibility = View.VISIBLE }
                    "ring-over" -> { Ringer(applicationContext).stop(call); finish() }
                    "ring-hello" -> hello()
                }
            }
        }
    }

    // the page asks who this phone is when its cookie got lost
    private fun hello() {
        val say = { token: String? ->
            val m = JSONObject().put("type", "ring-device").put("token", token ?: JSONObject.NULL).put("key", RingStore(this).key).put("allowed", true).put("full", true)
            web?.evaluateJavascript("window.cobrowseApp?.($m)", null)
        }
        runCatching { FirebaseMessaging.getInstance().token.addOnCompleteListener { say(if (it.isSuccessful) it.result else null) } }.onFailure { say(null) }
    }

    private fun accept() = open(Ringer(this).openCall(call, side, accept = true))

    private fun open(app: Intent) {
        MainActivity.allowOverLock()
        startActivity(app)
        Ringer(applicationContext).stop(call)
        finish()
    }

    private fun decline() {
        Ringer(applicationContext).decline(call, side)
        finish()
    }

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()

    private fun text(size: Float, color: Int, bold: Boolean = false) = TextView(this).apply {
        textSize = size
        setTextColor(color)
        gravity = Gravity.CENTER
        if (bold) typeface = Typeface.DEFAULT_BOLD
    }

    private fun screen(): View {
        who = text(32f, INK, bold = true).apply { maxLines = 2 }
        val caller = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            addView(who)
            addView(text(18f, SOFT).apply { text = "전화가 왔어요"; setPadding(0, dp(10), 0, 0) })
        }
        val answers = LinearLayout(this).apply {
            addView(button("거절", RED, turned = true) { decline() }, LinearLayout.LayoutParams(0, -2, 1f))
            addView(button("받기", GREEN, turned = false) { accept() }, LinearLayout.LayoutParams(0, -2, 1f))
        }
        return LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.WHITE)
            setPadding(dp(24), dp(48), dp(24), dp(72))
            addView(caller, LinearLayout.LayoutParams(-1, 0, 1f))
            addView(answers, LinearLayout.LayoutParams(-1, -2))
        }
    }

    private fun button(label: String, color: Int, turned: Boolean, act: () -> Unit) = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        gravity = Gravity.CENTER_HORIZONTAL
        val round = GradientDrawable().apply { shape = GradientDrawable.OVAL; setColor(color) }
        addView(ImageButton(this@IncomingActivity).apply {
            setImageResource(R.drawable.ic_call)
            if (turned) rotation = 135f
            background = RippleDrawable(ColorStateList.valueOf(0x55FFFFFF), round, null)
            scaleType = android.widget.ImageView.ScaleType.FIT_CENTER
            setPadding(dp(22), dp(22), dp(22), dp(22))
            contentDescription = label
            setOnClickListener { act() }
        }, LinearLayout.LayoutParams(dp(76), dp(76)))
        addView(text(16f, INK).apply { text = label; setPadding(0, dp(10), 0, 0) })
    }

    private companion object {
        val INK = Color.rgb(22, 33, 62)
        val SOFT = Color.rgb(90, 102, 128)
        val RED = Color.rgb(191, 53, 42)
        val GREEN = Color.rgb(14, 138, 100)
    }
}
