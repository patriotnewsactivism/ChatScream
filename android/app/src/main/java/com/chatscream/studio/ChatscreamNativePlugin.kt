package com.chatscream.studio

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.graphics.PixelFormat
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.hardware.usb.UsbConstants
import android.hardware.usb.UsbManager
import android.media.ImageReader
import android.media.MediaCodecList
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.PowerManager
import androidx.activity.result.ActivityResult
import androidx.camera.core.CameraSelector
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.core.content.ContextCompat
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin

/**
 * `chatscream-native` — the local native module behind the ChatScream
 * Android container (Phase 2, Assembly Bible item 8).
 *
 * This is what makes the container a native app rather than a wrapped
 * website: Camera2 enumeration + CameraX queries, MediaCodec hardware
 * encoder discovery, PowerManager thermal state, UsbManager video-device
 * discovery, a foreground service that keeps a live broadcast alive, and
 * a MediaProjection screen-capture handshake. Registered in MainActivity
 * before the Capacitor bridge is created.
 *
 * Every method is defensive: a missing service or an unsupported API
 * level yields an empty result (or a rejection with a message), never a
 * crash. Thermal status needs API 29+; below that it reports "unknown".
 *
 * NOTE: this file is not compiled in this workspace — there is no
 * Android SDK here. It is written against the installed Capacitor 9
 * sources (BridgeActivity / Plugin / PluginCall / JSObject) and the
 * Android SDK APIs at compileSdk 37. Run a Gradle build on a dev
 * machine or CI with an Android SDK before shipping.
 */
@CapacitorPlugin(name = "ChatscreamNative")
class ChatscreamNativePlugin : Plugin() {

    private var mediaProjection: MediaProjection? = null
    private var virtualDisplay: VirtualDisplay? = null
    private var imageReader: ImageReader? = null

    @PluginMethod
    fun getCapabilities(call: PluginCall) {
        val result = JSObject()
        result.put("hardwareEncoders", hardwareEncoders())
        result.put("thermalStatus", thermalStatus())
        result.put("usbCameras", usbCameras())
        result.put("cameras", camera2Cameras())
        call.resolve(result)
    }

    @PluginMethod
    fun listCameras(call: PluginCall) {
        try {
            val providerFuture = ProcessCameraProvider.getInstance(context)
            providerFuture.addListener(
                {
                    try {
                        val provider = providerFuture.get()
                        val cameras = JSArray()
                        for (cameraInfo in provider.availableCameraInfos) {
                            val info = JSObject()
                            info.put("lensFacing", lensFacingName(cameraInfo.lensFacing))
                            cameras.put(info)
                        }
                        call.resolve(JSObject().put("cameras", cameras))
                    } catch (e: Exception) {
                        call.reject("CameraX query failed", e)
                    }
                },
                ContextCompat.getMainExecutor(context),
            )
        } catch (e: Exception) {
            call.reject("CameraX unavailable", e)
        }
    }

    @PluginMethod
    fun getThermalStatus(call: PluginCall) {
        call.resolve(JSObject().put("status", thermalStatus()))
    }

    @PluginMethod
    fun getHardwareEncoders(call: PluginCall) {
        call.resolve(JSObject().put("encoders", hardwareEncoders()))
    }

    @PluginMethod
    fun listUsbCameras(call: PluginCall) {
        call.resolve(JSObject().put("cameras", usbCameras()))
    }

    @PluginMethod
    fun startBroadcastService(call: PluginCall) {
        val title = call.getString("title", "ChatScream is live")
        val intent = Intent(context, BroadcastService::class.java).apply {
            action = BroadcastService.ACTION_START
            putExtra(BroadcastService.EXTRA_TITLE, title)
        }
        ContextCompat.startForegroundService(context, intent)
        call.resolve()
    }

    @PluginMethod
    fun stopBroadcastService(call: PluginCall) {
        val intent = Intent(context, BroadcastService::class.java).apply {
            action = BroadcastService.ACTION_STOP
        }
        context.stopService(intent)
        call.resolve()
    }

    /**
     * Ask the user for screen-capture permission. On Android 14+ the
     * projection may only be used from a mediaProjection foreground
     * service, so the broadcast service is (re)started with the combined
     * mediaPlayback|mediaProjection type first. The result arrives in
     * [handleScreenCaptureResult].
     */
    @PluginMethod
    fun requestScreenCapture(call: PluginCall) {
        try {
            val projectionManager =
                context.getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
            val serviceIntent = Intent(context, BroadcastService::class.java).apply {
                action = BroadcastService.ACTION_START_PROJECTION
                putExtra(BroadcastService.EXTRA_TITLE, "ChatScream screen capture")
            }
            ContextCompat.startForegroundService(context, serviceIntent)
            val captureIntent = projectionManager.createScreenCaptureIntent()
            startActivityForResult(call, captureIntent, "handleScreenCaptureResult")
        } catch (e: Exception) {
            call.reject("Screen capture unavailable", e)
        }
    }

