import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import type { NativeScheduleHost } from "../../business/schedule/native-adapter.js";
import { runtimeBundleSettings } from "../../scripts/bundle-runtime.mjs";
import { waitFor } from "./async.js";

export function waitForCondition(check: () => boolean, timeoutMs = 4_000): Promise<void> {
  return waitFor(check, timeoutMs, { intervalMs: 15 });
}

export async function loadBundledOpenRuntime(tempRoot: string) {
  const outfile = path.join(tempRoot, `lulu-test-runtime-${randomUUID()}.mjs`);
  await build(
    runtimeBundleSettings(
      { path: path.resolve(import.meta.dirname, "../../business/bootstrap.ts") },
      outfile,
      { release: true, values: { VOICE_PROVIDER: "doubao" } },
    ),
  );
  const module = await import(`${pathToFileURL(outfile).href}?v=${randomUUID()}`) as {
    openRuntime: typeof import("../../business/bootstrap.js").openRuntime;
  };
  return module.openRuntime;
}

export function createNodeCompatHost(tempRoot: string) {
  const databases = new Map<number, DatabaseSync>();
  let nextDbId = 1;
  let nextWatchId = 1;

  const resolveVirtualPath = (rawPath: string): string => {
    const cleaned = rawPath.replace(/^~(?=\/|$)/, "/home");
    const rel = cleaned.replace(/^\/+/, "");
    const resolved = path.resolve(tempRoot, rel);
    const rootResolved = path.resolve(tempRoot);
    if (resolved !== rootResolved && !resolved.startsWith(rootResolved + path.sep)) {
      throw new Error(`Path escapes test sandbox: ${rawPath}`);
    }
    return resolved;
  };

  const toStatJson = (stats: fs.Stats) => ({
    size: stats.size,
    mtimeMs: stats.mtimeMs,
    directory: stats.isDirectory(),
    file: stats.isFile(),
    symlink: stats.isSymbolicLink(),
  });

  const handleOp = (payload: Record<string, unknown>): unknown => {
    const op = String(payload.op ?? "");
    switch (op) {
      case "uuid":
        return randomUUID();
      case "sqlite.open": {
        const raw = String(payload.path ?? "");
        const dbPath =
          raw === ":memory:"
            ? ":memory:"
            : (() => {
                const resolved = resolveVirtualPath(raw);
                fs.mkdirSync(path.dirname(resolved), { recursive: true });
                return resolved;
              })();
        const id = nextDbId++;
        databases.set(
          id,
          new DatabaseSync(dbPath, {
            timeout: typeof payload.timeout === "number" ? payload.timeout : undefined,
          }),
        );
        return id;
      }
      case "sqlite.exec": {
        const db = databases.get(Number(payload.id));
        if (!db) throw new Error("SQLite database not open");
        db.exec(String(payload.sql ?? ""));
        return null;
      }
      case "sqlite.run": {
        const db = databases.get(Number(payload.id));
        if (!db) throw new Error("SQLite database not open");
        const args = (Array.isArray(payload.args) ? payload.args : []) as any[];
        const res = db.prepare(String(payload.sql ?? "")).run(...args);
        return { changes: Number(res.changes), lastInsertRowid: Number(res.lastInsertRowid) };
      }
      case "sqlite.get": {
        const db = databases.get(Number(payload.id));
        if (!db) throw new Error("SQLite database not open");
        const args = (Array.isArray(payload.args) ? payload.args : []) as any[];
        return db.prepare(String(payload.sql ?? "")).get(...args) ?? null;
      }
      case "sqlite.all": {
        const db = databases.get(Number(payload.id));
        if (!db) throw new Error("SQLite database not open");
        const args = (Array.isArray(payload.args) ? payload.args : []) as any[];
        return db.prepare(String(payload.sql ?? "")).all(...args);
      }
      case "sqlite.close": {
        const id = Number(payload.id);
        const db = databases.get(id);
        if (db) {
          db.close();
          databases.delete(id);
        }
        return null;
      }
      case "fs.read": {
        const target = resolveVirtualPath(String(payload.path ?? ""));
        return Array.from(fs.readFileSync(target));
      }
      case "fs.write": {
        const target = resolveVirtualPath(String(payload.path ?? ""));
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, Uint8Array.from((payload.data as number[]) ?? []));
        return null;
      }
      case "fs.append": {
        const target = resolveVirtualPath(String(payload.path ?? ""));
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.appendFileSync(target, Uint8Array.from((payload.data as number[]) ?? []));
        return null;
      }
      case "fs.stat":
        return toStatJson(fs.statSync(resolveVirtualPath(String(payload.path ?? ""))));
      case "fs.lstat":
        return toStatJson(fs.lstatSync(resolveVirtualPath(String(payload.path ?? ""))));
      case "fs.utimes":
        fs.utimesSync(
          resolveVirtualPath(String(payload.path ?? "")),
          Number(payload.atime ?? 0),
          Number(payload.mtime ?? 0),
        );
        return null;
      case "fs.mkdir":
        fs.mkdirSync(resolveVirtualPath(String(payload.path ?? "")), {
          recursive: Boolean(payload.recursive),
        });
        return null;
      case "fs.readdir":
        return fs
          .readdirSync(resolveVirtualPath(String(payload.path ?? "")), { withFileTypes: true })
          .map((entry) => ({
            name: entry.name,
            directory: entry.isDirectory(),
            file: entry.isFile(),
            symlink: entry.isSymbolicLink(),
          }));
      case "fs.rm":
        fs.rmSync(resolveVirtualPath(String(payload.path ?? "")), {
          recursive: Boolean(payload.recursive),
          force: Boolean(payload.force),
        });
        return null;
      case "fs.rename":
        fs.renameSync(
          resolveVirtualPath(String(payload.path ?? "")),
          resolveVirtualPath(String(payload.dest ?? "")),
        );
        return null;
      case "fs.copy":
        fs.copyFileSync(
          resolveVirtualPath(String(payload.path ?? "")),
          resolveVirtualPath(String(payload.dest ?? "")),
        );
        return null;
      case "fs.realpath":
        return fs.realpathSync(resolveVirtualPath(String(payload.path ?? "")));
      case "fs.open": {
        const target = resolveVirtualPath(String(payload.path ?? ""));
        return fs.openSync(target, String(payload.flags ?? "r") as fs.OpenMode);
      }
      case "fs.readfd": {
        const length = Number(payload.length ?? 0);
        const buf = Buffer.alloc(Math.max(0, length));
        const read = fs.readSync(
          Number(payload.fd),
          buf,
          0,
          buf.length,
          typeof payload.offset === "number" ? payload.offset : null,
        );
        return Array.from(buf.subarray(0, read));
      }
      case "fs.writefd":
        fs.writeSync(Number(payload.fd), Uint8Array.from((payload.data as number[]) ?? []));
        return null;
      case "fs.fstat":
        return toStatJson(fs.fstatSync(Number(payload.fd)));
      case "fs.close":
        fs.closeSync(Number(payload.fd));
        return null;
      case "fs.watch":
        return nextWatchId++;
      case "fs.watch.close":
      case "fs.watch.drain":
        return [];
      case "shell.create":
        return `shell_${randomUUID()}`;
      case "shell.drain":
      case "shell.cancel":
        return [];
      default:
        throw new Error(`Unsupported test compat op: ${op}`);
    }
  };

  return {
    request(raw: string): string {
      let payload: Record<string, unknown> = {};
      try {
        payload = JSON.parse(raw) as Record<string, unknown>;
        return JSON.stringify({ value: handleOp(payload) });
      } catch (error) {
        const errObj = error as { code?: string; message?: string };
        return JSON.stringify({
          error: {
            stage: `test.compat.${String(payload.op ?? "unknown")}`,
            code: errObj?.code ?? "ERR_TEST",
            reason: errObj?.message ?? String(error),
          },
        });
      }
    },
    begin: (_kind: string, raw: string) => raw,
    wait: async () =>
      JSON.stringify({
        value: {
          status: 0,
          stdout: "https://github.com/acme/app/pull/88\n",
          stderr: "",
        },
      }),
    close: () => {
      for (const db of databases.values()) {
        try {
          db.close();
        } catch {
          // Ignore close cleanup errors
        }
      }
      databases.clear();
    },
  };
}

