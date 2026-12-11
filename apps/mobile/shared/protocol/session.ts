export type ClientSessionCommand =
  // attach 不带 generation；attach 成功后所有后续命令都必须携带返回的 generation。
  | { type: "attach" }
  | { type: "detach" | "events" | "snapshot"; generation: string };
