import { installNativeOAuthCallbackAdapter } from "../../../../packages/node-compat/src/vendor/mobile-oauth.js";

/** App 注册的 deep link（深层链接）回调地址；OAuth 授权完成后浏览器跳回这里。 */
export const OAUTH_REDIRECT_URL = "lulu://oauth/callback";

/**
 * 把系统 deep link 转成 pi 的 OAuth 回调。
 * 原生端口没有本地 TCP 服务，pi-mcp 的 callback shim 用这里的 adapter 接收授权结果。
 */
export function installOAuthCallbackBridge() {
  const listeners = new Set<(url: string) => void>();
  const release = installNativeOAuthCallbackAdapter({
    redirectUrl: OAUTH_REDIRECT_URL,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  });
  return {
    deliver(url: string) {
      for (const listener of [...listeners]) listener(url);
    },
    close() {
      release();
      listeners.clear();
    },
  };
}
