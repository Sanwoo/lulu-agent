import test from "node:test";
import assert from "node:assert/strict";
import { buildQuestionAnswers } from "../../ui/home/task-interaction-answers.js";

const questions = [
  { id: "drink", question: "喝什么？", options: [{ label: "咖啡" }, { label: "茶" }] },
  { id: "time", question: "什么时候？" },
];

test("无选择时保留自定义文本并发送空 selected", () => {
  assert.deepEqual(buildQuestionAnswers(questions.slice(0, 1), {}, { drink: "白水" }), [
    { id: "drink", selected: [], custom: "白水" },
  ]);
});

test("单选时 selected 使用 option.label", () => {
  assert.deepEqual(buildQuestionAnswers(questions.slice(0, 1), { drink: ["咖啡"] }, {}), [
    { id: "drink", selected: ["咖啡"] },
  ]);
});

test("多选保持用户选择顺序", () => {
  assert.deepEqual(buildQuestionAnswers(questions.slice(0, 1), { drink: ["茶", "咖啡"] }, {}), [
    { id: "drink", selected: ["茶", "咖啡"] },
  ]);
});

test("选项和自定义文本同时提交", () => {
  assert.deepEqual(buildQuestionAnswers(questions, { drink: ["咖啡"], time: ["下午"] }, { drink: "少糖" }), [
    { id: "drink", selected: ["咖啡"], custom: "少糖" },
    { id: "time", selected: ["下午"] },
  ]);
});

test("空问题返回空 answers", () => {
  assert.deepEqual(buildQuestionAnswers([], { drink: ["咖啡"] }, { drink: "少糖" }), []);
});
