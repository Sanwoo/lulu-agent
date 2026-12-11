import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { AgentTask } from "../executor.js";

export interface TaskPersistence {
  load(): AgentTask[];
  save(task: AgentTask): void;
}

/** One runtime owns task snapshots; Pi sessions have a separate append log. */
export class AgentTaskStore {
  private readonly tasks = new Map<string, AgentTask>();

  constructor(
    private readonly directory: string,
    private readonly persistence?: TaskPersistence,
  ) {
    if (!persistence) fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const tasks = persistence
      ? persistence.load()
      : fs
          .readdirSync(directory)
          .filter((name) => name.endsWith(".json"))
          .map((file) => {
            const task = JSON.parse(
              fs.readFileSync(path.join(directory, file), "utf8"),
            ) as AgentTask;
            this.assertId(task.id);
            if (file !== `${task.id}.json`)
              throw new Error("Invalid task snapshot filename");
            return task;
          });
    for (const task of tasks) {
      this.assertId(task.id);
      // 进程重启后旧执行已失去上下文；未完成任务统一标记 unknown，不能继续显示 running。
      if (
        [
          "queued",
          "running",
          "awaiting_approval",
          "awaiting_input",
          "cancelling",
        ].includes(task.state)
      ) {
        task.state = "unknown";
        task.error =
          "Runtime restarted before execution completed.";
        // 旧审批已随进程消失，保留 interaction 会让 UI 对不存在的等待方作答。
        delete task.interaction;
      }
      this.save(task);
    }
  }

  assertId(id: string): void {
    // taskId 会直接拼入文件名，限制字符集以防路径穿越。
    if (!/^[a-zA-Z0-9_-]{1,100}$/.test(id)) throw new Error("Invalid task id");
  }

  save(task: AgentTask): void {
    this.assertId(task.id);
    if (this.persistence) {
      this.persistence.save(task);
      this.tasks.set(task.id, task);
      return;
    }
    const target = path.join(this.directory, `${task.id}.json`);
    const temp = `${target}.${randomUUID()}.tmp`;
    // 同目录临时文件加 rename 保证读取方只会看到完整 JSON，不会读到崩溃时的半截快照。
    fs.writeFileSync(temp, JSON.stringify(task), { mode: 0o600 });
    fs.renameSync(temp, target);
    this.tasks.set(task.id, task);
  }

  get(id: string): AgentTask | undefined {
    return this.tasks.get(id);
  }
  list(): AgentTask[] {
    return [...this.tasks.values()];
  }
}
