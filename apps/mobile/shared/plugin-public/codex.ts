// 0.171.0 is the latest stable release verified to resolve only the legacy catalog.
export const lastLegacyCloudCliVersion = "0.171.0";

export interface CodexCloudEnvironment {
  id: string;
  name: string;
  scope: "user" | "workspace" | "legacy";
}

export interface CodexPluginState {
  cliVersion?: string;
  latestCliVersion?: string;
  cliUpdateAvailable?: boolean;
  // 发行包不内置 CLI。checking 只在插件激活探测期间出现，避免冷启动误显示「未安装」。
  installState?: "checking" | "absent" | "installing" | "installed";
  currentCloudSubmitUnsupported?: boolean;
  cloudEnvironments?: CodexCloudEnvironment[];
  environment: string;
  branch: string;
}

export type CodexPluginCommand =
  | { readonly type: "save_cloud_defaults"; readonly environment: string; readonly branch: string }
  | { readonly type: "check_cli_update" }
  // 发行包不内置 CLI：首次安装使用锁定版本，`install_cli_update` 只负责升级到 npm 最新稳定版。
  | { readonly type: "install_cli" }
  | { readonly type: "install_cli_update" }
  | { readonly type: "load_cloud_environments" };
