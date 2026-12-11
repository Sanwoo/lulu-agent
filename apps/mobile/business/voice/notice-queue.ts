import type { VoiceProactiveNotice } from "./types.js";

type SettleNotice = (notice: VoiceProactiveNotice, reason: string) => void;

/**
 * Bounded proactive-notice queue with optional id deduplication.
 *
 * Ownership stays with the caller: the runtime keeps one persistent queue
 * across sessions, while each live session keeps its own playable queue. The
 * queue only owns admission, ordering, eviction and exactly-once settlement.
 */
export class NoticeQueue {
  private readonly notices: VoiceProactiveNotice[] = [];
  // Set preserves insertion order, so the oldest id is evicted first at capacity.
  private readonly seenIds = new Set<string>();
  private readonly settled = new WeakSet<VoiceProactiveNotice>();

  constructor(
    private readonly cap: number,
    private readonly seenIdsCap: number,
    private readonly settle: SettleNotice,
  ) {}

  get size(): number {
    return this.notices.length;
  }

  /** Lets the caller apply policy between duplicate detection and admission. */
  hasSeen(id: string): boolean {
    return this.seenIdsCap > 0 && this.seenIds.has(id);
  }

  /** Returns false when the id is a duplicate and the notice was rejected. */
  enqueue(notice: VoiceProactiveNotice): boolean {
    if (this.hasSeen(notice.id)) {
      this.settleOnce(notice, "duplicate_notice_id");
      return false;
    }
    this.rememberId(notice.id);
    this.evictOverflow();
    // interrupt 通知放到队首；先打断当前输出，再在空闲时优先派发。
    if (notice.delivery === "interrupt") this.notices.unshift(notice);
    else this.notices.push(notice);
    return true;
  }

  /** Removes one admitted notice for playback without settling it. */
  dequeue(): VoiceProactiveNotice | undefined {
    return this.notices.shift();
  }

  /** Returns an interrupted notice to the front without re-running admission. */
  restore(notice: VoiceProactiveNotice): void {
    this.notices.unshift(notice);
  }

  /** Returns false when the notice is not queued (for example, it is active). */
  cancel(notice: VoiceProactiveNotice): boolean {
    const index = this.notices.indexOf(notice);
    if (index < 0) return false;
    this.notices.splice(index, 1);
    this.settleOnce(notice, "speech_cancelled");
    return true;
  }

  /** Transfers all notices in order; the receiving layer owns their settlement. */
  takeAll(): VoiceProactiveNotice[] {
    return this.notices.splice(0);
  }

  /** Teardown: settles everything still queued and forgets dedupe history. */
  clear(reason: string): void {
    for (const notice of this.notices.splice(0)) {
      this.settleOnce(notice, reason);
    }
    this.seenIds.clear();
  }

  private rememberId(id: string): void {
    if (this.seenIdsCap <= 0) return;
    while (this.seenIds.size >= this.seenIdsCap) {
      const oldest = this.seenIds.values().next().value;
      if (oldest === undefined) break;
      this.seenIds.delete(oldest);
    }
    this.seenIds.add(id);
  }

  private evictOverflow(): void {
    while (this.notices.length >= this.cap) {
      const evicted = this.notices.shift();
      if (!evicted) return;
      this.settleOnce(evicted, "queue_overflow");
    }
  }

  private settleOnce(notice: VoiceProactiveNotice, reason: string): void {
    if (this.settled.has(notice)) return;
    this.settled.add(notice);
    try {
      this.settle(notice, reason);
    } catch {
      // Isolate plugin callback exceptions from queue and session teardown.
    }
  }
}
