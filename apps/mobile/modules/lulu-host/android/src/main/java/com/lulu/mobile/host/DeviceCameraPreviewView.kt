package com.lulu.mobile.host

import android.content.Context
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import com.lulu.app.DeviceCameraBridge
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView

class DeviceCameraPreviewView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  override val shouldUseAndroidLayout = true
  private val onState by EventDispatcher<Map<String, Any?>>()
  private val preview = DeviceCameraBridge.Preview(context) { state -> onState(state) }

  init { addView(preview, LayoutParams(MATCH_PARENT, MATCH_PARENT)) }

  fun bind(sessionId: String?) { preview.bind(sessionId ?: "") }
}
