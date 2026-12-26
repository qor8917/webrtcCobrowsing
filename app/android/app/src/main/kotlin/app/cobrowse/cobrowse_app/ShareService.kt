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

/** Keeps the screen share, and the call's microphone and camera, going while the person is in another app. */
class ShareService : Service() {
    companion object {
        private const val STOP = "stop"
        private const val CHANNEL = "share"

        /** Told once the service is really in the foreground (null) or could not be (the reason). */
        var onStarted: ((String?) -> Unit)? = null
        var onStopPressed: (() -> Unit)? = null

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
        if (error != null) stopSelf()
        return START_NOT_STICKY
    }

    private fun show() {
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
        val notification = builder
            .setSmallIcon(R.drawable.ic_share)
            .setContentTitle("상대에게 내 화면이 보이고 있어요")
            .setContentText("알림과 비밀번호도 보일 수 있어요")
            .setContentIntent(open)
            .addAction(Notification.Action.Builder(null, "공유 끝내기", stop).build())
            .setOngoing(true)
            .build()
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
