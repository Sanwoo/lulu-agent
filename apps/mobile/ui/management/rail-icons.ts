/**
 * 管理页七个入口的线性图标。
 *
 * 竖轨压到 52px 后没有文字空间，每个入口只剩图标。全部用 24×24 的逻辑坐标绘制，
 * 笔画统一 1.6，端点圆头——和主页底部输入槽的图标是同一套画法，不引入图标字体
 * 或 SVG 资源依赖。
 *
 * 图标语义必须和原来的文字标签一一对上，否则去掉文字后就只剩一堆抽象形状。
 * 对应关系写在 `RAIL_ICONS` 里，`ManagementShell` 按 space 取用。
 */

import type { ManagementSpace } from "./ManagementShell";

export const RAIL_ICON_PATHS: Record<ManagementSpace, string[]> = {
  // 模型：四宫格，代表可选的服务商集合。
  models: ["M5 5H10V10H5Z", "M14 5H19V10H14Z", "M5 14H10V19H5Z", "M14 14H19V19H14Z"],
  // 语音：声波柱，和主页 LIVE 按钮同一形状语言。
  voice: ["M6 10V14", "M10 7V17", "M14 9V15", "M18 11V13"],
  // 家居：屋顶 + 门。
  home: ["M4 11L12 4L20 11", "M6.5 10V19H17.5V10"],
  // 任务：带项目符号的列表。
  tasks: ["M5 7H6.5", "M9 7H19", "M5 12H6.5", "M9 12H19", "M5 17H6.5", "M9 17H19"],
  // 定时：时钟。
  schedules: ["M12 4A8 8 0 1 0 12 20A8 8 0 1 0 12 4Z", "M12 8V12L15 14"],
  // 插件：插头。
  plugins: ["M8 9H16V14A4 4 0 0 1 12 18A4 4 0 0 1 8 14Z", "M10 9V5", "M14 9V5"],
  // 设置：三条滑杆 + 三个旋钮。齿轮在 24px 下画成「同心圆 + 刻度」会读成准星，
  // 滑杆没有这个歧义，笔画也少。
  settings: ["M4 7H20", "M4 12H20", "M4 17H20", "M9 5V9", "M15 10V14", "M8 15V19"],
};

/** 图标框尺寸。热区由外层的 44×44 Pressable 撑开，这里只决定笔画范围。 */
export const RAIL_ICON_SIZE = 24;
