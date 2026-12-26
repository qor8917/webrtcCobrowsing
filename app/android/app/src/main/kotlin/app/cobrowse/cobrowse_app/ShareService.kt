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

/**
 * Keeps the screen share, and the call's microphone and camera, going while the person is in another app: Android takes both
 * from an app that is not seen, unless such a notification is there. It cannot be put up again from the background, so when the
 * share ends out there it stays, with other words, until they are back in the app or the call is over.
 */
class ShareService : Service() {
    companion object {
        private const val STOP = "stop"
        private const val CHANNEL = "share"

        /** Told once the service is really in the foreground (null) or could not be (the reason). */
        var onStarted: ((String?) -> Unit)? = null
        var onStopPressed: (() -> Unit)? = null

        private var running: ShareService? = null
        private var staying = false

        fun stop(context: Context) { context.stopService(Intent(context, ShareService::class.java)) }

        /** The share is over, the call is not. Only the words change: the service keeps what it was allowed at its start. */
        fun stay() {
            val service = running ?: return
            staying = true
            service.getSystemService(NotificationManager::class.java).notify(1, service.notification(sharing = false))
        }

        fun back(context: Context) { if (staying) stop(context) }

        fun start(context: Context) {
            val intent = Intent(context, ShareService::class.java)
            if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent) else context.startService(intent)
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == STOP) {
            onStopPressed?.invoke()
            return START_NOT_STICKY
        }
        val error = runCatching { show() }.exceptionOrNull()
        onStarted?.invoke(error?.toString())
        onStarted = null
        if (error != null) stopSelf() else { running = this; staying = false }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        if (running === this) { running = null; staying = false }
        super.onDestroy()
    }

    private fun notification(sharing: Boolean): Notification {
        val open = PendingIntent.getActivity(this, 0, packageManager.getLaunchIntentForPackage(packageName), PendingIntent.FLAG_IMMUTABLE)
        val stop = PendingIntent.getService(this, 1, Intent(this, ShareService::class.java).setAction(STOP), PendingIntent.FLAG_IMMUTABLE)
        val builder = if (Build.VERSION.SDK_INT >= 26) {
            getSystemService(NotificationManager::class.java)
                .createNotificationChannel(NotificationChannel(CHANNEL, "화면 공유", NotificationManager.IMPORTANCE_LOW))
            Notification.Builder(this, CHANNEL)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }
        @Suppress("DEPRECATION")
        return builder
            .setSmallIcon(R.drawable.ic_share)
            .setContentTitle(if (sharing) "상대에게 내 화면이 보이고 있어요" else "상담 중이에요")
            .setContentText(if (sharing) "알림과 비밀번호도 보일 수 있어요" else "화면 공유는 끝났고, 목소리와 카메라는 계속 상대에게 가요. 눌러서 돌아가기")
            .setContentIntent(open)
            .apply { if (sharing) addAction(Notification.Action.Builder(null, "공유 끝내기", stop).build()) }
            .setOngoing(true)
            .build()
    }

    private fun show() {
        val notification = notification(sharing = true)
        if (Build.VERSION.SDK_INT < 29) return startForeground(1, notification)
        var types = ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
        if (Build.VERSION.SDK_INT >= 30) {
            if (granted(Manifest.permission.RECORD_AUDIO)) types = types or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
            if (granted(Manifest.permission.CAMERA)) types = types or ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA
        }
        startForeground(1, notification, types)
    }

    private fun granted(permission: String) = checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

    /** The app was swiped away: its call is over with it. */
    override fun onTaskRemoved(rootIntent: Intent?) = stopSelf()
}
