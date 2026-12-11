import { ignoreNativeCleanup } from "./best-effort.js";

/**
 * 三个原生 broker 的端口生命周期矩阵（characterization: native-broker-lifecycle.test.ts）：
 *
 * | 操作           | device-camera                                      | device-motion                                      | lan-room                                      |
 * | -------------- | -------------------------------------------------- | -------------------------------------------------- | --------------------------------------------- |
 * | 同一 port 重复 | setForeground + 恢复订阅槽                         | 仅 setForeground                                   | 仅 setForeground                              |
 * | attach 新 port | teardown 会话 -> old.stopAll -> 赋值 -> 前台+恢复  | teardown 会话 -> old.stopAll/dispose -> 赋值+恢复  | teardown 房间 -> old.stopAll/dispose -> 赋值  |
 * | attach null    | 同新 port，不再设置前台                            | 同新 port，不再设置前台                            | 同新 port，不再设置前台                       |
 * | 切后台         | teardown -> setForeground(false)+stopAll（同一 try） | setForeground(false) -> teardown                   | 关房间 -> setForeground(false)+stopAll（同一 try） |
 * | 回前台         | setForeground(true) -> 恢复订阅槽                  | setForeground(true) -> 恢复会话                    | setForeground(true) -> 重新绑定房间           |
 * | close          | teardown(清订阅) -> stopAll+dispose（同一 try）     | teardown(清订阅) -> stopAll+dispose（同一 try）     | teardown 房间 -> stopAll+dispose（同一 try）   |
 *
 * 共同顺序：先 teardown 再停止旧 port；stopAll 与 dispose 共用一个 try（stopAll 抛错时
 * dispose 不执行）；新 port 赋值后才设置前台。各 broker 的后台顺序、恢复策略和
 * stopAll 是否包含 dispose 的差异继续留在各自类里，不合并状态机。
 */
interface NativePortLifecycle {
  setForeground(active: boolean): void;
  stopAll(): void;
  dispose?(): void;
}

interface NativePortCleanupOptions {
  readonly dispose: boolean;
}

export function stopNativePort(
  stage: string,
  port: Pick<NativePortLifecycle, "stopAll" | "dispose"> | null | undefined,
  options: NativePortCleanupOptions,
): void {
  if (!port) return;
  try {
    port.stopAll();
    if (options.dispose) port.dispose?.();
  } catch (error) {
    ignoreNativeCleanup(stage, error);
  }
}

export function setNativePortForeground(
  stage: string,
  port: Pick<NativePortLifecycle, "setForeground"> | null | undefined,
  active: boolean,
): void {
  try {
    port?.setForeground(active);
  } catch (error) {
    ignoreNativeCleanup(stage, error);
  }
}

interface ReplaceNativePortOptions<T extends NativePortLifecycle> {
  readonly stage: string;
  readonly previous: T | null;
  readonly next: T | null;
  /** 替换旧 port 时是否调用 dispose（camera 替换只 stopAll）。 */
  readonly disposePrevious: boolean;
  readonly teardownPrevious?: () => void;
  readonly applyNext: () => void;
  /** 赋值后对新 port 设置的前台状态；省略表示不调用 setForeground。 */
  readonly foreground?: boolean;
  readonly afterAttach?: () => void;
}

export function replaceNativePort<T extends NativePortLifecycle>(
  options: ReplaceNativePortOptions<T>,
): void {
  if (options.previous && options.previous !== options.next) {
    options.teardownPrevious?.();
    stopNativePort(options.stage, options.previous, { dispose: options.disposePrevious });
  }
  options.applyNext();
  if (options.next && options.foreground !== undefined) {
    setNativePortForeground(options.stage, options.next, options.foreground);
  }
  options.afterAttach?.();
}

/**
 * 各 broker 保留自己的错误码列表；这里只统一错误文本的提取方式。
 * - code-and-message：有 code 属性时匹配 `${code} ${String(error)}`（camera / lan-room）
 * - message：只匹配 Error.message（device-motion 的历史行为）
 */
type TerminalPortErrorMode = "code-and-message" | "message";

export function isTerminalPortError(
  error: unknown,
  codes: readonly string[],
  mode: TerminalPortErrorMode = "code-and-message",
): boolean {
  const text =
    mode === "message"
      ? error instanceof Error
        ? error.message
        : String(error)
      : error && typeof error === "object" && "code" in error
        ? `${String((error as { code?: unknown }).code)} ${String(error)}`
        : String(error);
  return codes.some((code) => text.includes(code));
}
