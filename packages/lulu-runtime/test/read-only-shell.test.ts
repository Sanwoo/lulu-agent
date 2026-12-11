import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createReadOnlyShellTool, parseReadOnlyCommand } from "../src/agent/tools/read-only-shell.js";

test("read-only command parser rejects shell operators, write flags and unknown commands", () => {
  assert.deepEqual(parseReadOnlyCommand("ls -la /home"), { command: "ls", args: ["-la", "/home"] });
  assert.deepEqual(parseReadOnlyCommand("cat '/home/a b.txt'"), { command: "cat", args: ["/home/a b.txt"] });

  const rejected = [
    "cat /home/x > /home/y",
    "cat /home/x; rm /home/y",
    "ls $(id)",
    "ls `id`",
    "find /home -name '*.log' -delete",
    "find /home -name '*.log' -fprint /home/out",
    "tail -f /home/log",
    "tail --follow=/home/log",
    "tail --retry /home/log",
    "tail -qf /home/log",
    "tail -fc 5 /home/log",
    "tail -Fq /home/log",
    "date -s 2020-01-01",
    "date --set 2020-01-01",
    "date 010100002026",
    "logcat -c",
    "logcat --clear",
    "logcat -G 64",
    "logcat --file /home/log",
    "env rm /home/y",
    "sh -c id",
    "cat /home/x&",
    "cat /home/x\nrm /home/y",
  ];
  for (const command of rejected) {
    assert.throws(() => parseReadOnlyCommand(command), /read_only_shell/);
  }
  assert.deepEqual(parseReadOnlyCommand("date -u +%Y"), { command: "date", args: ["-u", "+%Y"] });
  assert.deepEqual(parseReadOnlyCommand("tail -n 20 /home/log"), { command: "tail", args: ["-n", "20", "/home/log"] });
  assert.deepEqual(parseReadOnlyCommand("logcat -d -s LULU"), { command: "logcat", args: ["-d", "-s", "LULU"] });
});

test("read-only shell executes one allowlisted command and reports its output", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "lulu-read-only-"));
  writeFileSync(join(workspace, "note.txt"), "hello\n");
  try {
    const tool = createReadOnlyShellTool({ workspaceRoot: workspace, isStopped: () => false });
    const result = await tool.execute("call-1", { command: "cat note.txt" });
    const parsed = JSON.parse(result.content.find((item: { type: string }) => item.type === "text")!.text);
    assert.equal(parsed.exitCode, 0);
    assert.equal(parsed.stdout, "hello\n");
    assert.equal(parsed.stderr, "");
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});
