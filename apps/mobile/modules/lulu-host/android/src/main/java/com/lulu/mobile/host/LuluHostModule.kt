package com.lulu.mobile.host

import android.app.Activity
import android.app.Application
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.os.Bundle
import android.util.Log
import android.view.View
import android.view.WindowManager
import androidx.annotation.Keep
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import com.lulu.app.CameraMedia
import com.lulu.app.DeviceCameraBridge
import com.lulu.app.LuluAudioBridge
import com.lulu.app.MiotLoginDialog
import com.lulu.app.ScheduleBridge
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.withContext
import java.io.File
import java.io.IOException
import java.lang.ref.WeakReference
import java.util.Locale
import java.util.concurrent.Executors

class LuluHostModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("LuluHost")

    Function("systemLanguage") { Locale.getDefault().toLanguageTag() }

    Function("perfMark") { tag: String ->
      Log.i("LuluPerf", tag)
      Unit
    }

    AsyncFunction("start") Coroutine { ->
      val reactContext = appContext.reactContext
        ?: throw CodedException("ERR_NO_CONTEXT", "host.data_path: Android application context is unavailable", null)
      val context = reactContext.applicationContext
      withContext(Dispatchers.Main) {
        val activity = appContext.currentActivity
        val resumed = (activity as? LifecycleOwner)?.lifecycle?.currentState?.isAtLeast(Lifecycle.State.RESUMED) == true
        LuluHostBridge.observe(context as Application, activity, resumed)
      }
      withContext(LuluHostBridge.processDispatcher) {
        LuluHostBridge.startApplication(context)
      }
    }

    AsyncFunction("request") Coroutine { command: String ->
      withContext(Dispatchers.IO) { LuluHostBridge.request(command) }
    }

    AsyncFunction("copyText") Coroutine { text: String ->
      withContext(Dispatchers.Main) {
        val clipboard = appContext.reactContext?.getSystemService(ClipboardManager::class.java)
          ?: throw CodedException("ERR_CLIPBOARD_UNAVAILABLE", "model.clipboard: Android clipboard is unavailable", null)
        clipboard.setPrimaryClip(ClipData.newPlainText("Lulu", text))
      }
    }

    AsyncFunction("restoreKeyboardFocus") { viewTag: Int ->
      val view = appContext.findView<View>(viewTag)
      // A user may open the reply by keyboard and close it by touch.
      if (view?.isInTouchMode == true) view.requestFocusFromTouch() else view?.requestFocus() ?: false
    }.runOnQueue(Queues.MAIN)
  }
}

class LuluDeviceCameraPreviewModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("LuluDeviceCameraPreview")
    View(DeviceCameraPreviewView::class) {
      Events("onState")
      Prop("sessionId") { view: DeviceCameraPreviewView, value: String? -> view.bind(value) }
    }
  }
}

class LuluXiaomiCameraPreviewModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("LuluXiaomiCameraPreview")
    View(XiaomiCameraPreviewView::class) {
      Events("onState")
      Prop("sessionId") { view: XiaomiCameraPreviewView, value: String? -> view.bind(value) }
    }
  }
}

@Keep
private object LuluHostBridge {
  init {
    System.loadLibrary("onnxruntime")
    System.loadLibrary("sherpa-onnx-c-api")
    System.loadLibrary("lulu_mobile_host")
  }

  @Volatile
  private var application: Context? = null
  private var observing = false
  private val processOperations = Executors.newSingleThreadExecutor { Thread(it, "lulu-process-host") }
  val processDispatcher = processOperations.asCoroutineDispatcher()

  fun observe(app: Application, current: Activity?, resumed: Boolean) {
    if (observing) return
    observing = true
    LuluAudioBridge.initialize(app)
    DeviceCameraBridge.initialize(app)
    CameraMedia.registerVm()
    MiotLoginDialog.registerVm()
    ScheduleBridge.initialize(app)
    current?.let { ScheduleBridge.captureIntent(it.intent) }
    if (resumed) {
      current?.let(::foreground)
      record(setPhase(1))
    }
    app.registerActivityLifecycleCallbacks(object : Application.ActivityLifecycleCallbacks {
      private var owner = WeakReference(current)

      override fun onActivityResumed(activity: Activity) {
        if (activity.componentName.className != "${app.packageName}.MainActivity") return
        owner = WeakReference(activity)
        foreground(activity)
        record(setPhase(1))
      }

      override fun onActivityPaused(activity: Activity) {
        if (owner.get() === activity) {
          LuluAudioBridge.background(activity)
          DeviceCameraBridge.background(activity)
          CameraMedia.foreground(false)
          MiotLoginDialog.background(activity)
          ScheduleBridge.detachActivity(activity)
          activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
          record(setPhase(0))
        }
      }

      override fun onActivityStopped(activity: Activity) {
        if (owner.get() === activity) record(setPhase(2))
      }

      override fun onActivityDestroyed(activity: Activity) {
        if (owner.get() !== activity || !activity.isFinishing || activity.isChangingConfigurations) return
        owner.clear()
        processOperations.execute { record(close()) }
      }

      override fun onActivityCreated(activity: Activity, state: Bundle?) = Unit
      override fun onActivityStarted(activity: Activity) = Unit
      override fun onActivitySaveInstanceState(activity: Activity, state: Bundle) = Unit
    })
  }

  private fun foreground(activity: Activity) {
    LuluAudioBridge.foreground(activity)
    DeviceCameraBridge.foreground(activity)
    CameraMedia.foreground(true)
    MiotLoginDialog.foreground(activity)
    ScheduleBridge.attachActivity(activity)
    activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
  }

  private fun record(reply: String) {
    if (reply.startsWith("{\"error\":")) Log.e("LuluHost", reply)
  }

  fun startApplication(context: Context): String {
    application = context
    val bundle = try {
      context.assets.open("lulu-business.mjs").bufferedReader(Charsets.UTF_8).use { it.readText() }
    } catch (error: IOException) {
      throw CodedException("ERR_BUNDLE_READ", "business.bundle.read: ${error.javaClass.name}: ${error.message}", error)
    }
    return start(context.filesDir.absolutePath, context.applicationInfo.nativeLibraryDir, bundle)
  }

  @Keep
  @JvmStatic
  fun copyLinuxArchive(destination: String) {
    val context = checkNotNull(application) { "Android application context is unavailable" }
    context.assets.open("lulu-alpine-rootfs.bin").use { input ->
      File(destination).outputStream().use { output -> input.copyTo(output, 64 * 1024) }
    }
  }

  @JvmStatic external fun start(files: String, libraries: String, bundle: String): String
  @JvmStatic external fun request(command: String): String
  @JvmStatic external fun setPhase(phase: Int): String
  @JvmStatic external fun close(): String
}
