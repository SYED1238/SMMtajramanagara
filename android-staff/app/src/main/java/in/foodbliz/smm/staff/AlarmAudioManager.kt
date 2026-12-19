package `in`.foodbliz.smm.staff

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.Ringtone
import android.media.RingtoneManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.VibrationAttributes
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.util.Log

/**
 * Native alarm audio, focus, wake-lock, and vibration controller for Kitchen-In and Waiter apps.
 * Plays distinct bundled raw WAV alerts with clean RingtoneManager fallback and auto-stop safety.
 */
object AlarmAudioManager {
    private const val TAG = "AlarmAudioManager"
    private const val MAX_LOOP_DURATION_MS = 3 * 60 * 1000L
    private const val SINGLE_BURST_RELEASE_MS = 3_500L

    private val lock = Any()
    private val mainHandler = Handler(Looper.getMainLooper())

    private var mediaPlayer: MediaPlayer? = null
    private var fallbackRingtone: Ringtone? = null
    private var audioManager: AudioManager? = null
    private var audioFocusRequest: AudioFocusRequest? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private var autoStopRunnable: Runnable? = null

    @Volatile
    private var ringing: Boolean = false

    fun isRinging(): Boolean = ringing

    fun startAlarm(context: Context, type: String, loopSound: Boolean) {
        val appCtx = context.applicationContext
        val rawResId = resolveRawSoundForType(type)

        synchronized(lock) {
            stopAlarmInternal(releaseAudioFocus = false)
            ringing = true
            acquireWakeLock(appCtx)
            val usage = resolvePlaybackUsage(appCtx)
            acquireAudioFocus(appCtx, usage)

            var started = startMediaPlayer(appCtx, rawResId, usage, loopSound)
            if (!started) {
                started = startFallbackRingtone(appCtx, usage, loopSound)
            }
            if (!started) {
                Log.w(TAG, "Unable to start alarm audio via MediaPlayer or Ringtone")
            }

            startVibration(appCtx, type, loop = loopSound)

            val timeoutMs = if (loopSound) MAX_LOOP_DURATION_MS else SINGLE_BURST_RELEASE_MS
            val runnable = Runnable { stopAlarm(appCtx) }
            autoStopRunnable = runnable
            mainHandler.postDelayed(runnable, timeoutMs)
        }
    }

    fun playReminderPing(context: Context) {
        val appCtx = context.applicationContext
        synchronized(lock) {
            // Never interrupt an active urgent looping alarm
            if (ringing) return
        }
        startAlarm(appCtx, "reminder", loopSound = false)
    }

    fun stopAlarm(context: Context? = null) {
        synchronized(lock) {
            stopAlarmInternal(releaseAudioFocus = true, context = context)
            ringing = false
        }
    }

    fun vibrate(context: Context, patternType: String) {
        synchronized(lock) {
            // Guard active continuous alarm waveform against premature cancellation
            if (ringing) return
        }
        val appCtx = context.applicationContext
        val pattern = when (patternType.trim().lowercase()) {
            "cancel", "urgent" -> longArrayOf(0, 350, 120, 350, 120, 500)
            "food_ready", "ready", "double" -> longArrayOf(0, 240, 110, 240)
            "new_ticket", "ticket" -> longArrayOf(0, 300, 120, 300)
            else -> longArrayOf(0, 180, 90, 180)
        }
        vibratePattern(appCtx, pattern, repeat = false)
    }

    private fun resolveRawSoundForType(type: String): Int {
        return when (type.trim().lowercase()) {
            "new_ticket", "ticket" -> R.raw.alarm_ticket
            "cancel", "inventory_alert" -> R.raw.alarm_cancel
            else -> R.raw.alarm_ready
        }
    }

    private fun resolvePlaybackUsage(context: Context): Int {
        return try {
            val am = audioManager ?: (context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager).also {
                audioManager = it
            }
            if (am != null) {
                val alarmVol = am.getStreamVolume(AudioManager.STREAM_ALARM)
                if (alarmVol > 0) return AudioAttributes.USAGE_ALARM
                val ringVol = am.getStreamVolume(AudioManager.STREAM_RING)
                if (ringVol > 0) return AudioAttributes.USAGE_NOTIFICATION_RINGTONE
                val mediaVol = am.getStreamVolume(AudioManager.STREAM_MUSIC)
                if (mediaVol > 0) return AudioAttributes.USAGE_MEDIA
            }
            AudioAttributes.USAGE_ALARM
        } catch (_: Exception) {
            AudioAttributes.USAGE_ALARM
        }
    }

