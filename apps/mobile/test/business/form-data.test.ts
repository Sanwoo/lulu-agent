import assert from "node:assert/strict";
import { test } from "node:test";
import { FormData, formDataToBlob } from "../../quickjs-host/adapters/form-data.js";

test("FormData mirrors the browser entry list across append/set/delete", () => {
  const form = new FormData();
  form.append("a", "1");
  form.append("b", "hello");
  form.append("f", new File([new Blob(["xyz"], { type: "text/plain" })], "a.txt", { type: "text/plain" }));
  form.append("f", "second");

  assert.deepEqual([...form.keys()], ["a", "b", "f", "f"]);
  assert.equal(form.getAll("f").length, 2);
  assert.equal(form.has("b"), true);
  assert.equal(form.get("a"), "1");

  const file = form.get("f");
  assert.ok(file instanceof File);
  assert.equal(file.name, "a.txt");

  form.set("a", "9");
  assert.equal(form.get("a"), "9");
  assert.deepEqual([...form.keys()], ["a", "b", "f", "f"]);

  form.delete("b");
  assert.equal(form.has("b"), false);
  assert.deepEqual([...form.keys()], ["a", "f", "f"]);
  assert.equal(Object.prototype.toString.call(form), "[object FormData]");
});

test("append wraps a Blob into a File with the requested filename", () => {
  const form = new FormData();
  form.append("upload", new Blob(["data"], { type: "application/json" }), "payload.json");
  const entry = form.get("upload");
  assert.ok(entry instanceof File);
  assert.equal(entry.name, "payload.json");
  assert.equal(entry.type, "application/json");
  assert.equal(entry.size, 4);
});

test("formDataToBlob emits a CRLF multipart body with boundary and filenames", async () => {
  const form = new FormData();
  form.append("field", "value");
  form.append("file", new File([new Blob(["abc"])], 'a"b.txt', { type: "text/plain" }));

  const blob = formDataToBlob(form);
  assert.match(blob.type, /^multipart\/form-data; boundary=/);
  const boundary = blob.type.slice(blob.type.indexOf("boundary=") + "boundary=".length);
  const text = await blob.text();

  assert.ok(text.startsWith(`--${boundary}\r\n`));
  assert.ok(text.endsWith(`--${boundary}--`));
  assert.ok(text.includes('name="field"\r\n\r\nvalue\r\n'));
  assert.ok(text.includes('filename="a%22b.txt"'));
  assert.ok(text.includes("Content-Type: text/plain"));
  assert.ok(!/(^|[^\r])\n/.test(text));
});
