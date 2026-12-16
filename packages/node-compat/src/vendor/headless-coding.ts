import { unsupported } from "../host/client.js";
export const readRenderers = {},
  writeRenderers = {},
  editRenderers = {},
  lsRenderers = {},
  findRenderers = {},
  grepRenderers = {};
export const BASH_UPDATE_THROTTLE_MS = 100;
export function createShellRenderers() {
  return {};
}
/** 上游 `processImage` 的契约是「失败返回 `{ok:false, message}`」，三个调用点都按返回值
 *  分支（`read.js` 转成一行文字说明、`agent-session.js` 收进 hints、
 *  `tool-result-images.js` 原样保留图像块），没有一个依赖抛错。这里如实履行同一个契约：
 *  抛错会让 `afterToolCall` 整个炸掉，而 App 目前没有图片后端，返回不可用结果才是真实语义。 */
export async function processImage() {
  return {
    ok: false as const,
    message:
      "[Image omitted: mobile sandbox has no image processing backend.]",
  };
}
export async function ensureTool(name: string) {
  if (name === "rg" || name === "fd") return name;
  return unsupported(`desktop tool ${name}; inject sandbox operations`);
}

export function createAllToolRenderers() {
  return Object.fromEntries(
    ["read", "write", "edit", "ls", "find", "grep", "bash", "powershell"].map(
      (name) => [name, {}],
    ),
  );
}
export function withBuiltInRenderers(_name: string, definition?: unknown) {
  return definition ?? {};
}
