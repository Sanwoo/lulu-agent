import type { FaceExpression, PluginFaceExpressionId } from "@lulu/runtime/face";

export interface FaceVisualState {
  expression: FaceExpression;
  gaze: { x: number; y: number };
  blinkProgress: number;
}

export type FaceRecipes = Partial<Record<PluginFaceExpressionId, Record<string, unknown>>>;

export type FaceCommand = {
  type: "face.presence";
  active: boolean;
  motion?: boolean;
};

export type FaceEvent =
  | { type: "face"; state: FaceVisualState }
  | { type: "face.recipe"; id: PluginFaceExpressionId; recipe: Record<string, unknown> | null };
