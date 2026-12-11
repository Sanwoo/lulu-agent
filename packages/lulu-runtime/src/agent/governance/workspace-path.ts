import fs from "node:fs";
import path from "node:path";

function resolveRealAncestor(targetPath: string): string {
  // 找到最近存在的祖先再拼回缺失后缀，使尚不存在的新文件也能按真实父目录判断。
  let current = targetPath;
  const suffix: string[] = [];
  for (;;) {
    try { fs.lstatSync(current); break; }
    catch (error) {
      if (!["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    suffix.unshift(path.basename(current));
    current = parent;
  }
  const realBase = (fs.realpathSync.native ?? fs.realpathSync)(current);
  return suffix.length > 0 ? path.join(realBase, ...suffix) : realBase;
}

export function resolveWorkspacePath(
  workspaceRoot: string,
  targetPath: string,
): { resolved: string; relative: string; inside: boolean } {
  const root = path.resolve(workspaceRoot);
  const resolved = path.isAbsolute(targetPath) ? targetPath : `${root}/${targetPath}`;
  const lexicalRel = path.relative(root, resolved);
  try {
    // 真实路径检查阻止工作区内符号链接指向外部；词法相对路径只用于展示。
    const realRoot = resolveRealAncestor(root);
    const realTarget = resolveRealAncestor(resolved);
    const realRel = path.relative(realRoot, realTarget);
    const inside = realRel === "" || (!realRel.startsWith("..") && !path.isAbsolute(realRel));
    return { resolved, relative: lexicalRel.startsWith("..") ? realRel : lexicalRel || ".", inside };
  } catch (error) {
    // 无法确认真实父目录时按越界处理，避免把权限错误当作工作区内目标。
    if ((error as NodeJS.ErrnoException).code === "EACCES") return {resolved, relative:lexicalRel, inside:false};
    throw error;
  }
}
