import type { UserActionRef } from "@lulu/contracts";

/** 同步 key-value 凭据存储；具体实现负责安全存取，业务层只处理字符串内容。 */
export interface Vault {
  get(key: string): string;
  set(key: string, value: string): void;
  remove(key: string): void;
}

/** 所有有副作用的 UI 操作都要经过当前页面生命周期与新鲜度校验。 */
export type UiActionGuard = (action: UserActionRef) => void;
