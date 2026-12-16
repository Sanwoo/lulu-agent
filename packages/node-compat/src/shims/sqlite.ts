import process from "./process.js";
import { call, unsupported } from "../host/client.js";
import type { SqliteArg } from "../host/contract.js";
export type SQLInputValue = string | number | bigint | null | Uint8Array;
function encodeArg(value: unknown): SqliteArg {
  if (value instanceof Uint8Array) return Array.from(value);
  if (typeof value === "bigint") {
    if (
      value > BigInt(Number.MAX_SAFE_INTEGER) ||
      value < BigInt(Number.MIN_SAFE_INTEGER)
    )
      unsupported("unsafe SQLite integer");
    return Number(value);
  }
  return value as SqliteArg;
}
export class DatabaseSync {
  private id: number;
  private closed = false;
  constructor(
    path: string,
    options: { timeout?: number; readOnly?: boolean } = {},
  ) {
    if (options.readOnly) unsupported("read-only SQLite connections");
    path =
      path === ":memory:" || path.startsWith("/")
        ? path
        : `${process.cwd()}/${path}`;
    this.id = call("sqlite.open", { path, timeout: options.timeout });
  }
  private assertOpen() {
    if (this.closed) throw new Error("ERR_INVALID_STATE: database is closed");
  }
  exec(sql: string) {
    this.assertOpen();
    call("sqlite.exec", { id: this.id, sql });
  }
  prepare(sql: string) {
    return new StatementSync(this, sql);
  }
  run(sql: string, args: unknown[]) {
    this.assertOpen();
    return call("sqlite.run", {
      id: this.id,
      sql,
      args: args.map(encodeArg),
    });
  }
  get(sql: string, args: unknown[]) {
    this.assertOpen();
    return (
      call("sqlite.get", {
        id: this.id,
        sql,
        args: args.map(encodeArg),
      }) ?? undefined
    );
  }
  all(sql: string, args: unknown[]) {
    this.assertOpen();
    return call("sqlite.all", {
      id: this.id,
      sql,
      args: args.map(encodeArg),
    });
  }
  close() {
    if (!this.closed) call("sqlite.close", { id: this.id });
    this.closed = true;
  }
}
export class StatementSync {
  constructor(
    private database: DatabaseSync,
    private sql: string,
  ) {}
  run(...args: SQLInputValue[]) {
    return this.database.run(this.sql, args);
  }
  get(...args: SQLInputValue[]) {
    return this.database.get(this.sql, args);
  }
  all(...args: SQLInputValue[]) {
    return this.database.all(this.sql, args);
  }
  *iterate(...args: SQLInputValue[]) {
    yield* this.all(...args);
  }
  setAllowBareNamedParameters(_value: boolean) {
    return this;
  }
  setReadBigInts(value: boolean) {
    if (value) unsupported("SQLite BigInt result mode");
    return this;
  }
}
export default { DatabaseSync, StatementSync };
