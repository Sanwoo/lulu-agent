import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { resolveWorkspacePath } from "../governance/workspace-path.js";
import type { WorkspaceArtifact } from "./types.js";

const MAX_ARTIFACT_BYTES = 10 * 1024 * 1024;

/**
 * Tracks workspace files touched or produced during a task run, verifying
 * workspace containment, symlink validity, and SHA-256 content digests.
 */
export class WorkspaceArtifactTracker {
  private readonly artifacts = new Map<string, WorkspaceArtifact>();

  constructor(
    private readonly workspaceRoot: string,
    private readonly taskStartMs: number,
  ) {}

  record(absPath: string, onlyIfRecent = false): void {
    let entry: fs.Stats;
    try {
      // 用 lstat 检查链接本身；符号链接先验证可解析，再由真实路径判断是否越界。
      entry = fs.lstatSync(absPath);
    } catch (error) {
      if (
        ["ENOENT", "ENOTDIR", "EACCES"].includes(
          (error as NodeJS.ErrnoException).code ?? "",
        )
      ) {
        return;
      }
      throw error;
    }
    if (entry.isSymbolicLink()) {
      try {
        (fs.realpathSync.native ?? fs.realpathSync)(absPath);
      } catch (error) {
        if (
          ["EACCES", "ENOENT", "ENOTDIR"].includes(
            (error as NodeJS.ErrnoException).code ?? "",
          )
        ) {
          return;
        }
        throw error;
      }
    }
    const { inside, relative } = resolveWorkspacePath(
      this.workspaceRoot,
      absPath,
    );
    // 只记录工作区内的普通文件，目录和特殊文件不能作为可下载产物。
    if (!inside) return;
    const stat = fs.statSync(absPath);
    // 大于 10 MiB 的文件不读入内存，避免一次命令生成的大文件拖垮移动端。
    if (!stat.isFile() || stat.size > MAX_ARTIFACT_BYTES) return;
    // 命令结束后只收纳本任务开始后修改的顶层条目，旧文件不能冒充本次产物。
    if (onlyIfRecent && stat.mtimeMs < this.taskStartMs - 50) return;
    const buf = fs.readFileSync(absPath);
    this.artifacts.set(relative, {
      path: relative,
      // 哈希基于实际工作区文件，便于回执后续校验或去重。
      sha256: createHash("sha256").update(buf).digest("hex"),
      size: buf.byteLength,
    });
  }

  scanRecentTopLevel(): void {
    try {
      for (const entry of fs.readdirSync(this.workspaceRoot)) {
        this.record(path.join(this.workspaceRoot, entry), true);
      }
    } catch {
      // ignore workspace scan errors
    }
  }

  list(): WorkspaceArtifact[] {
    return [...this.artifacts.values()];
  }
}
