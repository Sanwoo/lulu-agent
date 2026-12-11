import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  PluginStageSurfaces,
  StageDrawerDetent,
} from "../../shared/plugin-api";
import type { PluginStage } from "../../shared/protocol";
import {
  computeStageLayout,
  STAGE_BASE_PILL_WIDTH,
  type StageSafeInsets,
  type StageViewport,
} from "./posture-geometry";

const EMPTY_SURFACES: PluginStageSurfaces = {
  canvas: false,
  capsule: null,
  drawer: null,
  companion: false,
};

export function usePluginStageView(input: {
  readonly stage: PluginStage | null;
  readonly viewport: StageViewport;
  readonly insets: StageSafeInsets;
  readonly active: boolean;
  readonly visible: boolean;
  /** 无插件接管的主页才走「窗 · 光」的偏左缩小布局。 */
  readonly companionHome: boolean;
}) {
  const { stage, viewport, insets, active, visible, companionHome } = input;
  const surfaces = stage?.presentation.surfaces ?? EMPTY_SURFACES;
  const posture = stage?.presentation.facePosture ?? { kind: "full" as const };
  const key = stage ? `${stage.pluginId}:${stage.revision}` : "";
  const initialDetent = surfaces.drawer?.initialDetent ?? "closed";
  const [override, setOverride] = useState<{ readonly key: string; readonly detent: StageDrawerDetent }>();

  useEffect(() => {
    if (!active || !visible) setOverride(undefined);
  }, [active, visible, key]);

  const detent = surfaces.drawer && override?.key === key ? override.detent : initialDetent;
  const hasDrawer = surfaces.drawer !== null;
  const setDetent = useCallback((next: StageDrawerDetent) => {
    if (!hasDrawer) return;
    setOverride({ key, detent: next });
  }, [hasDrawer, key]);

  // `viewport` is recreated by App on every render; depend on its scalar values
  // so the layout (and the PanResponder built from it) stays stable.
  const layout = useMemo(() => computeStageLayout({
    viewport,
    insets,
    posture,
    drawerDetent: detent,
    surfaces,
    companionHome,
  }), [viewport.width, viewport.height, insets, posture, detent, surfaces, companionHome]);

  const stageControlsWidth = posture.kind === "minimized_pill"
    ? viewport.width - insets.right - 24 - layout.face.targetCenterX - STAGE_BASE_PILL_WIDTH * layout.face.pillScale / 2
    : undefined;

  return { layout, detent, setDetent, stageControlsWidth };
}
