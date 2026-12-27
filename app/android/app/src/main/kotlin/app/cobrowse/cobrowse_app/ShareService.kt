package app.cobrowse.cobrowse_app

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.util.Log

/**
 * Keeps a call going while the person is in another app, from the moment it has the microphone until its page is gone: Android
 * silences an app that is not seen, and soon stops it, unless such a notification is there. It can only be put up while the app is
 * in front. A share of the screen is added to it, and taken away again.
 */
class ShareService : Service() {
    companion object {
        private const val STOP = "stop"
        private const val CALL = "call"
        private const val CHANNEL = "share"

        /** Told once the service is really in the foreground (null) or could not be (the reason). */
        var onStarted: ((String?) -> Unit)? = null
        var onStopPressed: (() -> Unit)? = null

        private var running: ShareService? = null

        fun stop(context: Context) { context.stopService(Intent(context, ShareService::class.java)) }

        /** Microphone or camera is allowed now, perhaps the second of them: calls [onStarted]. */
        fun call(context: Context) {
            val service = running ?: return launch(context, Intent(context, ShareService::class.java).setAction(CALL))
            service.report(runCatching { if (service.words == Words.CALL) service.show(Words.CALL, service.callTypes()) }.exceptionOrNull())
        }

        /** The person said yes to showing the screen, which Android wants first: calls [onStarted], at once in a call. */
        fun share(context: Context) {
            val service = running ?: return launch(context, Intent(context, ShareService::class.java))
            service.report(runCatching { service.share() }.exceptionOrNull())
        }

        /** The share is over, the call is not. From behind another app only the words change: what it may use stays as it was. */
        fun shareOver(inFront: Boolean) {
            val service = running ?: return
            if (Build.VERSION.SDK_INT >= 30 && service.callTypes() == 0) return service.stopSelf() // nothing of the call to keep
            service.words = Words.CALL
            service.getSystemService(NotificationManager::class.java).notify(1, service.notification(Words.CALL))
            if (inFront) back()
        }

        /** In front again: the screen is no longer among what it uses. */
        fun back() {
            val service = running ?: return
            if (service.words == Words.CALL) runCatching { service.show(Words.CALL, service.callTypes()) }.onFailure { Log.w("share", "back", it) }
        }

        private fun launch(context: Context, intent: Intent) {
            if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent) else context.startService(intent)
        }
    }

    private var words = Words.CALL

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == STOP) {
            onStopPressed?.invoke()
            return START_NOT_STICKY
        }
        val error = runCatching { if (intent?.action == CALL) show(Words.CALL, callTypes()) else share() }.exceptionOrNull()
        report(error)
        if (error == null) running = this else stopSelf()
        return START_NOT_STICKY
    }

    private fun report(error: Throwable?) {
        onStarted?.invoke(error?.toString())
        onStarted = null
    }

    override fun onDestroy() {
        if (running === this) running = null
        super.onDestroy()
    }

    private enum class Words(val title: String, val text: String) {
        CALL("상담 중이에요", "다른 앱을 보는 동안에는 목소리만 상대에게 가요. 눌러서 돌아가기"),
        SHARING("상대에게 내 화면이 보이고 있어요", "알림과 비밀번호도 보일 수 있어요"),
    }

    private fun notification(words: Words): Notification {
        val open = PendingIntent.getActivity(this, 0, packageManager.getLaunchIntentForPackage(packageName), PendingIntent.FLAG_IMMUTABLE)
        val stop = PendingIntent.getService(this, 1, Intent(this, ShareService::class.java).setAction(STOP), PendingIntent.FLAG_IMMUTABLE)
        val builder = if (Build.VERSION.SDK_INT >= 26) {
            getSystemService(NotificationManager::class.java)
                .createNotificationChannel(NotificationChannel(CHANNEL, "상담과 화면 공유", NotificationManager.IMPORTANCE_LOW))
            Notification.Builder(this, CHANNEL)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }
        @Suppress("DEPRECATION")
        return builder
            .setSmallIcon(R.drawable.ic_share)
            .setContentTitle(words.title)
            .setContentText(words.text)
            .setContentIntent(open)
            .apply { if (words == Words.SHARING) addAction(Notification.Action.Builder(null, "공유 끝내기", stop).build()) }
            .setOngoing(true)
            .build()
    }

    private fun show(words: Words, types: Int) {
        if (Build.VERSION.SDK_INT < 29) startForeground(1, notification(words)) else startForeground(1, notification(words), types)
        this.words = words
    }

    private fun callTypes(): Int {
        var types = 0
        if (Build.VERSION.SDK_INT >= 30) {
            if (granted(Manifest.permission.RECORD_AUDIO)) types = types or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
            if (granted(Manifest.permission.CAMERA)) types = types or ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA
        }
        return types
    }

    private fun share() {
        if (Build.VERSION.SDK_INT < 29) return show(Words.SHARING, 0)
        val screen = ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
        runCatching { show(Words.SHARING, screen or callTypes()) }.onFailure {
            Log.w("share", "with the call", it)
            show(Words.SHARING, screen) // the picture at least
        }
    }

    private fun granted(permission: String) = checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

    /** The app was swiped away: its call is over with it. */
    override fun onTaskRemoved(rootIntent: Intent?) = stopSelf()
}
