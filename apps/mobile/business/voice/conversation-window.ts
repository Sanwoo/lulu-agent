import { randomUUID } from "node:crypto";

/** Logical backend context; independent of voice connections and model transport. */
export class VoiceConversationWindow {
  private context?: { id: string; lastActivityAt: number };
  private running = false;

  constructor(
    private readonly idleMs = 15 * 60_000,
    private readonly now: () => number = Date.now,
    private readonly onIdChange?: (id: string) => void,
  ) {}

  /** Restores the persisted logical id instead of generating a new one at startup. */
  restore(id: string): void {
    this.context = { id, lastActivityAt: this.now() };
  }

  current(): string {
    this.touch();
    if (!this.context) {
      this.context = { id: `voice_${randomUUID()}`, lastActivityAt: this.now() };
      this.onIdChange?.(this.context.id);
    }
    return this.context.id;
  }

  begin(): string {
    const id = this.current();
    this.running = true;
    return id;
  }

  touch(): void {
    if (!this.context) return;
    const now = this.now();
    // 只有完全空闲的会话才因超时换新；运行中的对话跨暂停仍保持同一 context。
    if (!this.running && now - this.context.lastActivityAt >= this.idleMs) {
      this.context = undefined;
    } else {
      this.context.lastActivityAt = now;
    }
  }

  finish(): void {
    this.touch();
    this.running = false;
  }
}
