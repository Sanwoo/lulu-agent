import type { UserActionRef } from "@lulu/contracts";
import type {
  PluginFailure,
  PluginStagePresentation,
  PluginStageSlot,
} from "../plugin-api/index";

export type PluginStage = {
  pluginId: string;
  revision: number;
  presentation: PluginStagePresentation;
};

export type StageSlot = PluginStageSlot;

export type PluginOperation =
  | { type: "refresh" | "login" | "logout" | "resumeStage" | "exitStage" }
  | { type: "cancelLogin"; sessionId: string }
  | { type: "enable"; enabled: boolean }
  | { type: "configure"; enabled: boolean; values: Record<string, string> }
  | { type: "command"; command: unknown }
  | { type: "stageCrash"; revision: number; slot: StageSlot; failure: PluginFailure };

export type PluginControl = { id: string } & PluginOperation;

export type PluginCommand =
  | { type: "plugin.control"; input: PluginControl; action: UserActionRef }
  | { type: "plugin.snapshots" }
  | { type: "plugin.calibration"; open: boolean; sequence: number; action: UserActionRef };
