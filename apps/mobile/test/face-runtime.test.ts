import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  FACE_EXPRESSION_IDS as RUNTIME_FACE_EXPRESSION_IDS,
  FACE_PRIORITY,
  RobotFaceController,
  isFaceExpression,
  type PluginFaceExpressionId,
} from "@lulu/runtime/face";
import { validateDynamicFaceRecipeIssue } from "../shared/plugin-api/index.js";
import {
  FACE_EXPRESSION_IDS,
  FACE_EXPRESSION_RECIPES,
  clearDynamicFaceRecipe,
  registerDynamicFaceRecipe,
  resolveFaceExpressionRecipe,
} from "../ui/face/face-recipes.js";
import {
  containEye,
  eyeExtents,
  eyeReach,
  hasAmbientMotion,
  normalizeBlinkProgress,
} from "../ui/face/face-drawing.js";
import { EYE, GLYPH_CLIP, GLYPH_SCALE, HEAD, SLOTS } from "../ui/face/face-style.js";

const GAME_EXPRESSION = "plugin:undercover:host_victory" as PluginFaceExpressionId;
const GAME_RECIPE = {
  tint: "amber",
  eyes: [
    { shape: "chevron", w: 1.08 },
    { shape: "chevron", w: 1.08 },
  ],
  glyphs: [{ k: "star_sparkle", slot: "ur" }],
};

const OUTER_GLYPH_BOUNDS: Record<string, { x0: number; x1: number; y0: number; y1: number }> = {
  spark_exclaim: { x0: -16.45, x1: 16.45, y0: -19, y1: -5 },
  star_sparkle: { x0: -18, x1: 19.5, y0: -18.5, y1: 18 },
  question: { x0: -8, x1: 8, y0: -15, y1: 16 },
  heart_float: { x0: -23.8, x1: 17.5, y0: -21.4, y1: 8.7 },
  gloom_lines: { x0: -15, x1: 12.8, y0: -8, y1: 8 },
  sigh_puff: { x0: -14, x1: 16.5, y0: -8.5, y1: 10 },
  zzz: { x0: -19, x1: 17, y0: -20, y1: 17 },
  coffee_cup: { x0: -13, x1: 16, y0: -19, y1: 12 },
  straw_cup: { x0: -11, x1: 17, y0: -19, y1: 14 },
  music_notes: { x0: -14.4, x1: 15, y0: -18, y1: 12.2 },
  confetti: { x0: -18, x1: 18, y0: -18.8, y1: 6 },
  terminal_prompt: { x0: -16, x1: 16, y0: -12, y1: 12 },
  magnifier: { x0: -14, x1: 14, y0: -14, y1: 14 },
  checkmark: { x0: -13, x1: 13, y0: -9, y1: 10 },
  warning_bang: { x0: -3.2, x1: 3.2, y0: -13, y1: 15.2 },
  memory_dots: { x0: -17, x1: 16, y0: -14, y1: 11 },
  hourglass: { x0: -10, x1: 10, y0: -14, y1: 14 },
  timer_clock: { x0: -13, x1: 13, y0: -15, y1: 15 },
  offline_wave: { x0: -18, x1: 18, y0: -19, y1: 15 },
  wifi_arcs: { x0: -12.8, x1: 12.8, y0: -4.8, y1: 10.8 },
  sun_rays: { x0: -17, x1: 17, y0: -17, y1: 17 },
  raindrops: { x0: -13, x1: 16, y0: -10, y1: 11 },
};

const PROP_GLYPHS = new Set(["coffee_cup", "straw_cup", "timer_clock", "terminal_prompt", "magnifier", "hourglass"]);

