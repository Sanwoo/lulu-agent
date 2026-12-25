import ExpoModulesCore
import UIKit

class CameraPreviewView: ExpoView {
  let onState = EventDispatcher()
  class var usesDeviceCamera: Bool { false }
  private var handle: UnsafeMutableRawPointer?
  private var timer: Timer?
  private var previousSession: UInt = 0
  private var previousSample = UInt64.max

  var sessionId: String = "" {
    didSet { if oldValue != sessionId { observe() } }
  }

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    handle = Self.usesDeviceCamera ? lulu_device_camera_view_create() : lulu_camera_view_create()
    if let handle {
      let preview = Unmanaged<UIView>.fromOpaque(handle).takeUnretainedValue()
      preview.frame = bounds
      preview.autoresizingMask = [.flexibleWidth, .flexibleHeight]
      addSubview(preview)
    }
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    observe()
  }

  private func observe() {
    timer?.invalidate()
    timer = nil
    poll()
    guard window != nil, !sessionId.isEmpty else { return }
    #if targetEnvironment(simulator)
    let interval = Self.usesDeviceCamera ? 0.12 : 0.25
    #else
    let interval = 0.25
    #endif
    let observer = Timer(timeInterval: interval, repeats: true) { [weak self] _ in self?.poll() }
    RunLoop.main.add(observer, forMode: .common)
    timer = observer
  }

  private func poll() {
    guard let handle else { return }
    let id = window == nil ? "" : sessionId
    let response = id.withCString { name in
      if Self.usesDeviceCamera { return lulu_host_device_camera_poll(handle, name, &previousSession, &previousSample) }
      return lulu_host_xiaomi_camera_poll(handle, name, &previousSession)
    }
    guard let response else { return }
    defer { lulu_host_free_response(response) }
    let data = Data(bytes: UnsafeRawPointer(response), count: Int(strlen(response)))
    do {
      if let state = try JSONSerialization.jsonObject(with: data) as? [String: Any] { onState(state) }
    } catch let error as NSError {
      NSLog("camera.preview.decode [%@:%ld] %@", error.domain, error.code, error.localizedDescription)
    }
  }

  deinit {
    timer?.invalidate()
    if let handle {
      if Self.usesDeviceCamera { lulu_device_camera_view_release(handle) }
      else { lulu_camera_view_release(handle) }
    }
  }
}

final class DeviceCameraPreviewView: CameraPreviewView {
  override class var usesDeviceCamera: Bool { true }
}

final class XiaomiCameraPreviewView: CameraPreviewView {}
