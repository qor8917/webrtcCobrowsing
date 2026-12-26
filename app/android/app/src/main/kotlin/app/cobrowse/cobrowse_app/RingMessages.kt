package app.cobrowse.cobrowse_app

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.util.Log
import android.webkit.CookieManager
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import java.net.HttpURLConnection
import java.net.URL
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import org.json.JSONObject

/** Woken by our server through Firebase (server/fcm.js), also when the app is closed. */
class RingMessages : FirebaseMessagingService() {
    override fun onMessageReceived(message: RemoteMessage) {
        val m = runCatching { RingStore(this).open(message.data["m"]!!) }.onFailure { Log.w("ring", "not for us", it) }.getOrNull() ?: return
        val call = m.getString("call")
        when (m.getString("type")) {
            "ring" -> Ringer(this).ring(call, m.getString("as"), m.optString("name"), message.ttl * 1000L)
            "end" -> Ringer(this).end(call, m.getString("as"), m.optString("name"), missed = m.optString("reason") == "missed")
        }
    }

    // rare: Firebase gave the app a new address. The page says so as well, the next time it is open
    override fun onNewToken(token: String) {
        val store = RingStore(this)
        for (side in listOf("agent", "customer")) store.origin(side)?.let {
            store.post(side, "device", JSONObject().put("app", JSONObject().put("token", token).put("key", store.key)))
        }
    }
}

/** What has to be known while the page is closed: our server, and the key with which it writes to this phone. */
class RingStore(private val context: Context) {
    private val saved = context.getSharedPreferences("ring", Context.MODE_PRIVATE)

    val key: String
        get() = saved.getString("key", null) ?: Base64.encodeToString(ByteArray(32).also(SecureRandom()::nextBytes), Base64.NO_WRAP)
            .also { saved.edit().putString("key", it).apply() }

    fun origin(side: String): String? = saved.getString("origin $side", null)
    fun setOrigin(side: String, origin: String) = saved.edit().putString("origin $side", origin).apply()

    fun open(sealed: String): JSONObject {
        val b = Base64.decode(sealed, Base64.DEFAULT)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(Base64.decode(key, Base64.DEFAULT), "AES"), GCMParameterSpec(128, b, 0, 12))
        return JSONObject(String(cipher.doFinal(b, 12, b.size - 12)))
    }

    /** As the page would: signed in with its cookie. */
    fun post(side: String, what: String, body: JSONObject, done: () -> Unit = {}) {
        val origin = origin(side) ?: return done()
        Handler(Looper.getMainLooper()).post {
            val cookie = runCatching { CookieManager.getInstance().getCookie(origin) }.getOrNull()
            Thread {
                runCatching {
                    val c = URL("$origin/api/$what?as=$side").openConnection() as HttpURLConnection
                    c.connectTimeout = 6000
                    c.readTimeout = 3000
                    c.doOutput = true
                    c.instanceFollowRedirects = false
                    c.setRequestProperty("content-type", "application/json")
                    if (cookie != null) c.setRequestProperty("cookie", cookie)
                    c.outputStream.use { it.write(body.toString().toByteArray()) }
                    if (c.responseCode != 200) Log.w("ring", "$what ${c.responseCode}")
                    c.disconnect()
                }.onFailure { Log.w("ring", what, it) }
                done()
            }.start()
        }
    }
}