    @ActivityCallback
    fun handleScreenCaptureResult(call: PluginCall, result: ActivityResult) {
        if (result.resultCode != Activity.RESULT_OK || result.data == null) {
            call.resolve(JSObject().put("granted", false))
            return
        }
        try {
            val projectionManager =
                context.getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
            val projection = projectionManager.getMediaProjection(result.resultCode, result.data!!)
            val metrics = context.resources.displayMetrics
            val reader = ImageReader.newInstance(
                metrics.widthPixels,
                metrics.heightPixels,
                PixelFormat.RGBA_8888,
                2,
            )
            val display = projection.createVirtualDisplay(
                "ChatscreamScreen",
                metrics.widthPixels,
                metrics.heightPixels,
                metrics.densityDpi,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                reader.surface,
                null,
                null,
            )
            mediaProjection = projection
            virtualDisplay = display
            imageReader = reader
            call.resolve(JSObject().put("granted", true))
        } catch (e: Exception) {
            call.reject("Screen capture failed", e)
        }
    }

    @PluginMethod
    fun stopScreenCapture(call: PluginCall) {
        releaseCapture()
        call.resolve()
    }

    override fun handleOnDestroy() {
        releaseCapture()
    }

    private fun releaseCapture() {
        try {
            virtualDisplay?.release()
        } catch (_: Exception) {
        }
        try {
            imageReader?.close()
        } catch (_: Exception) {
        }
        try {
            mediaProjection?.stop()
        } catch (_: Exception) {
        }
        virtualDisplay = null
        imageReader = null
        mediaProjection = null
    }

    /** Hardware video encoders (MediaCodec) that support AVC or HEVC. */
    private fun hardwareEncoders(): JSArray {
        val encoders = JSArray()
        try {
            val codecList = MediaCodecList(MediaCodecList.REGULAR_CODECS)
            for (info in codecList.codecInfos) {
                if (!info.isEncoder) continue
                val types = info.supportedTypes
                if (types.contains("video/avc") || types.contains("video/hevc")) {
                    encoders.put(info.name)
                }
            }
        } catch (_: Exception) {
        }
        return encoders
    }

    /** Current thermal state (PowerManager); "unknown" below API 29. */
    private fun thermalStatus(): String {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return "unknown"
        return try {
            val powerManager = context.getSystemService(Context.POWER_SERVICE) as PowerManager
            when (powerManager.currentThermalStatus) {
                PowerManager.THERMAL_STATUS_NONE -> "none"
                PowerManager.THERMAL_STATUS_LIGHT -> "light"
                PowerManager.THERMAL_STATUS_MODERATE -> "moderate"
                PowerManager.THERMAL_STATUS_SEVERE -> "severe"
                PowerManager.THERMAL_STATUS_CRITICAL -> "critical"
                PowerManager.THERMAL_STATUS_EMERGENCY -> "emergency"
                PowerManager.THERMAL_STATUS_SHUTDOWN -> "shutdown"
                else -> "unknown"
            }
        } catch (_: Exception) {
            "unknown"
        }
    }

    /** USB video-class devices (webcams / capture cards) via UsbManager. */
    private fun usbCameras(): JSArray {
        val cameras = JSArray()
        try {
            val usbManager = context.getSystemService(Context.USB_SERVICE) as UsbManager
            for (device in usbManager.deviceList.values) {
                for (i in 0 until device.interfaceCount) {
                    if (device.getInterface(i).interfaceClass == UsbConstants.USB_CLASS_VIDEO) {
                        cameras.put(device.productName ?: device.deviceName)
                        break
                    }
                }
            }
        } catch (_: Exception) {
        }
        return cameras
    }

    /** Physical cameras via Camera2 (CameraManager + characteristics). */
    private fun camera2Cameras(): JSArray {
        val cameras = JSArray()
        try {
            val cameraManager = context.getSystemService(Context.CAMERA_SERVICE) as CameraManager
            for (cameraId in cameraManager.cameraIdList) {
                val characteristics = cameraManager.getCameraCharacteristics(cameraId)
                val info = JSObject()
                info.put("id", cameraId)
                info.put(
                    "lensFacing",
                    lensFacingName(characteristics.get(CameraCharacteristics.LENS_FACING)),
                )
                info.put(
                    "hardwareLevel",
                    when (characteristics.get(CameraCharacteristics.INFO_SUPPORTED_HARDWARE_LEVEL)) {
                        CameraCharacteristics.INFO_SUPPORTED_HARDWARE_LEVEL_LEGACY -> "legacy"
                        CameraCharacteristics.INFO_SUPPORTED_HARDWARE_LEVEL_LIMITED -> "limited"
                        CameraCharacteristics.INFO_SUPPORTED_HARDWARE_LEVEL_FULL -> "full"
                        CameraCharacteristics.INFO_SUPPORTED_HARDWARE_LEVEL_3 -> "level3"
                        CameraCharacteristics.INFO_SUPPORTED_HARDWARE_LEVEL_EXTERNAL -> "external"
                        else -> "unknown"
                    },
                )
                cameras.put(info)
            }
        } catch (_: Exception) {
        }
        return cameras
    }

    private fun lensFacingName(facing: Int?): String = when (facing) {
        CameraCharacteristics.LENS_FACING_FRONT,
        CameraSelector.LENS_FACING_FRONT -> "front"
        CameraCharacteristics.LENS_FACING_BACK,
        CameraSelector.LENS_FACING_BACK -> "back"
        CameraCharacteristics.LENS_FACING_EXTERNAL,
        CameraSelector.LENS_FACING_EXTERNAL -> "external"
        else -> "unknown"
    }
}