describe("RN face runtime contract", () => {
  it("validates all 63 canonical recipes against the shared runtime catalog", () => {
    assert.deepEqual(FACE_EXPRESSION_IDS, RUNTIME_FACE_EXPRESSION_IDS);
    assert.deepEqual(Object.keys(FACE_EXPRESSION_RECIPES), FACE_EXPRESSION_IDS);

    for (const id of FACE_EXPRESSION_IDS) {
      const recipe = FACE_EXPRESSION_RECIPES[id];
      assert.ok(recipe, `${id} must have a declarative recipe`);
      assert.equal(validateDynamicFaceRecipeIssue(id, recipe), null, `${id} must pass shared recipe validation`);
      assert.equal(recipe.eyes.length, 2, `${id} must define exactly two eyes`);
      assert.equal(resolveFaceExpressionRecipe(id), recipe);
    }

    console.log("RN face catalog: 63 canonical recipes validated");
  });

  it("replays a plugin recipe registered before the UI bridge attaches and removes it on dispose", () => {
    const face = new RobotFaceController();
    const events: Array<{ id: PluginFaceExpressionId; active: boolean }> = [];
    const unregister = face.registerDynamicExpression(GAME_EXPRESSION, GAME_RECIPE, {
      allowsBlink: false,
    });
    const disposeLease = face.acquireLayerLease(FACE_PRIORITY.PLUGIN_FOREGROUND, {
      expression: GAME_EXPRESSION,
      gaze: { x: 0.5, y: -0.25 },
    });

    assert.equal(isFaceExpression(GAME_EXPRESSION), true);
    assert.equal(resolveFaceExpressionRecipe(GAME_EXPRESSION), FACE_EXPRESSION_RECIPES.neutral);

    face.attachRecipeSyncBridge((id, recipe) => {
      events.push({ id, active: recipe !== null });
      if (recipe) registerDynamicFaceRecipe(id, recipe);
      else clearDynamicFaceRecipe(id);
    });

    assert.deepEqual(events, [{ id: GAME_EXPRESSION, active: true }]);
    assert.equal(face.getDynamicRecipe(GAME_EXPRESSION), GAME_RECIPE);
    assert.equal(resolveFaceExpressionRecipe(GAME_EXPRESSION), GAME_RECIPE);
    assert.equal(face.getState().expression, GAME_EXPRESSION);
    assert.deepEqual(face.getState().gaze, { x: 0.5, y: -0.25 });

    unregister();
    unregister();
    disposeLease.release();

    assert.deepEqual(events, [
      { id: GAME_EXPRESSION, active: true },
      { id: GAME_EXPRESSION, active: false },
    ]);
    assert.equal(isFaceExpression(GAME_EXPRESSION), false);
    assert.equal(resolveFaceExpressionRecipe(GAME_EXPRESSION), FACE_EXPRESSION_RECIPES.neutral);
    assert.equal(face.getState().expression, "neutral");
    assert.deepEqual(face.getState().gaze, { x: 0, y: 0 });
    face.dispose();
  });

  it("rejects unknown expressions and malformed recipes with their actual failure stage", () => {
    const face = new RobotFaceController();
    const catalogBefore = Object.keys(FACE_EXPRESSION_RECIPES);

    assert.throws(
      () => face.acquireLayerLease(FACE_PRIORITY.PLUGIN_BACKGROUND, {
        expression: "plugin:undercover:missing" as PluginFaceExpressionId,
      }),
      (error: any) => error?.stage === "face.acquireLayerLease" && error?.code === "ERR_FACE_UNKNOWN_EXPRESSION",
    );
    assert.throws(
      () => face.registerDynamicExpression("plugin:Transformers:optimus" as PluginFaceExpressionId, GAME_RECIPE, { allowsBlink: false }),
      (error: any) => error?.stage === "face.registerExpression" && error?.code === "ERR_INVALID_SCOPED_EXPRESSION_ID",
    );
    assert.throws(
      () => registerDynamicFaceRecipe(GAME_EXPRESSION, { eyes: [{ shape: "orb" }], mouth: { kind: "smile" } }),
      (error: any) => error?.stage === "face.registerRecipe" && error?.code === "ERR_INVALID_FACE_RECIPE",
    );
    for (const field of ["mouth", "ambientOpacity", "allowsBreath"]) {
      assert.match(
        String(validateDynamicFaceRecipeIssue(GAME_EXPRESSION, {
          eyes: [{ shape: "pill" }, { shape: "pill" }],
          [field]: field === "mouth" ? { kind: "smile" } : field === "allowsBreath" ? false : 0.4,
        })),
        new RegExp(field),
      );
    }
    for (const field of ["brow", "eyelid", "scale"]) {
      assert.match(
        String(validateDynamicFaceRecipeIssue(GAME_EXPRESSION, {
          eyes: [{ shape: "pill", [field]: field === "scale" ? 1.2 : {} }, { shape: "pill" }],
        })),
        new RegExp(field),
      );
    }
    assert.deepEqual(Object.keys(FACE_EXPRESSION_RECIPES), catalogBefore);
    face.dispose();
  });

  it("composes conversational, plugin, transient, and system layers with orthogonal gaze", () => {
    const face = new RobotFaceController();
    face.setHostPresence({ conversational: "speaking", idle: "neutral" });
    const background = face.acquireLayerLease(FACE_PRIORITY.PLUGIN_BACKGROUND, {
      expression: "kitty_playful",
      gaze: { x: 0.68, y: -0.22 },
    });

    assert.equal(face.getState().expression, "speaking");
    assert.deepEqual(face.getState().gaze, { x: 0.68, y: -0.22 });

    const foreground = face.acquireLayerLease(FACE_PRIORITY.PLUGIN_FOREGROUND, {
      expression: "happy_squint",
      gaze: { x: -0.4, y: 0.3 },
    });
    assert.equal(face.getState().expression, "happy_squint");
    assert.deepEqual(face.getState().gaze, { x: -0.4, y: 0.3 });

    face.setHostPresence({ transient: "task_verified" });
    assert.equal(face.getState().expression, "task_verified");
    assert.deepEqual(face.getState().gaze, { x: -0.4, y: 0.3 });

    face.setHostPresence({ systemCritical: "sleeping" });
    assert.equal(face.getState().expression, "sleeping");
    assert.deepEqual(face.getState().gaze, { x: 0, y: 0 });
    assert.equal(face.getState().blinkState, "closed");
    assert.equal(face.getState().blinkProgress, 1);

    face.setHostPresence({ systemCritical: null });
    assert.equal(face.getState().expression, "task_verified");
    face.setHostPresence({ transient: null });
    assert.equal(face.getState().expression, "happy_squint");
    assert.deepEqual(face.getState().gaze, { x: -0.4, y: 0.3 });

    foreground.release();
    assert.equal(face.getState().expression, "speaking");
    assert.deepEqual(face.getState().gaze, { x: 0.68, y: -0.22 });

    background.release();
    face.setHostPresence({ conversational: null, idle: "zen_content" });
    assert.equal(face.getState().expression, "zen_content");
    assert.deepEqual(face.getState().gaze, { x: 0, y: 0 });
    face.dispose();
  });

  it("keeps every eye clamped inside the glass face across gaze and turn extremes", () => {
    const limit = HEAD.glassRadius - EYE.glassMargin;
    for (const id of FACE_EXPRESSION_IDS) {
      const recipe = FACE_EXPRESSION_RECIPES[id];
      for (let index = 0; index < 2; index += 1) {
        const spec = recipe.eyes[index];
        const w = (spec.w ?? 1) * EYE.halfWidth;
        const h = (spec.h ?? 1) * EYE.halfHeight;
        const [ea, eb] = eyeExtents(spec.shape ?? "pill", w, h);
        for (const gx of [-1, 0, 1]) {
          for (const gy of [-1, 0, 1]) {
            for (const turn of [-1, 0, 1]) {
              const rawX = EYE.anchors[index].x + (spec.dx ?? 0) + gx * EYE.gazeX + turn * 15;
              const rawY = EYE.anchors[index].y + (spec.dy ?? 0) + gy * EYE.gazeY;
              const contained = containEye(rawX, rawY, ea, eb);
              const reach = eyeReach(
                contained.x - HEAD.centerX,
                contained.y - HEAD.centerY,
                ea,
                eb,
              );
              assert.ok(
                reach <= limit + 1e-6,
                `${id} eye ${index} reach ${reach.toFixed(2)} exceeds ${limit} at gaze (${gx}, ${gy}) turn ${turn}`,
              );
            }
          }
        }
      }
    }
  });

  it("keeps outer glyphs inside the clipping box and clear of the metal ring", () => {
    const slotRect = (kind: string, slot: { r: number; deg: number }) => {
      const bounds = OUTER_GLYPH_BOUNDS[kind];
      const scale = PROP_GLYPHS.has(kind) ? GLYPH_SCALE.prop : GLYPH_SCALE.outer;
      const rad = slot.deg * Math.PI / 180;
      const sx = HEAD.centerX + Math.cos(rad) * slot.r;
      const sy = HEAD.centerY + Math.sin(rad) * slot.r;
      return {
        left: sx + bounds.x0 * scale,
        right: sx + bounds.x1 * scale,
        top: sy + bounds.y0 * scale,
        bottom: sy + bounds.y1 * scale,
      };
    };
    for (const [kind, bounds] of Object.entries(OUTER_GLYPH_BOUNDS)) {
      const scale = PROP_GLYPHS.has(kind) ? GLYPH_SCALE.prop : GLYPH_SCALE.outer;
      for (const slot of [SLOTS.ur, SLOTS.r]) {
        const rad = slot.deg * Math.PI / 180;
        const sx = HEAD.centerX + Math.cos(rad) * slot.r;
        const sy = HEAD.centerY + Math.sin(rad) * slot.r;
        const right = sx + bounds.x1 * scale;
        const top = sy + bounds.y0 * scale;
        const inwardX = -Math.cos(rad);
        const inwardY = -Math.sin(rad);
        let support = -Infinity;
        for (const x of [bounds.x0, bounds.x1]) {
          for (const y of [bounds.y0, bounds.y1]) {
            support = Math.max(support, inwardX * x * scale + inwardY * y * scale);
          }
        }
        const inner = slot.r - support;
        assert.ok(right <= GLYPH_CLIP.maxX, `${kind} at ${slot.deg}° right edge ${right.toFixed(1)}`);
        assert.ok(top >= 0, `${kind} at ${slot.deg}° top edge ${top.toFixed(1)}`);
        assert.ok(inner >= 160, `${kind} at ${slot.deg}° inner edge ${inner.toFixed(1)}`);
      }
    }
    // 同一配方里 ur 与 r 同时出现的符号不能互相压住。
    for (const id of FACE_EXPRESSION_IDS) {
      const glyphs = FACE_EXPRESSION_RECIPES[id].glyphs ?? [];
      const upper = glyphs.filter((glyph) => glyph.slot === "ur").map((glyph) => glyph.k);
      const right = glyphs.filter((glyph) => glyph.slot === "r").map((glyph) => glyph.k);
      for (const a of upper) {
        for (const b of right) {
          const ra = slotRect(a, SLOTS.ur);
          const rb = slotRect(b, SLOTS.r);
          assert.ok(
            ra.right <= rb.left || rb.right <= ra.left || ra.bottom <= rb.top || rb.bottom <= ra.top,
            `${id}: ${a}@ur overlaps ${b}@r`,
          );
        }
      }
    }
    assert.ok(GLYPH_CLIP.maxX < 530);
  });

  it("only lets pill and dot eyes blink", () => {
    for (const id of FACE_EXPRESSION_IDS) {
      const recipe = FACE_EXPRESSION_RECIPES[id];
      const blinkable = recipe.eyes.every((eye) => {
        const shape = eye.shape ?? "pill";
        return shape === "pill" || shape === "dot";
      });
      const progress = normalizeBlinkProgress({ expression: id, gaze: { x: 0, y: 0 }, blinkProgress: 0.6 });
      assert.equal(progress, blinkable ? 0.6 : 0, `${id} blink rule`);
    }
  });

  it("keeps the ticker alive whenever the ring light is animated", () => {
    for (const id of FACE_EXPRESSION_IDS) {
      const ring = FACE_EXPRESSION_RECIPES[id].ring;
      const ringDriven = ring !== undefined && ring.glow > 0 && ring.mode !== "steady";
      if (!ringDriven) continue;
      assert.equal(hasAmbientMotion(id), true, `${id} ring mode ${ring?.mode} must keep ticking`);
    }
    assert.equal(hasAmbientMotion("neutral"), false);
    assert.equal(hasAmbientMotion("thinking"), true);
  });

  it("uses the most recently updated lease within the same priority and restores prior layers", () => {
    const face = new RobotFaceController();
    const first = face.acquireLayerLease(FACE_PRIORITY.PLUGIN_BACKGROUND, { expression: "kitty_playful" });
    const second = face.acquireLayerLease(FACE_PRIORITY.PLUGIN_BACKGROUND, { expression: "music_vibe" });
    assert.equal(face.getState().expression, "music_vibe");

    first.setExpression("laughing");
    assert.equal(face.getState().expression, "laughing");

    face.setHostPresence({ conversational: "listening" });
    assert.equal(face.getState().expression, "listening");

    second.release();
    first.release();
    assert.equal(face.getState().expression, "listening");

    face.setHostPresence({ conversational: null, transient: "excited_bounce" });
    assert.equal(face.getState().expression, "excited_bounce");
    face.setHostPresence({ transient: null, idle: "curious" });
    assert.equal(face.getState().expression, "curious");
    face.dispose();
  });
});
