import { FACE_EXPRESSION_IDS, type CanonicalFaceExpression } from "@lulu/runtime/face";
import { createBareStageError } from "../../shared/stage-error.js";

export type VoiceExpressionIntent = "explicit" | "autonomous";

export interface VoiceExpressionResult {
  readonly applied: boolean;
  readonly expression: CanonicalFaceExpression;
  readonly intent: VoiceExpressionIntent;
  readonly duration_ms: number;
  readonly reason?: "explicit_expression_active";
}

export interface VoiceExpressionRequest {
  expression: unknown;
  intent: unknown;
  duration_ms?: unknown;
}

export interface VoiceExpressionHost {
  set(request: VoiceExpressionRequest): VoiceExpressionResult;
  clearAutonomous(): void;
  clear(): void;
}

const CANONICAL_EXPRESSIONS = new Set<string>(FACE_EXPRESSION_IDS);

/** #13–#48 plus the four curiosity/wake expressions may be shown without an explicit request. */
export const AUTONOMOUS_EXPRESSIONS: ReadonlySet<string> = new Set([
  ...FACE_EXPRESSION_IDS.slice(12, 48),
  "curious",
  "aha_eureka",
  "confused",
  "wave_bye",
]);

const EXPLICIT_DEFAULT_MS = 4_000;
const AUTONOMOUS_DEFAULT_MS = 2_500;
const MIN_DURATION_MS = 1_000;
const MAX_DURATION_MS = 15_000;

/**
 * Holds the expression a voice turn requested on top of the existing face state.
 * Explicit requests replace each other; autonomous requests are refused while an
 * explicit expression is still showing and end when the user starts speaking.
 */
export class VoiceExpressionOverlay implements VoiceExpressionHost {
  private active: { expression: CanonicalFaceExpression; intent: VoiceExpressionIntent; timer: ReturnType<typeof setTimeout> } | null = null;

  constructor(private readonly onChange: (expression: CanonicalFaceExpression | null) => void) {}

  current(): CanonicalFaceExpression | null {
    return this.active?.expression ?? null;
  }

  set(request: VoiceExpressionRequest): VoiceExpressionResult {
    const expression = this.expressionFor(request.expression);
    if (request.intent !== "explicit" && request.intent !== "autonomous") {
      throw createBareStageError({
        code: "INVALID_ARGUMENT",
        stage: "tool.set_lulu_expression.arguments",
        reason: "intent must be explicit or autonomous",
      });
    }
    if (request.intent === "autonomous") {
      if (!AUTONOMOUS_EXPRESSIONS.has(expression)) {
        throw createBareStageError({
          code: "INVALID_ARGUMENT",
          stage: "tool.set_lulu_expression.arguments",
          reason: `${expression} is not an autonomous expression`,
        });
      }
      if (this.active?.intent === "explicit") {
        return { applied: false, expression, intent: "autonomous", duration_ms: AUTONOMOUS_DEFAULT_MS, reason: "explicit_expression_active" };
      }
      this.activate(expression, "autonomous", AUTONOMOUS_DEFAULT_MS);
      return { applied: true, expression, intent: "autonomous", duration_ms: AUTONOMOUS_DEFAULT_MS };
    }
    const duration = this.explicitDuration(request.duration_ms);
    this.activate(expression, "explicit", duration);
    return { applied: true, expression, intent: "explicit", duration_ms: duration };
  }

  clearAutonomous(): void {
    if (this.active?.intent !== "autonomous") return;
    this.reset();
  }

  clear(): void {
    this.reset();
  }

  private expressionFor(value: unknown): CanonicalFaceExpression {
    if (typeof value !== "string" || !CANONICAL_EXPRESSIONS.has(value)) {
      throw createBareStageError({
        code: "INVALID_ARGUMENT",
        stage: "tool.set_lulu_expression.arguments",
        reason: `Unknown face expression ${JSON.stringify(value)}`,
      });
    }
    return value as CanonicalFaceExpression;
  }

  private explicitDuration(value: unknown): number {
    if (value === undefined) return EXPLICIT_DEFAULT_MS;
    if (typeof value !== "number" || !Number.isInteger(value) || value < MIN_DURATION_MS || value > MAX_DURATION_MS) {
      throw createBareStageError({
        code: "INVALID_ARGUMENT",
        stage: "tool.set_lulu_expression.arguments",
        reason: "duration_ms must be an integer from 1000 to 15000",
      });
    }
    return value;
  }

  private activate(expression: CanonicalFaceExpression, intent: VoiceExpressionIntent, durationMs: number): void {
    this.reset(false);
    this.active = {
      expression,
      intent,
      timer: setTimeout(() => {
        this.active = null;
        this.onChange(null);
      }, durationMs),
    };
    this.onChange(expression);
  }

  private reset(notify = true): void {
    if (!this.active) return;
    clearTimeout(this.active.timer);
    this.active = null;
    if (notify) this.onChange(null);
  }
}
