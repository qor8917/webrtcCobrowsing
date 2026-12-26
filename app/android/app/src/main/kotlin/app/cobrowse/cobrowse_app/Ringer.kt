package app.cobrowse.cobrowse_app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Person
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.os.Build
import android.util.Log
import org.json.JSONObject

/**
 * The phone's own ringtone, again and again, for as long as the notification of the call stands: Android repeats it by itself,
 * so nothing of ours has to stay awake. Over the lock screen it is the whole screen (IncomingActivity).
 */
class Ringer(private val context: Context) {
    companion object {
        private const val RING = "ring"
        private const val MISSED = "missed"
        private const val ID = 7

        /** The list is in front: the page rings (web/phone.html). */
        @Volatile var pageInFront = false

        /** Told when the ringing is over, with its call. */
        var onOver: ((String) -> Unit)? = null
    }

    private val notes = context.getSystemService(NotificationManager::class.java)
    private fun standing() = notes.activeNotifications.filter { it.id == ID && it.tag != null }
    fun rings(call: String) = standing().any { it.tag == call }

    fun ring(call: String, side: String, name: String, forMs: Long) {
        if (pageInFront || forMs <= 0 || rings(call)) return
        channels()
        val decline = PendingIntent.getBroadcast(context, 1, Intent(context, DeclineReceiver::class.java).about(call, side, name), FLAGS)
        // straight to the app: Android lets no receiver open it on the way
        val accept = PendingIntent.getActivity(context, 2, openCall(call, side, accept = true), FLAGS)
        val show = PendingIntent.getActivity(context, 3, Intent(context, IncomingActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK).about(call, side, name), FLAGS)
        val base = {
            builder(RING).setSmallIcon(R.drawable.ic_call).setContentTitle(name.ifEmpty { "상담 전화" }).setContentText("전화가 왔어요")
                .setCategory(Notification.CATEGORY_CALL).setVisibility(Notification.VISIBILITY_PUBLIC)
                .setOngoing(true).setContentIntent(show).setFullScreenIntent(show, true)
                .also { if (Build.VERSION.SDK_INT >= 26) it.setTimeoutAfter(forMs) }
        }
        val plain = {
            base().addAction(Notification.Action.Builder(null, "거절", decline).build()).addAction(Notification.Action.Builder(null, "받기", accept).build())
        }
        val put = { b: Notification.Builder -> notes.notify(call, ID, b.build().apply { flags = flags or Notification.FLAG_INSISTENT }) }
        if (Build.VERSION.SDK_INT < 31) return put(plain())
        val caller = Person.Builder().setName(name.ifEmpty { "상담 전화" }).setImportant(true).build()
        runCatching { put(base().setStyle(Notification.CallStyle.forIncomingCall(caller, decline, accept))) }.onFailure {
            Log.w("ring", "call style", it)
            put(plain())
        }
    }

    /** missed: nobody took it, here or elsewhere. */
    fun end(call: String, side: String, name: String, missed: Boolean) {
        stop(call)
        if (!missed || pageInFront) return
        channels()
        val open = PendingIntent.getActivity(context, 4, openCall(call, side, accept = false), FLAGS)
        notes.notify(MISSED, call.hashCode(), builder(MISSED).setSmallIcon(R.drawable.ic_call).setContentTitle("부재중 전화").setContentText(name)
            .setCategory(if (Build.VERSION.SDK_INT >= 31) Notification.CATEGORY_MISSED_CALL else Notification.CATEGORY_EVENT).setAutoCancel(true).setContentIntent(open).build())
    }

    fun stop(call: String? = null) {
        for (n in standing()) if (call == null || n.tag == call) {
            notes.cancel(n.tag, ID)
            onOver?.invoke(n.tag)
        }
    }

    fun decline(call: String, side: String, done: () -> Unit = {}) {
        stop(call)
        RingStore(context).post(side, "answer", JSONObject().put("call", call).put("accept", false), done)
    }

    fun openCall(call: String, side: String, accept: Boolean): Intent = Intent(context, MainActivity::class.java)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP).about(call, side, "").putExtra("accept", accept)

    @Suppress("DEPRECATION")
    private fun builder(channel: String) = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(context, channel)
    else Notification.Builder(context).setPriority(if (channel == RING) Notification.PRIORITY_MAX else Notification.PRIORITY_DEFAULT)
        .apply { if (channel == RING) setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE), RINGTONE).setVibrate(BEAT) }

    private fun channels() {
        if (Build.VERSION.SDK_INT < 26) return
        notes.createNotificationChannel(NotificationChannel(RING, "걸려온 전화", NotificationManager.IMPORTANCE_HIGH).apply {
            setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE), RINGTONE)
            enableVibration(true)
            vibrationPattern = BEAT
            lockscreenVisibility = Notification.VISIBILITY_PUBLIC
        })
        notes.createNotificationChannel(NotificationChannel(MISSED, "부재중 전화", NotificationManager.IMPORTANCE_DEFAULT))
    }
}

private const val FLAGS = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
private val BEAT = longArrayOf(0, 900, 900)
internal val RINGTONE = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build()

fun Intent.about(call: String, side: String, name: String): Intent = putExtra("call", call).putExtra("as", side).putExtra("name", name)

/** [거절] on the notification. */
class DeclineReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val pending = goAsync()
        Ringer(context.applicationContext).decline(intent.getStringExtra("call") ?: return pending.finish(), intent.getStringExtra("as") ?: return pending.finish()) { pending.finish() }
    }
}
