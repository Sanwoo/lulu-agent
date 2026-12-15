import ExpoModulesCore
import Foundation
import UIKit

public final class LuluHostModule: Module {
  // A pending business request must leave another lane for cancel and approval.
  private static let queue = DispatchQueue(label: "app.lulu.bridge", qos: .userInitiated, attributes: .concurrent)

  public func definition() -> ModuleDefinition {
    Name("LuluHost")

    Function("systemLanguage") {
      Locale.preferredLanguages.first ?? Locale.current.identifier
    }

    Function("perfMark") { (tag: String) in
      NSLog("[LuluPerf] %@", tag)
    }

    AsyncFunction("start") { (promise: Promise) in
      Self.queue.async {
        guard let bundle = Bundle.main.url(forResource: "lulu-business", withExtension: "mjs") else {
          promise.reject("ERR_BUNDLE_MISSING", "business.bundle.locate: lulu-business.mjs is missing from the App bundle")
          return
        }
        do {
          let support = try FileManager.default.url(for: .applicationSupportDirectory,
                                                  in: .userDomainMask, appropriateFor: nil, create: true)
          let raw = support.path.withCString { directory in
            bundle.path.withCString { lulu_host_start(directory, $0) }
          }
          promise.resolve(Self.takeResponse(raw))
        } catch let error as NSError {
          promise.reject("\(error.domain):\(error.code)", "host.data_path: \(error.localizedDescription)")
        }
      }
    }

    AsyncFunction("request") { (command: String, promise: Promise) in
      Self.queue.async {
        let response = command.withCString { lulu_host_request($0) }
        promise.resolve(Self.takeResponse(response))
      }
    }

    AsyncFunction("copyText") { (text: String) in
      UIPasteboard.general.string = text
    }.runOnQueue(.main)
  }

  private static func takeResponse(_ response: UnsafeMutablePointer<CChar>) -> String {
    defer { lulu_host_free_response(response) }
    return String(cString: response)
  }
}

// Each named module has a single native view and can bind independently to an existing session.
public final class LuluDeviceCameraPreviewModule: Module {
  public func definition() -> ModuleDefinition {
    Name("LuluDeviceCameraPreview")
    View(DeviceCameraPreviewView.self) {
      Events("onState")
      Prop("sessionId") { (view: DeviceCameraPreviewView, value: String?) in view.sessionId = value ?? "" }
    }
  }
}

public final class LuluXiaomiCameraPreviewModule: Module {
  public func definition() -> ModuleDefinition {
    Name("LuluXiaomiCameraPreview")
    View(XiaomiCameraPreviewView.self) {
      Events("onState")
      Prop("sessionId") { (view: XiaomiCameraPreviewView, value: String?) in view.sessionId = value ?? "" }
    }
  }
}
