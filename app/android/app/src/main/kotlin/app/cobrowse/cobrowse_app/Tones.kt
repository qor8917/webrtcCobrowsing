package app.cobrowse.cobrowse_app

import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTrack
import android.util.Log
import kotlin.math.PI
import kotlin.math.exp
import kotlin.math.min
import kotlin.math.sin

/** What a caller hears until the other side answers, and what is heard when a call is over: by the call's volume (web/phone.js createTones). */
class Tones(private val audio: AudioManager) {
    private var track: AudioTrack? = null

    fun stop() {
        track?.runCatching { release() }
        track = null
    }

    /** notes: [Hz, when (ms)]; every: again after so many ms, null: once */
    fun play(notes: List<List<Number>>, every: Int?) {
        stop()
        val samples = marimba(notes, every)
        // without its sound a call still works
        runCatching {
            track = AudioTrack.Builder()
                .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
                .setAudioFormat(AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT).setSampleRate(RATE).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
                .setTransferMode(AudioTrack.MODE_STATIC)
                .setBufferSizeInBytes(samples.size * 2)
                .build().apply {
                    write(samples, 0, samples.size)
                    if (every != null) setLoopPoints(0, samples.size, -1)
                    speaker()?.let { preferredDevice = it }
                    play()
                }
        }.onFailure { Log.w("Tones", it) }
    }

    /** Android plays the call's volume at the ear, but the phone is looked at. null: leave it to Android, there are headphones. */
    private fun speaker(): AudioDeviceInfo? {
        val outputs = audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
        if (outputs.any { it.type !in BUILT_IN }) return null
        return outputs.find { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }
    }

    /** Each note is struck and dies away; two octaves above it a short knock, as wood makes. What rings on at the end of a round goes into the next one. */
    private fun marimba(notes: List<List<Number>>, every: Int?): ShortArray {
        val tail = (RATE * 1.2).toInt()
        val size = if (every != null) RATE * every.coerceIn(500, 10_000) / 1000 else notes.maxOf { start(it) } + tail
        val sum = DoubleArray(size)
        for (note in notes) {
            val hz = note[0].toDouble()
            for (i in 0 until tail) {
                val t = i.toDouble() / RATE
                val wave = sin(2 * PI * hz * t) * exp(-t / 0.21) + 0.15 * sin(8 * PI * hz * t) * exp(-t / 0.035)
                val gently = min(1.0, t / 0.006) * min(1.0, (tail - i) / (RATE * 0.05)) // no click at either end
                val at = start(note) + i
                if (at < size || every != null) sum[at % size] += wave * gently * LOUD
            }
        }
        return ShortArray(size) { (sum[it].coerceIn(-1.0, 1.0) * Short.MAX_VALUE).toInt().toShort() }
    }

    private fun start(note: List<Number>) = RATE * note[1].toInt() / 1000

    private companion object {
        const val RATE = 48_000
        const val LOUD = 0.4
        // the telephony "device" is no headphone, and neither are the rest a phone always lists
        val BUILT_IN = setOf(AudioDeviceInfo.TYPE_BUILTIN_EARPIECE, AudioDeviceInfo.TYPE_BUILTIN_SPEAKER, AudioDeviceInfo.TYPE_TELEPHONY, AudioDeviceInfo.TYPE_REMOTE_SUBMIX, 24 /* TYPE_BUILTIN_SPEAKER_SAFE */)
    }
}
