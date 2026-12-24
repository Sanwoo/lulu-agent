import assert from "node:assert/strict";
import { test } from "node:test";
import { presentFailure } from "../ui/client/host-error";

test("presentFailure keeps a plain user message and the complete diagnostic chain", () => {
  const failure = {
    stage: "models.save",
    code: "ERR_MODEL",
    reason: "model.reason",
    cause: { stage: "models.credential", code: "ERR_KEY", reason: "key.reason", cause: null },
  };
  const translate = (text: string) => ({ "model.reason": "模型配置不完整", "key.reason": "API Key 无效" }[text] ?? text);
  const presentation = presentFailure(failure, translate);
  assert.equal(presentation.message, "模型配置不完整");
  assert.match(presentation.diagnostic, /models\.save/);
  assert.match(presentation.diagnostic, /ERR_MODEL/);
  assert.match(presentation.diagnostic, /models\.credential/);
  assert.match(presentation.diagnostic, /API Key 无效/);
});

test("presentFailure preserves plain Error codes without exposing them in the main message", () => {
  const error = Object.assign(new Error("Cannot open link"), { code: "ERR_LINK" });
  const presentation = presentFailure(error, text => text.toUpperCase());
  assert.equal(presentation.message, "CANNOT OPEN LINK");
  assert.match(presentation.diagnostic, /ERR_LINK/);
});
