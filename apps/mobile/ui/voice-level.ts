import { useSyncExternalStore } from "react";

/**
 * High-frequency voice level, intentionally outside the startup snapshot.
 *
 * The level arrives at ~15 Hz. Keeping it in the shared snapshot would make
 * every mounted management page re-render while the user talks, even though
 * only the waveform and the live-voice button consume it.
 */
let level = 0;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function noopSubscribe() {
  return () => {};
}

function getSnapshot(): number {
  return level;
}

function getInactiveSnapshot(): number {
  return 0;
}

export function publishVoiceLevel(value: number): void {
  const next = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
  if (next === level) return;
  level = next;
  for (const listener of [...listeners]) listener();
}

/** 不可见空间不订阅高频电平，避免 ~15Hz 声音事件驱动隐藏管理页面重渲染。 */
export function useVoiceLevel(active = true): number {
  return useSyncExternalStore(active ? subscribe : noopSubscribe, active ? getSnapshot : getInactiveSnapshot, getInactiveSnapshot);
}
