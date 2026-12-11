import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  FACE_EXPRESSION_IDS,
  getFaceExpressionBehavior,
  isFaceExpression,
  RobotFaceController,
} from "../src/face/robot-face-controller.js";

describe("Robot Face Kinematics and Expression Catalog", () => {
  it("controls eye gaze vector with safe clamping in [-1, 1]", () => {
    const face = new RobotFaceController();
    face.setGaze(0.5, -0.2);
    let state = face.getState();
    assert.equal(state.gaze.x, 0.5);
    assert.equal(state.gaze.y, -0.2);

    // Over-limit clamp
    face.setGaze(2.5, -3.0);
    state = face.getState();
    assert.equal(state.gaze.x, 1.0);
    assert.equal(state.gaze.y, -1.0);
  });

  it("privacy pause cancels pending blink work and dispose prevents reopening", async () => {
    const face = new RobotFaceController();
    face.triggerBlink();
    face.setExpression("sleeping");
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(face.getState().blinkProgress, 1);
    assert.equal(face.getState().blinkState, "closed");
    face.setExpression("neutral");
    face.triggerBlink();
    face.dispose();
    const stopped = face.getState();
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.deepEqual(face.getState(), stopped);
  });

  it("notifies onStateChange across the full blink cycle and clears interrupted blinks", async () => {
    const observedProgress: number[] = [];
    const face = new RobotFaceController({
      onStateChange: () => {
        observedProgress.push(face.getState().blinkProgress);
      },
    });
    face.triggerBlink();
    await new Promise((resolve) => setTimeout(resolve, 320));
    assert.deepEqual(observedProgress, [0.5, 1.0, 0.5, 0.0]);
    assert.equal(face.getState().blinkState, "open");
    assert.equal(face.getState().blinkProgress, 0.0);

    // Mid-blink expression reset (including the same expression) clears half-blink state and notifies.
    observedProgress.length = 0;
    face.triggerBlink();
    assert.equal(face.getState().blinkProgress, 0.5);
    face.setExpression("neutral");
    assert.equal(face.getState().blinkProgress, 0.0);
    assert.deepEqual(observedProgress, [0.5, 0.0]);
  });

  it("supports all 63 canonical expressions with blink and closed-rest invariants", async () => {
    assert.equal(FACE_EXPRESSION_IDS.length, 63);
    assert.equal(new Set(FACE_EXPRESSION_IDS).size, 63);
    assert.equal(isFaceExpression("coffee_sip"), true);
    assert.equal(isFaceExpression("unknown_expression"), false);

    const face = new RobotFaceController();
    for (const id of FACE_EXPRESSION_IDS) {
      face.setExpression(id);
      const behavior = getFaceExpressionBehavior(id);
      const state = face.getState();
      assert.equal(state.expression, id);
      if (behavior.closedRest) {
        assert.equal(state.blinkState, "closed");
        assert.equal(state.blinkProgress, 1.0);
      } else {
        assert.equal(state.blinkState, "open");
        assert.equal(state.blinkProgress, 0.0);
      }

      if (!behavior.allowsBlink) {
        const before = face.getState();
        face.triggerBlink();
        assert.deepEqual(face.getState(), before);
      }
    }

    // Switching from a pill eye mid-blink into a symbolic eye expression cancels pending blink timers.
    face.setExpression("neutral");
    face.triggerBlink();
    assert.equal(face.getState().blinkProgress, 0.5);
    face.setExpression("love_eyes");
    assert.equal(face.getState().blinkState, "open");
    assert.equal(face.getState().blinkProgress, 0.0);
    await new Promise((resolve) => setTimeout(resolve, 140));
    assert.equal(face.getState().expression, "love_eyes");
    assert.equal(face.getState().blinkProgress, 0.0);
    face.dispose();
  });
});
