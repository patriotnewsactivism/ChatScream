package com.chatscream.studio

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat

/**
 * Foreground service that keeps a ChatScream broadcast alive on Android
 * (Phase 2, Assembly Bible item 8).
 *
 * Started by the `chatscream-native` plugin when the studio goes live
 * (see `services/nativeBridge.ts` / `App.tsx`) and stopped when the
 * stream ends. Without it, Android may kill the app minutes after it
 * backgrounds, dropping the broadcast.
 *
 * Types: `mediaPlayback` for the keep-alive, plus `mediaProjection`
 * when screen capture is running (Android 14 requires a
 * mediaProjection foreground service before a MediaProjection may be
 * used). Declared in `AndroidManifest.xml` with the matching
 * FOREGROUND_SERVICE_* permissions.
 *
 * The notification is persistent while live; tapping it returns to the
 * studio. On Android 13+ the notification only appears if the user
 * granted POST_NOTIFICATIONS — the service itself still runs.
 */
class BroadcastService : Service() {

    companion object {
        const val ACTION_START = "com.chatscream.studio.action.START"
        const val ACTION_START_PROJECTION = "com.chatscream.studio.action.START_PROJECTION"
        const val ACTION_STOP = "com.chatscream.studio.action.STOP"
        const val EXTRA_TITLE = "title"
        const val CHANNEL_ID = "chatscream_broadcast"
        const val NOTIFICATION_ID = 1
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_START_PROJECTION -> {
                startForegroundWithType(
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK or
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION,
                    intent.getStringExtra(EXTRA_TITLE),
                )
            }
            else -> {
                startForegroundWithType(
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK,
                    intent?.getStringExtra(EXTRA_TITLE),
                )
            }
        }
        return START_STICKY
    }

    private fun startForegroundWithType(type: Int, title: String?) {
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val channel = NotificationChannel(
            CHANNEL_ID,
            "Broadcast",
            NotificationManager.IMPORTANCE_LOW,
        )
        manager.createNotificationChannel(channel)
        val launchIntent = Intent(this, MainActivity::class.java)
        val pendingIntent = PendingIntent.getActivity(
            this,
            0,
            launchIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val notification: Notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle(title ?: "ChatScream is live")
            .setContentText("Your broadcast is running.")
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentIntent(pendingIntent)
            .setOngoing(true)
            .build()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, notification, type)
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }
}
