import type { AppLocale } from "../../shared/i18n/messages";
import type { ReactNode } from "react";
import type {
  PluginSnapshot,
  PluginStageSurfaces,
  StageDrawerDetent,
  PluginStageSlot,
} from "../../shared/plugin-api";
import type { PluginStage } from "../../shared/protocol";
import type { BusinessClient } from "../client/contracts";
import type { TokenResolver } from "../face/face-drawing";

export interface PluginStageAdapterContext {
  readonly plugin: PluginSnapshot;
  readonly stage: PluginStage;
  readonly detent: StageDrawerDetent;
  readonly setDetent: (detent: StageDrawerDetent) => void;
  readonly token: TokenResolver;
  readonly language: AppLocale;
  readonly client: BusinessClient;
  readonly onSettings: () => void;
}

export interface PluginStageSlots {
  readonly capsule: ReactNode;
  readonly companion: ReactNode;
  readonly canvas: ReactNode;
  readonly drawer: ReactNode;
}

export interface PluginStageAdapter {
  readonly pluginId: string;
  readonly rootTestID: string;
  useSlots(context: PluginStageAdapterContext): PluginStageSlots;
}

function hasNode(node: ReactNode): boolean {
  return node !== null && node !== undefined && node !== false;
}

export function missingDeclaredStageSlots(
  surfaces: PluginStageSurfaces,
  slots: PluginStageSlots,
): PluginStageSlot[] {
  const missing: PluginStageSlot[] = [];
  if (surfaces.capsule !== null && !hasNode(slots.capsule)) missing.push("StageCapsule");
  if (surfaces.companion && !hasNode(slots.companion)) missing.push("StageCompanion");
  if (surfaces.canvas && !hasNode(slots.canvas)) missing.push("StageCanvas");
  if (surfaces.drawer !== null && !hasNode(slots.drawer)) missing.push("StageDrawer");
  return missing;
}

export function assertDeclaredStageSlots(
  surfaces: PluginStageSurfaces,
  slots: PluginStageSlots,
): void {
  const missing = missingDeclaredStageSlots(surfaces, slots);
  if (missing.length === 0) return;
  throw new Error(
    `ERR_PLUGIN_STAGE_SLOT_MISSING: declared surfaces have no content: ${missing.join(", ")}`,
  );
}
