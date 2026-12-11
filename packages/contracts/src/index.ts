/**
 * @lulu/contracts
 * Shared contract definitions for actions, receipts and the home domain.
 */

/** RFC 3339 formatted ISO string. */
type Timestamp = string;
export type Id = string;
export type JsonValue = null | boolean | number | string | JsonValue[] | JsonObject;
export interface JsonObject { [key: string]: JsonValue }

/* ========================================================================== */
/* 0. Shared vocabulary                                                       */
/* ========================================================================== */

/** MIoT account regions shared by the package, host and UI. */
export const MIOT_REGIONS = ["cn", "de", "i2", "ru", "sg", "us"] as const;
export type MiotRegion = (typeof MIOT_REGIONS)[number];

/* ========================================================================== */
/* 1. User action & action receipt                                            */
/* ========================================================================== */

/** A concrete UI interaction that authorises a high-risk action. */
export interface UserActionRef {
  event_id: Id;
  ui_session_id: Id;
  kind: "tap" | "gesture" | "voice_command";
  captured_at: Timestamp;
  expires_at: Timestamp;
}

export interface ReadbackEvidence {
  kind: "device_state" | "runner_exit" | "artifact_probe" | "stable_frame";
  evidence_ids: Id[];
  observed_at: Timestamp;
  received_at: Timestamp;
  state_version: string | null;
  value: JsonObject;
}

export type ActionReceiptStatus =
  | "accepted"
  | "sent"
  | "observed"
  | "verified"
  | "rejected"
  | "failed"
  | "unverified"
  | "unknown";

/** accepted/sent/observed/verified 表示逐级增强的证据强度；只有 verified 才能视为结果已被证实。 */
export interface ActionReceipt {
  schema_version: "0.2";
  receipt_id: Id;
  action_id: Id;
  task_id: Id | null;
  receipt_seq: number;
  executor_id: Id;
  recorded_at: Timestamp;
  status: ActionReceiptStatus;
  outcome?: "applied" | "noop" | "partial";
  reason_code?: string | null;
  /** Executor diagnostics, including the failure stage and upstream error details. */
  diagnostics?: JsonObject;
  readbacks: ReadbackEvidence[];
}

/* ========================================================================== */
/* 2. Home domain                                                             */
/* ========================================================================== */

export interface HomeStateSnapshot {
  entity_id: string;
  state: string;
  attributes: JsonObject;
  // last_changed 表示状态值变化，last_updated 可能只更新属性；判断陈旧度应使用 last_updated。
  last_changed: Timestamp;
  last_updated: Timestamp;
}

export interface HomeControlCommand {
  entity_id: string;
  domain: string;
  service: string;
  service_data?: JsonObject;
  timeout_ms?: number;
}

export interface HomeEntityDefinition {
  entity_id: string; // e.g., "light.study_ceiling"
  friendly_name: string;
  domain: string; // HA can import any device domain; supported_features controls permitted actions.
  supported_features: string[];
  is_whitelisted: boolean;
  device_id?: string;
  device_name?: string;
  device_model?: string;
  original_name?: string;
  online?: boolean;
  entity_category?: string;
  room?: string;
  allowed_range?: Record<string, [number, number]>;
  max_state_age_ms?: number;
}
