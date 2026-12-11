/** 舞台控件的矢量路径与波形比例。 */
export const chatPath = "M7 4.5H17Q20.5 4.5 20.5 8V14.5Q20.5 18 17 18H10L5 21V17.5Q3.5 16.5 3.5 14.5V8Q3.5 4.5 7 4.5Z M8 10H16 M8 13.5H13.5";
export const exitPath = "M7.5 7.5L16.5 16.5 M16.5 7.5L7.5 16.5";
export const gearPath = `M${Array.from({ length: 32 }, (_, index) => {
  const angle = index * Math.PI / 16 - Math.PI / 2;
  const radius = index % 4 === 1 || index % 4 === 2 ? 10 : 7.7;
  return `${12 + Math.cos(angle) * radius} ${12 + Math.sin(angle) * radius}`;
}).join(" L")}Z M15 12 A3 3 0 1 0 9 12 A3 3 0 1 0 15 12`;
export const wakeWaveRatios = [0.34, 0.56, 0.84, 1, 0.78, 0.52, 0.34];
export const arrowPath = "M2 8H14 M9 3L14 8L9 13";
export const stopPath = "M5 5H11V11H5Z";
/** 麦克风：与「发送」箭头区分开，避免右端按钮在不同状态下读成同一个动作。 */
export const micPath = "M8 2.5A2.5 2.5 0 0 0 5.5 5V8A2.5 2.5 0 0 0 10.5 8V5A2.5 2.5 0 0 0 8 2.5Z M3.5 7.5A4.5 4.5 0 0 0 12.5 7.5 M8 12V14";
