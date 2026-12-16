import {
  installNativeCompat,
  type NativeCompatHost,
} from "../../../packages/node-compat/src/host/native-host.js";
import type { Vault } from "./vault.js";

export async function openRuntime(host: NativeCompatHost, vault: Vault, openOAuthUrl?: (url: string) => void) {
  // 原生兼容层必须先于业务模块加载；延迟 import 失败时也不能泄漏已安装的 host。
  const release = installNativeCompat(host);
  try {
    const { MobileRuntime } = await import("./application.js");
    return new MobileRuntime(vault, release, openOAuthUrl);
  } catch (error) {
    release();
    throw error;
  }
}
