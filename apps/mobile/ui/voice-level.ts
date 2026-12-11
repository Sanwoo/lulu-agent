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

function getSnapshot(): number {
  return level;
}

export function publishVoiceLevel(value: number): void {
  const next = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
  if (next === level) return;
  level = next;
  for (const listener of [...listeners]) listener();
}

export function useVoiceLevel(): number {
  return useSyncExternalStore(subscribe, getSnapshot, () => 0);
}
