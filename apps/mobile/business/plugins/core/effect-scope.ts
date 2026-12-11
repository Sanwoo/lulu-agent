import type { Dispose, EffectScope } from "./contracts.js";
import { PluginKernelError } from "../../../shared/plugin-failure.js";

let nextScopeSeq = 0;

/**
 * Creates a reversible LIFO EffectScope.
 * Child scopes forked from this scope unwind before own cleanups, in reverse registration order.
 */
export function createEffectScope(label = "root", pluginId?: string, onDetachedFromParent?: () => void): EffectScope {
  const id = `${label}#${++nextScopeSeq}`;
  const cleanups: Dispose[] = [];
  const children: EffectScope[] = [];
  let disposed = false;
  let disposingPromise: Promise<void> | undefined;

  const removeCleanup = (fn: Dispose) => {
    const idx = cleanups.lastIndexOf(fn);
    if (idx >= 0) cleanups.splice(idx, 1);
  };

  const removeChild = (child: EffectScope) => {
    const idx = children.indexOf(child);
    if (idx >= 0) children.splice(idx, 1);
  };

  const scope: EffectScope = {
    id,
    get active() {
      return !disposed;
    },
    onDispose(cleanup: Dispose): Dispose {
      if (disposed) {
        // Scope 已销毁时仍尽力执行一次回滚，再抛出结构化错误，避免调用方静默泄漏资源。
        try {
          void cleanup();
        } catch {
          // Best-effort immediate rollback before surfacing lifecycle violation.
        }
        throw new PluginKernelError({
          stage: "plugin.scope.register",
          code: "ERR_PLUGIN_SCOPE_DISPOSED",
          pluginId,
          reason: `Cannot register effect on already disposed scope "${id}"`,
        });
      }
      cleanups.push(cleanup);
      let cancelled = false;
      return () => {
        if (cancelled) return;
        cancelled = true;
        removeCleanup(cleanup);
      };
    },
    fork(childLabel = "child"): EffectScope {
      if (disposed) {
        throw new PluginKernelError({
          stage: "plugin.scope.fork",
          code: "ERR_PLUGIN_SCOPE_DISPOSED",
          pluginId,
          reason: `Cannot fork child "${childLabel}" from already disposed scope "${id}"`,
        });
      }
      const child = createEffectScope(`${label}/${childLabel}`, pluginId, () => removeChild(child));
      children.push(child);
      return child;
    },
    dispose(): Promise<void> {
      // 幂等：并发或重复关闭共用同一个 Promise；disposed 先置位，阻止清理期间再注册 effect。
      if (disposingPromise) return disposingPromise;
      disposed = true;
      onDetachedFromParent?.();

      disposingPromise = (async () => {
        const errors: unknown[] = [];

        // 1. Unwind active child scopes in LIFO order.
        // 先释放子 scope，确保依赖父 scope 的效果不会在父资源消失后继续运行。
        const snapshotChildren = [...children].reverse();
        children.length = 0;
        for (const child of snapshotChildren) {
          try {
            await child.dispose();
          } catch (error) {
            errors.push(error);
          }
        }

        // 2. Unwind own registered effects in LIFO order.
        // 再按注册逆序释放自身效果；快照后可安全清空，清理过程中新增项会因 disposed 被拒绝。
        const snapshotCleanups = [...cleanups].reverse();
        cleanups.length = 0;
        for (const fn of snapshotCleanups) {
          try {
            await fn();
          } catch (error) {
            errors.push(error);
          }
        }

        if (errors.length === 1) {
          const single = errors[0];
          if (single instanceof PluginKernelError) throw single;
          throw new PluginKernelError({
            stage: "plugin.scope.dispose",
            code: "ERR_PLUGIN_SCOPE_TEARDOWN_FAILED",
            pluginId,
            reason: single instanceof Error ? single.message : String(single),
            cause: single,
          });
        }
        if (errors.length > 1) {
          // 不因单个 teardown 失败跳过其余清理；多个错误聚合为一个结构化失败上报。
          throw new PluginKernelError({
            stage: "plugin.scope.dispose",
            code: "ERR_PLUGIN_SCOPE_TEARDOWN_FAILED",
            pluginId,
            reason: `${errors.length} teardown errors in scope "${id}": ${errors.map((e) => (e instanceof Error ? e.message : String(e))).join("; ")}`,
            cause: new AggregateError(errors, `Multiple teardown errors in scope "${id}"`),
          });
        }
      })();

      return disposingPromise;
    },
  };

  return scope;
}
