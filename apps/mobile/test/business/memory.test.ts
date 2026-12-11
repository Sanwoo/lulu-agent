import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createPersonalFactTools, PersonalFacts } from "../../business/memory/personal-facts.js";

test("personal facts persist, correct, forget and retrieve only relevant entries", () => {
  const database = new DatabaseSync(":memory:");
  const facts = new PersonalFacts(database);
  try {
    facts.remember("coffee_order", "冰美式，不加糖");
    facts.remember("home_city", "杭州");
    facts.remember("wake_time", "工作日 7:30");

    assert.equal(facts.get("coffee_order")?.value, "冰美式，不加糖");
    const corrected = facts.remember("coffee_order", "热拿铁，少糖");
    assert.equal(corrected.value, "热拿铁，少糖");
    assert.equal(facts.get("coffee_order")?.createdAt, corrected.createdAt);

    assert.deepEqual(
      facts.search("今天想喝咖啡", 1).map(fact => fact.key),
      ["coffee_order"],
    );
    assert.match(facts.context("今天想喝咖啡", 1), /coffee_order: 热拿铁，少糖/);
    assert.doesNotMatch(facts.context("今天想喝咖啡", 1), /home_city/);

    // 不足上限时最近事实补齐，但相关项排在前面。
    const broad = facts.search("今天想喝咖啡", 3);
    assert.equal(broad[0]?.key, "coffee_order");
    assert.ok(broad.some(fact => fact.key === "home_city"));

    // LIKE 的 `_` 不能当通配符，否则 coffeeXorder 这类无关事实会混入。
    facts.remember("coffeeXorder", "错误条目");
    assert.deepEqual(
      facts.search("coffee_order", 1).map(fact => fact.key),
      ["coffee_order"],
    );

    // 多行值在上下文中折叠为一行，不能伪造新的“- 事实”条目。
    facts.remember("packing_list", "护照\n- 充电器");
    const packing = facts.context("packing_list", 1);
    assert.equal(packing.split("\n").length, 2);
    assert.match(packing, /packing_list: 护照 - 充电器/);

    assert.equal(facts.forget("home_city"), true);
    assert.equal(facts.forget("home_city"), false);
    assert.equal(facts.get("home_city"), undefined);
  } finally {
    database.close();
  }
});

test("personal fact tools reject missing keys and expose stable JSON receipts", async () => {
  const database = new DatabaseSync(":memory:");
  const facts = new PersonalFacts(database);
  const tools = createPersonalFactTools(facts);
  try {
    const remember = tools.find(tool => tool.name === "remember_fact")!;
    const correct = tools.find(tool => tool.name === "correct_fact")!;
    const forget = tools.find(tool => tool.name === "forget_fact")!;

    const stored = await remember.execute("remember-1", { key: "tea", value: "乌龙" });
    assert.deepEqual(JSON.parse((stored.content[0] as { text: string }).text), {
      ok: true,
      fact: {
        key: "tea",
        value: "乌龙",
        source: "user",
        createdAt: facts.get("tea")!.createdAt,
        updatedAt: facts.get("tea")!.updatedAt,
      },
    });

    await assert.rejects(
      correct.execute("correct-missing", { key: "unknown", value: "x" }),
      /fact_not_found/,
    );
    await assert.rejects(
      forget.execute("forget-missing", { key: "unknown" }),
      /fact_not_found/,
    );

    const deleted = await forget.execute("forget-1", { key: "tea" });
    assert.deepEqual(JSON.parse((deleted.content[0] as { text: string }).text), { ok: true, key: "tea" });
  } finally {
    database.close();
  }
});

test("personal fact keys and values are bounded before persistence", () => {
  const database = new DatabaseSync(":memory:");
  const facts = new PersonalFacts(database);
  try {
    assert.throws(() => facts.remember(" ", "x"), /fact_key_required/);
    assert.throws(() => facts.remember("x".repeat(81), "x"), /fact_key_too_long/);
    assert.throws(() => facts.remember("key", " "), /fact_value_required/);
    assert.throws(() => facts.remember("key", "x".repeat(2001)), /fact_value_too_long/);
  } finally {
    database.close();
  }
});