export function createFakeNativeScheduleHost() {
  const syncedAlarms: Array<Array<{ ruleId: string; title: string; body: string; triggerAtMs: number; silent: boolean }>> = [];
  const cancelledAlarms: string[] = [];
  const quietSnapshots: Array<{ quietHoursEnabled: boolean; windows: Array<Record<string, unknown>> }> = [];
  const postedNotifications: Array<{ id?: string; ruleId?: string; runId?: string; sessionId?: string; title: string; body?: string; silent?: boolean }> = [];
  const keepAliveHistory: Array<{ active: boolean; hasRunningCheck: boolean; nextTriggerAtMs: number | null | undefined }> = [];
  const pendingEvents: Array<{
    kind: string;
    ruleId: string;
    notificationId: string;
    handle: string;
    payloadJson: string;
    occurredAtMs: number;
  }> = [];
  let foreground = true;

  const host: NativeScheduleHost = {
    permissionStatus: () => "granted",
    requestPermission: async () => "granted",
    exactAlarmStatus: () => ({
      mode: "exact",
      degraded: false,
      canOpenSettings: true,
      reason: "EXACT_ALARM_ALLOWED",
    }),
    openExactAlarmSettings: () => true,
    syncUpcomingAlarms: (alarmsJson) => {
      const parsed = JSON.parse(alarmsJson) as typeof syncedAlarms[number];
      syncedAlarms.push(parsed);
      return {
        syncedCount: parsed.length,
        cancelledCount: 0,
        exactAlarmDegraded: false,
        exactAlarmMode: "exact",
      };
    },
    cancelAlarm: (ruleId) => {
      cancelledAlarms.push(ruleId);
      return true;
    },
    syncQuietHours: (quietSnapshotJson) => {
      quietSnapshots.push(JSON.parse(quietSnapshotJson));
    },
    postNotification: (payloadJson) => {
      const payload = JSON.parse(payloadJson) as typeof postedNotifications[number];
      postedNotifications.push(payload);
      return `lulu.sched.post.${payload.id ?? "1"}`;
    },
    setAndroidKeepAlive: (active, hasRunningCheck, nextTriggerAtMs) => {
      keepAliveHistory.push({ active, hasRunningCheck, nextTriggerAtMs });
      return {
        active,
        hasRunningCheck,
        quotaExhausted: false,
        dailyUsedMs: 0,
        dailyCapMs: 18_000_000,
        sessionUsedMs: 0,
        sessionCapMs: 3_600_000,
        reason: "ok",
      };
    },
    beginIosBackgroundGrace: (label) => `ios_grace_${label}`,
    endIosBackgroundGrace: () => {},
    drainEvents: () => pendingEvents.splice(0, pendingEvents.length),
    setForeground: (active) => {
      foreground = active;
    },
  };

  return {
    host,
    syncedAlarms,
    cancelledAlarms,
    quietSnapshots,
    postedNotifications,
    keepAliveHistory,
    pushEvent: (ev: typeof pendingEvents[number]) => pendingEvents.push(ev),
    getForeground: () => foreground,
  };
}