    private fun startMediaPlayer(context: Context, rawResId: Int, usage: Int, loopSound: Boolean): Boolean {
        val mp = MediaPlayer()
        return try {
            mp.setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(usage)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build()
            )
            context.resources.openRawResourceFd(rawResId)?.use { afd ->
                mp.setDataSource(afd.fileDescriptor, afd.startOffset, afd.length)
            } ?: return false
            mp.isLooping = loopSound
            mp.setOnErrorListener { _, _, _ ->
                stopAlarm(context)
                true
            }
            if (!loopSound) {
                mp.setOnCompletionListener {
                    stopAlarm(context)
                }
            }
            mp.prepare()
            mp.start()
            mediaPlayer = mp
            true
        } catch (e: Exception) {
            Log.w(TAG, "MediaPlayer start failed: ${e.message}")
            try {
                mp.release()
            } catch (_: Exception) {
            }
            false
        }
    }

    private fun startFallbackRingtone(context: Context, usage: Int, loopSound: Boolean): Boolean {
        val uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
            ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)
            ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
            ?: return false
        return try {
            val ringtone = RingtoneManager.getRingtone(context, uri) ?: return false
            ringtone.audioAttributes = AudioAttributes.Builder()
                .setUsage(usage)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build()
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                ringtone.isLooping = loopSound
            }
            ringtone.play()
            fallbackRingtone = ringtone
            true
        } catch (e: Exception) {
            Log.w(TAG, "Fallback ringtone failed: ${e.message}")
            false
        }
    }

    private fun startVibration(context: Context, type: String, loop: Boolean) {
        val pattern = when (type.trim().lowercase()) {
            "cancel", "inventory_alert" -> longArrayOf(0, 450, 140, 450, 140, 650)
            "new_ticket" -> longArrayOf(0, 420, 200, 420, 200, 600)
            else -> longArrayOf(0, 320, 180, 320, 220, 480)
        }
        vibratePattern(context, pattern, repeat = loop)
    }

    private fun vibratePattern(context: Context, pattern: LongArray, repeat: Boolean) {
        try {
            val vibrator = getVibrator(context) ?: return
            if (!vibrator.hasVibrator()) return
            val repeatIndex = if (repeat) 0 else -1
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                val attrs = VibrationAttributes.Builder()
                    .setUsage(VibrationAttributes.USAGE_ALARM)
                    .build()
                vibrator.vibrate(VibrationEffect.createWaveform(pattern, repeatIndex), attrs)
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                @Suppress("DEPRECATION")
                val attrs = AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ALARM)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build()
                @Suppress("DEPRECATION")
                vibrator.vibrate(VibrationEffect.createWaveform(pattern, repeatIndex), attrs)
            } else {
                @Suppress("DEPRECATION")
                vibrator.vibrate(pattern, repeatIndex)
            }
        } catch (e: Exception) {
            Log.w(TAG, "Vibration failed: ${e.message}")
        }
    }

    private fun getVibrator(context: Context): Vibrator? {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val vm = context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager
            vm?.defaultVibrator
        } else {
            @Suppress("DEPRECATION")
            context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
        }
    }

    private fun acquireAudioFocus(context: Context, usage: Int) {
        try {
            val am = audioManager ?: (context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager).also {
                audioManager = it
            } ?: return
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                    .setAudioAttributes(
                        AudioAttributes.Builder()
                            .setUsage(usage)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                            .build()
                    )
                    .setAcceptsDelayedFocusGain(false)
                    .build()
                audioFocusRequest = req
                am.requestAudioFocus(req)
            } else {
                @Suppress("DEPRECATION")
                am.requestAudioFocus(null, AudioManager.STREAM_ALARM, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
            }
        } catch (_: Exception) {
        }
    }

    private fun releaseAudioFocus() {
        try {
            val am = audioManager ?: return
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                audioFocusRequest?.let { am.abandonAudioFocusRequest(it) }
                audioFocusRequest = null
            } else {
                @Suppress("DEPRECATION")
                am.abandonAudioFocus(null)
            }
        } catch (_: Exception) {
        }
    }

    private fun acquireWakeLock(context: Context) {
        try {
            if (wakeLock?.isHeld == true) return
            val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "SMMStaff::AlarmAudioWakeLock").apply {
                setReferenceCounted(false)
                acquire(MAX_LOOP_DURATION_MS + 10_000L)
            }
        } catch (_: Exception) {
        }
    }

    private fun releaseWakeLock() {
        try {
            if (wakeLock?.isHeld == true) {
                wakeLock?.release()
            }
        } catch (_: Exception) {
        }
        wakeLock = null
    }

    private fun stopAlarmInternal(releaseAudioFocus: Boolean, context: Context? = null) {
        autoStopRunnable?.let { mainHandler.removeCallbacks(it) }
        autoStopRunnable = null

        mediaPlayer?.let { mp ->
            try {
                if (mp.isPlaying) mp.stop()
            } catch (_: Exception) {
            }
            try {
                mp.release()
            } catch (_: Exception) {
            }
        }
        mediaPlayer = null

        fallbackRingtone?.let { rt ->
            try {
                if (rt.isPlaying) rt.stop()
            } catch (_: Exception) {
            }
        }
        fallbackRingtone = null

        try {
            val effectiveCtx = context?.applicationContext ?: MainActivity.getAppContextOrNull()
            if (effectiveCtx != null) {
                getVibrator(effectiveCtx)?.cancel()
            }
        } catch (_: Exception) {
        }

        if (releaseAudioFocus) {
            releaseAudioFocus()
        }
        releaseWakeLock()
    }
}
