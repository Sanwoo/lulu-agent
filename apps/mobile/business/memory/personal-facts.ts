import type { DatabaseSync } from "node:sqlite";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { obj, str } from "@earendil-works/pi-schema";

export interface PersonalFact {
  key: string;
  value: string;
  source: string;
  createdAt: string;
  updatedAt: string;
}

const MAX_KEY_LENGTH = 80;
const MAX_VALUE_LENGTH = 2000;
const DEFAULT_CONTEXT_LIMIT = 12;

/**
 * Personal facts live in the same SQLite database as tasks and schedules.
 * Retrieval is a small keyword match with recency fill, not a vector index:
 * the table is expected to hold dozens of entries, not a document corpus.
 */
export class PersonalFacts {
  constructor(private readonly database: DatabaseSync) {
    database.exec(`
      CREATE TABLE IF NOT EXISTS personal_facts (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        source TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `);
  }

  remember(key: string, value: string, source = "user"): PersonalFact {
    const cleanKey = normalizeKey(key);
    const cleanValue = normalizeValue(value);
    const now = new Date().toISOString();
    const existing = this.database
      .prepare("SELECT created_at FROM personal_facts WHERE key = ?")
      .get(cleanKey);
    this.database
      .prepare(
        `INSERT INTO personal_facts (key, value, source, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value,
           source = excluded.source, updated_at = excluded.updated_at`,
      )
      .run(cleanKey, cleanValue, source, existing ? String(existing.created_at) : now, now);
    return {
      key: cleanKey,
      value: cleanValue,
      source,
      createdAt: existing ? String(existing.created_at) : now,
      updatedAt: now,
    };
  }

  forget(key: string): boolean {
    const result = this.database
      .prepare("DELETE FROM personal_facts WHERE key = ?")
      .run(normalizeKey(key));
    return Number(result.changes ?? 0) > 0;
  }

  get(key: string): PersonalFact | undefined {
    const row = this.database
      .prepare("SELECT * FROM personal_facts WHERE key = ?")
      .get(normalizeKey(key));
    return row ? decode(row) : undefined;
  }

  list(limit = 50): PersonalFact[] {
    return this.database
      .prepare(
        "SELECT * FROM personal_facts ORDER BY updated_at DESC, key ASC LIMIT ?",
      )
      .all(Math.max(1, Math.min(200, limit)))
      .map(decode);
  }

  search(query: string, limit = DEFAULT_CONTEXT_LIMIT): PersonalFact[] {
    const tokens = searchTokens(query);
    if (!tokens.length) return this.list(limit);
    const conditions = tokens
      .map(() => "(key LIKE ? ESCAPE '\\' OR value LIKE ? ESCAPE '\\')")
      .join(" OR ");
    const args = tokens.flatMap((token) => {
      const pattern = `%${escapeLike(token)}%`;
      return [pattern, pattern];
    });
    const matches = this.database
      .prepare(
        `SELECT * FROM personal_facts WHERE ${conditions}
         ORDER BY updated_at DESC, key ASC LIMIT ?`,
      )
      .all(...args, limit)
      .map(decode);
    if (matches.length >= limit) return matches;
    // 不足上限时用最近事实补齐，避免同一句提问只能看到一两条相关记忆。
    const seen = new Set(matches.map((fact) => fact.key));
    for (const fact of this.list(Math.max(limit * 2, limit))) {
      if (seen.has(fact.key)) continue;
      matches.push(fact);
      if (matches.length >= limit) break;
    }
    return matches;
  }

  context(query: string, limit = DEFAULT_CONTEXT_LIMIT): string {
    const facts = this.search(query, limit);
    if (!facts.length) return "";
    return [
      "已记住的个人事实（仅在相关时使用，不要逐条复述）：",
      ...facts.map((fact) => `- ${oneLine(fact.key)}: ${oneLine(fact.value)}`),
    ].join("\n");
  }
}

export function createPersonalFactTools(facts: PersonalFacts): AgentTool<any>[] {
  const result = (value: unknown) => ({
    content: [{ type: "text" as const, text: JSON.stringify(value) }],
    details: { value },
  });
  return [
    {
      name: "remember_fact",
      label: "记住个人事实",
      description:
        "Store one durable personal fact the user explicitly asks to remember, such as a preference, name, or recurring setting. Use a short stable key like coffee_order. If the key already exists, this replaces the previous value; use correct_fact when the user is correcting an existing fact.",
      parameters: obj({ key: str(), value: str() }),
      execute: async (_callId, args: { key: string; value: string }) =>
        result({ ok: true, fact: facts.remember(args.key, args.value) }),
    },
    {
      name: "correct_fact",
      label: "纠正个人事实",
      description:
        "Replace one existing personal fact after the user corrects it. Requires the exact key shown in the remembered facts section. Do not guess a key; if it is missing, use remember_fact instead.",
      parameters: obj({ key: str(), value: str() }),
      execute: async (_callId, args: { key: string; value: string }) => {
        if (!facts.get(args.key)) {
          throw Object.assign(new Error(`fact_not_found: ${args.key}`), {
            code: "fact_not_found",
          });
        }
        return result({ ok: true, fact: facts.remember(args.key, args.value) });
      },
    },
    {
      name: "forget_fact",
      label: "忘记个人事实",
      description:
        "Delete one personal fact when the user asks to forget it. Requires the exact key shown in the remembered facts section.",
      parameters: obj({ key: str() }),
      execute: async (_callId, args: { key: string }) => {
        if (!facts.forget(args.key)) {
          throw Object.assign(new Error(`fact_not_found: ${args.key}`), {
            code: "fact_not_found",
          });
        }
        return result({ ok: true, key: args.key });
      },
    },
  ];
}

function decode(row: Record<string, unknown>): PersonalFact {
  return {
    key: String(row.key),
    value: String(row.value),
    source: String(row.source),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function normalizeKey(key: string): string {
  const clean = key.trim().toLowerCase();
  if (!clean) throw new Error("fact_key_required");
  if (clean.length > MAX_KEY_LENGTH) throw new Error("fact_key_too_long");
  return clean;
}

function normalizeValue(value: string): string {
  const clean = value.trim();
  if (!clean) throw new Error("fact_value_required");
  if (clean.length > MAX_VALUE_LENGTH) throw new Error("fact_value_too_long");
  return clean;
}

/** Context is a one-line-per-fact block; stored newlines must not create new entries. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function escapeLike(token: string): string {
  return token.replace(/[\\%_]/g, (character) => `\\${character}`);
}

/** ASCII words plus CJK bigrams; enough for the small facts table without a tokenizer dependency. */
function searchTokens(query: string): string[] {
  const tokens = new Set<string>();
  for (const match of query.toLowerCase().matchAll(/[a-z0-9_]+/g)) {
    if (match[0].length >= 2) tokens.add(match[0]);
  }
  const cjk = query.match(/[\u3400-\u9fff]+/g) ?? [];
  for (const run of cjk) {
    for (let index = 0; index < run.length - 1; index++) {
      tokens.add(run.slice(index, index + 2));
    }
    if (run.length === 1) tokens.add(run);
  }
  return [...tokens].slice(0, 8);
}
