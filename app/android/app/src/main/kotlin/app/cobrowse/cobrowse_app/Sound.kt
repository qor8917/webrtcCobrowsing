package app.cobrowse.cobrowse_app

import android.app.Activity
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.Ringtone
import android.media.RingtoneManager
import android.media.audiofx.AcousticEchoCanceler
import android.os.Build
import android.os.Handler
import android.os.Looper

/** The phone's ringtone while the page rings, by the ringtone's volume; and by which volume the call is heard (web/app-sound.js). */
class Sound(private val activity: Activity) {
    private val audio = activity.getSystemService(AudioManager::class.java)
    private val main = Handler(Looper.getMainLooper())
    private var bell: Ringtone? = null
    private val tooLong = Runnable { bell(false) }
    private val tones = Tones(audio)
    private var dialling = false
    private val noDial = Runnable { tone(null) }

    /** The page says so again every two seconds while it rings: one that hangs does not ring on. */
    fun bell(on: Boolean) {
        main.removeCallbacks(tooLong)
        if (!on) { bell?.stop(); bell = null; return }
        main.postDelayed(tooLong, 7000)
        if (bell == null) bell = RingtoneManager.getRingtone(activity, RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE))?.apply {
            audioAttributes = RINGTONE
            if (Build.VERSION.SDK_INT >= 28) isLooping = true
        }
        if (bell?.isPlaying == false) bell?.play()
    }

    /** "dial" is said again every second while it lasts, like the bell; "end" plays to its end, also when the page goes away. */
    fun tone(kind: String?, notes: List<List<Number>> = emptyList(), every: Int? = null) {
        main.removeCallbacks(noDial)
        if (kind == "dial") {
            main.postDelayed(noDial, 10_000) // one answer of the server may take eight
            if (dialling) return
        }
        tones.stop()
        dialling = kind == "dial"
        activity.volumeControlStream = if (dialling) AudioManager.STREAM_VOICE_CALL else AudioManager.USE_DEFAULT_STREAM_TYPE
        if (notes.isNotEmpty()) tones.play(notes, every)
    }

    fun look(): Map<String, Any> {
        val uses = if (Build.VERSION.SDK_INT < 26) emptyList() else audio.activePlaybackConfigurations.map {
            when (it.audioAttributes.usage) {
                AudioAttributes.USAGE_VOICE_COMMUNICATION -> "voice"
                AudioAttributes.USAGE_MEDIA, AudioAttributes.USAGE_GAME, AudioAttributes.USAGE_UNKNOWN -> "media"
                AudioAttributes.USAGE_NOTIFICATION_RINGTONE -> "ring"
                else -> "other"
            }
        }.distinct().sorted()
        // the buttons at the side change what is heard
        activity.volumeControlStream = if ("voice" in uses) AudioManager.STREAM_VOICE_CALL else AudioManager.USE_DEFAULT_STREAM_TYPE
        val mode = when (audio.mode) { AudioManager.MODE_NORMAL -> "normal"; AudioManager.MODE_IN_COMMUNICATION -> "call"; else -> "other" }
        return mapOf("mode" to mode, "uses" to uses, "aec" to AcousticEchoCanceler.isAvailable())
    }

    fun reset() {
        bell(false)
        if (dialling) tone(null)
        activity.volumeControlStream = AudioManager.USE_DEFAULT_STREAM_TYPE
    }
}
