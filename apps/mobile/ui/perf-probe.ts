import { perfMark } from "./client/native-bridge";

type NavigationTarget = { manage: false } | { manage: true; space: string };

interface PendingNavigation {
  seq: number;
  kind: string;
  targetLabel: string;
  startedAt: number;
}

let pending: PendingNavigation | null = null;
let sequence = 0;

function stateLabel(manage: boolean, space = ""): string {
  return manage ? `manage:${space}` : "home";
}

/**
 * 导航提交阶段的测量标记：起点为导航回调进入，终点为 App 根组件提交后的 useLayoutEffect。
 * 只衡量 JS/React 导航提交，不含触摸分发、原生布局绘制与语音连接。
 * 只记录用户触发的导航；自动状态同步不记录。
 * start/end 标记在耗时计算完成后输出，原生日志调用不计入测量区间。
 */
export function markAppReady(): void {
  perfMark("PERF v=2 ready");
}

export function beginNavigation(kind: string, target: NavigationTarget): void {
  if (pending) {
    perfMark(`PERF v=2 drop seq=${pending.seq} kind=${pending.kind} expected=${pending.targetLabel} state=pending reason=overwritten`);
  }
  sequence += 1;
  const label = target.manage ? stateLabel(true, target.space) : stateLabel(false);
  pending = { seq: sequence, kind, targetLabel: label, startedAt: performance.now() };
}

export function finishNavigation(manage: boolean, space: string): void {
  if (!pending) return;
  const endedAt = performance.now();
  const { seq, kind, targetLabel: expected, startedAt } = pending;
  pending = null;
  const state = stateLabel(manage, space);
  if (state !== expected) {
    perfMark(`PERF v=2 drop seq=${seq} kind=${kind} expected=${expected} state=${state} reason=mismatch`);
    return;
  }
  const elapsed = endedAt - startedAt;
  perfMark(`PERF v=2 start seq=${seq} kind=${kind} target=${expected}`);
  perfMark(`PERF v=2 end seq=${seq} kind=${kind} state=${state} ms=${elapsed.toFixed(3)}`);
}
