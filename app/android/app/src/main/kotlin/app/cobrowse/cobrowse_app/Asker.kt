package app.cobrowse.cobrowse_app

import android.app.Activity
import android.app.KeyguardManager
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper

/**
 * Android's permission questions, with an answer in every case (lib/permissions.dart). permission_handler gives none when the
 * question goes away unanswered, and whoever asked waited for ever, with nothing on the screen to answer.
 */
class Asker(private val activity: Activity) {
    private val main = Handler(Looper.getMainLooper())
    private var names: List<String> = emptyList()
    private var answer: ((Map<String, Map<String, Boolean>>) -> Unit)? = null
    private val giveUp = Runnable { finish() }

    fun ask(wanted: List<String>, done: (Map<String, Map<String, Boolean>>) -> Unit) {
        finish() // one that is still open: how it stands now
        names = wanted
        answer = done
        val missing = wanted.filterNot(::granted)
        if (missing.isEmpty()) return finish()
        // a call answered on the lock screen: the question would come up behind it, where nobody sees it
        val keyguard = activity.getSystemService(KeyguardManager::class.java)
        if (Build.VERSION.SDK_INT < 26 || !keyguard.isKeyguardLocked) return activity.requestPermissions(missing.toTypedArray(), CODE)
        keyguard.requestDismissKeyguard(activity, object : KeyguardManager.KeyguardDismissCallback() {
            override fun onDismissSucceeded() { if (answer === done) activity.requestPermissions(missing.toTypedArray(), CODE) }
            override fun onDismissCancelled() { if (answer === done) finish() }
            override fun onDismissError() { if (answer === done) finish() }
        })
    }

    /** Whatever it holds, also nothing at all: the question is gone. True when it was ours. */
    fun onResult(code: Int): Boolean {
        if (code != CODE) return false
        finish()
        return true
    }

    /** Back in front, so no question is over us any more. Its result comes before this; a moment later it is not coming. */
    fun onResume() {
        main.removeCallbacks(giveUp)
        if (answer != null && !activity.getSystemService(KeyguardManager::class.java).isKeyguardLocked) main.postDelayed(giveUp, 1500)
    }

    fun onPause() = main.removeCallbacks(giveUp)

    private fun granted(name: String) = activity.checkSelfPermission(name) == PackageManager.PERMISSION_GRANTED

    private fun finish() {
        main.removeCallbacks(giveUp)
        val done = answer ?: return
        answer = null
        done(names.associateWith { mapOf("granted" to granted(it), "again" to activity.shouldShowRequestPermissionRationale(it)) })
    }

    private companion object { const val CODE = 4711 }
}
