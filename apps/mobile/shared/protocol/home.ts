import type { AppLocale } from "../i18n/messages";
import type { ActionReceipt, HomeControlCommand, JsonObject, UserActionRef } from "@lulu/contracts";
import type { MiotRegion } from "@lulu/home-assistant";
import type {
  HomeDashboardModel,
  HomeLayoutPreferences,
  HomeSourceId,
  TileSpan,
} from "@lulu/home-devices";
import type { RuntimeFailure } from "./failures";

export const HOME_MODES = ["disabled", "simulation", "external_ha", "direct_miot"] as const;
export type HomeMode = (typeof HOME_MODES)[number];

export interface HomeSettings {
  mode: HomeMode;
  haUrl?: string;
  haToken?: string;
  region?: MiotRegion;
  enabledSources?: Partial<Record<HomeSourceId, boolean>>;
}

export interface HomeSourceStatus {
  enabled: boolean;
  configured: boolean;
  healthy: boolean;
  entityCount: number;
  error: string | null;
  diagnostics?: JsonObject;
}

export interface HomeConfiguration {
  mode: HomeMode;
  haUrl: string;
  region: MiotRegion;
  hasToken: boolean;
  hasMiotAccount: boolean;
  enabledSources?: Record<HomeSourceId, boolean>;
  layout?: HomeLayoutPreferences;
}

export interface HomeConnection {
  mode: HomeMode;
  simulation: boolean;
  configured: boolean;
  healthy: boolean;
  connectionId: string | null;
  lastVerifiedAt: string | null;
  error: string | null;
  diagnostics?: JsonObject;
  entityCount: number;
  sources?: Record<HomeSourceId, HomeSourceStatus>;
}

export interface XiaomiVideoLoginState {
  step: "credentials" | "captcha" | "two_factor" | "continuing";
  attempt: number;
  account: string;
  region: string;
  error: string | null;
  busy: boolean;
  canResume: boolean;
  captchaImage: string;
  destination: string;
  smsCountdown: number;
}

export interface XiaomiVideoAuthState {
  authorized: boolean;
  account: string;
  cameraCount: number;
}

export type CameraPtzDirection = "left" | "right" | "up" | "down";

export interface HomeView {
  configuration: HomeConfiguration;
  connection: HomeConnection;
  dashboard: HomeDashboardModel | null;
  loading: boolean;
  signingIn: boolean;
  video: { auth: XiaomiVideoAuthState; login: XiaomiVideoLoginState; signingIn: boolean };
  failure?: RuntimeFailure;
}

export interface HomeControlResult {
  receipt: ActionReceipt;
  simulation: boolean;
  connectionId: string;
  instruction: string;
}

export interface HomeRoomControlResult {
  results: Array<{ entity_id: string } & ({ receipt: ActionReceipt } | { failure: RuntimeFailure })>;
}

export type HomeControl =
  | { type: "configure"; settings: HomeSettings }
  | { type: "source"; source: HomeSourceId; enabled: boolean }
  | { type: "miot.start"; region: NonNullable<HomeSettings["region"]> }
  | { type: "device"; command: HomeControlCommand }
  | { type: "layout"; id: string; patch: { span?: TileSpan; order?: number } }
  | { type: "layout.move"; id: string; offset: number }
  | { type: "layout.swap"; roomId: string; sourceId: string; targetId: string }
  | { type: "room.power"; roomId: string; on: boolean }
  | { type: "video.start"; region: string }
  | { type: "video.credentials"; account: string; password: string; region: string; attempt: number }
  | { type: "video.answer"; answer: string; attempt: number }
  | { type: "video.cancel" | "video.refreshCaptcha" | "video.resend" | "video.resume"; attempt: number }
  | { type: "video.logout" }
  | { type: "camera.open"; did: string; sequence: number }
  | { type: "camera.ptz"; did: string; sessionId: string; direction: CameraPtzDirection }
  | { type: "camera.close"; sequence: number }
  | { type: "connect" | "miot.cancel" | "miot.logout" };

export type HomeCommand =
  | { type: "home.presence"; visible: boolean; language: AppLocale }
  | { type: "home.control"; input: HomeControl; action: UserActionRef }
  | { type: "home.refresh" };

export type HomeEvent = { type: "home.state"; view: HomeView };
