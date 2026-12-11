import type { UserActionRef } from "@lulu/contracts";

export function createUiActionFactory(generation: string, uiSessionId: string) {
  let sequence = 0;
  return function action(): UserActionRef {
    const now = Date.now();
    return {
      event_id: `tap_${generation}_${now}_${++sequence}`,
      ui_session_id: uiSessionId,
      kind: "tap",
      captured_at: new Date(now).toISOString(),
      expires_at: new Date(now + 10_000).toISOString(),
    };
  };
}