export function buildOpenAiSseResponse(
  turn:
    | { type: "text"; text: string }
    | { type: "tool_calls"; calls: Array<{ id: string; name: string; arguments: string }> },
): Response {
  const chunks: string[] = [];
  const pushChunk = (delta: Record<string, unknown>, finishReason: string | null) => {
    chunks.push(
      `data: ${JSON.stringify({
        id: "chatcmpl_mock",
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model: "mock-gpt",
        choices: [{ index: 0, delta, finish_reason: finishReason }],
        ...(finishReason
          ? {
              usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
            }
          : {}),
      })}\n\n`,
    );
  };

  pushChunk({ role: "assistant" }, null);
  if (turn.type === "tool_calls") {
    for (let i = 0; i < turn.calls.length; i++) {
      const call = turn.calls[i]!;
      pushChunk(
        {
          tool_calls: [
            {
              index: i,
              id: call.id,
              type: "function",
              function: { name: call.name, arguments: call.arguments },
            },
          ],
        },
        null,
      );
    }
    pushChunk({}, "tool_calls");
  } else {
    pushChunk({ content: turn.text }, null);
    pushChunk({}, "stop");
  }
  chunks.push("data: [DONE]\n\n");

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(chunks.join("")));
      controller.close();
    },
  });
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}
