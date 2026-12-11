import type { DatabaseSync } from "node:sqlite";
import type { VoiceConversationMessage } from "@lulu/runtime/telemetry";

const MAX_PERSISTED_MESSAGES = 80;

/**
 * Durable voice transcript keyed by the logical conversation id. The live
 * session still keeps its full in-memory window; this table only restores the
 * last visible turns after a process restart or conversation reconnect.
 */
export class VoiceConversationStore {
  constructor(private readonly database: DatabaseSync) {
    database.exec(`
      CREATE TABLE IF NOT EXISTS voice_conversation_messages (
        conversation_id TEXT NOT NULL,
        position INTEGER NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (conversation_id, position)
      )
    `);
  }

  load(conversationId: string): VoiceConversationMessage[] {
    return this.database
      .prepare(
        `SELECT role, content FROM voice_conversation_messages
         WHERE conversation_id = ? ORDER BY position ASC LIMIT ?`,
      )
      .all(conversationId, MAX_PERSISTED_MESSAGES)
      .map((row) => ({
        role: row.role === "assistant" ? "assistant" as const : "user" as const,
        content: String(row.content),
      }));
  }

  save(conversationId: string, messages: readonly VoiceConversationMessage[]): void {
    const retained = messages.slice(-MAX_PERSISTED_MESSAGES);
    const now = new Date().toISOString();
    this.database.exec("BEGIN");
    try {
      this.database
        .prepare("DELETE FROM voice_conversation_messages WHERE conversation_id = ?")
        .run(conversationId);
      const insert = this.database.prepare(
        `INSERT INTO voice_conversation_messages
           (conversation_id, position, role, content, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      );
      retained.forEach((message, position) => {
        insert.run(conversationId, position, message.role, message.content, now);
      });
      this.database.exec("COMMIT");
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  clear(conversationId: string): void {
    this.database
      .prepare("DELETE FROM voice_conversation_messages WHERE conversation_id = ?")
      .run(conversationId);
  }

  /** Explicit rotation keeps one logical voice conversation and drops stale rows. */
  retainOnly(conversationId: string): void {
    this.database
      .prepare("DELETE FROM voice_conversation_messages WHERE conversation_id <> ?")
      .run(conversationId);
  }
}
