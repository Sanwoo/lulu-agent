import ExpoModulesCore
import Foundation
import UIKit

public final class LuluHostLifecycle: ExpoAppDelegateSubscriber {
  public func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
    lulu_host_install_schedule()
    return true
  }

  public func applicationDidBecomeActive(_ application: UIApplication) {
    Self.record(lulu_host_set_phase(1))
  }

  public func applicationWillResignActive(_ application: UIApplication) {
    Self.record(lulu_host_set_phase(0))
  }

  public func applicationDidEnterBackground(_ application: UIApplication) {
    Self.record(lulu_host_set_phase(2))
  }

  public func applicationWillTerminate(_ application: UIApplication) {
    DispatchQueue.global(qos: .userInitiated).async { Self.record(lulu_host_close()) }
  }

  private nonisolated static func record(_ response: UnsafeMutablePointer<CChar>) {
    defer { lulu_host_free_response(response) }
    let output = String(cString: response)
    if output.hasPrefix("{\"error\":") { NSLog("LuluHost lifecycle %@", output) }
  }
}
