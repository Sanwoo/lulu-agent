import type { CodemodeRemoteMessage } from "@earendil-works/pi-codemode/portable";

export type NoArgs = Record<never, never>;

export interface FsStatsData {
  size: number;
  directory: boolean;
  file: boolean;
  symlink: boolean;
  mtimeMs: number;
}
export interface FsDirEntry {
  name: string;
  directory: boolean;
  file: boolean;
  symlink: boolean;
}
export type FsWatchEvent = { event: string; path: string } | { error: string };

export interface ShellResult {
  status: number;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
  cancelled?: boolean;
}
export type ShellStream = "stdout" | "stderr" | "status";
export interface ShellChunk {
  sequence: number;
  stream: ShellStream;
  text: string;
}
export interface ShellAsyncRequest {
  id: string;
  command: string;
  cwd: string;
  timeout?: number;
  env?: Record<string, string | undefined>;
  builtin: boolean;
}
export interface CodemodeStepRequest {
  id: string;
  action: "start" | "deliver" | "stop";
  [key: string]: unknown;
}
export type SqliteArg = string | number | boolean | null | number[];
export interface SqliteRunResult {
  changes: number;
  lastInsertRowid: number;
}
export interface SegmentBoundary {
  start: number;
  end: number;
  isWordLike?: boolean;
}

export interface CompatOps {
  "fs.read": { args: { path: string; offset?: number; length?: number }; result: number[] };
  "fs.write": { args: { path: string; data: number[]; flush?: boolean }; result: null };
  "fs.append": { args: { path: string; data: number[] }; result: null };
  "fs.mkdir": { args: { path: string; recursive?: boolean }; result: null };
  "fs.stat": { args: { path: string }; result: FsStatsData };
  "fs.lstat": { args: { path: string }; result: FsStatsData };
  "fs.fstat": { args: { fd: number }; result: FsStatsData };
  "fs.utimes": { args: { path: string; atime: number; mtime: number }; result: null };
  "fs.readdir": { args: { path: string }; result: FsDirEntry[] };
  "fs.rm": { args: { path: string; recursive?: boolean; force?: boolean }; result: null };
  "fs.rename": { args: { path: string; dest: string }; result: null };
  "fs.copy": { args: { path: string; dest: string }; result: null };
  "fs.realpath": { args: { path: string }; result: string };
  "fs.open": { args: { path: string; flags: string; nofollow: boolean }; result: number };
  "fs.readfd": { args: { fd: number; offset: number | null; length: number }; result: number[] };
  "fs.writefd": { args: { fd: number; data: number[] }; result: number };
  "fs.close": { args: { fd: number }; result: null };
  "fs.watch": { args: { path: string; recursive?: boolean }; result: number };
  "fs.watch.close": { args: { id: number }; result: null };
  "fs.watch.poll": { args: { id: number }; result: FsWatchEvent[] };

  "sqlite.open": { args: { path: string; timeout?: number }; result: number };
  "sqlite.close": { args: { id: number }; result: null };
  "sqlite.exec": { args: { id: number; sql: string }; result: null };
  "sqlite.run": { args: { id: number; sql: string; args: SqliteArg[] }; result: SqliteRunResult };
  "sqlite.get": { args: { id: number; sql: string; args: SqliteArg[] }; result: Record<string, unknown> | null };
  "sqlite.all": { args: { id: number; sql: string; args: SqliteArg[] }; result: Record<string, unknown>[] };

  segment: { args: { input: string; granularity: "grapheme" | "word" | "sentence" }; result: SegmentBoundary[] };
  uuid: { args: NoArgs; result: string };
  crc32: { args: { data: number[]; seed: number }; result: number };
  shell: {
    args: { command: string; cwd: string; timeout?: number; env?: Record<string, string | undefined> };
    result: ShellResult;
  };
  "shell.create": { args: NoArgs; result: string };
  "shell.drain": { args: { id: string; afterSequence: number }; result: ShellChunk[] };
  "shell.cancel": { args: { id: string }; result: null };
  "codemode.create": { args: NoArgs; result: string };
  "codemode.cancel": { args: { id: string }; result: null };
}

export type CompatOp = keyof CompatOps;
export type CompatArgs<K extends CompatOp> = CompatOps[K]["args"];
export type CompatResult<K extends CompatOp> = CompatOps[K]["result"];

export interface CompatErrorPayload {
  stage: string;
  code: string;
  reason: string;
}
export type CompatEnvelope<T> = { value: T } | { error: CompatErrorPayload };
export type ShellAsyncEnvelope = CompatEnvelope<ShellResult> & { tailChunks?: ShellChunk[] };
export type CodemodeStepResult = CompatEnvelope<CodemodeRemoteMessage[]>;
