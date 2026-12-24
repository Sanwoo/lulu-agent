/** 管理空间的稳定顺序与共享类型；避免壳组件与子页面互相引用。 */
export const MANAGEMENT_SPACES = ["models", "tasks", "voice", "settings", "schedules", "home", "plugins"] as const;
export type ManagementSpace = (typeof MANAGEMENT_SPACES)[number];
