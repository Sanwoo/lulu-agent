/**
 * 全局动效时序。
 *
 * 这三处时序共同决定「LULU 动起来的手感」，改风格时通常要一起调：
 * - `BREATH`：眼部呼吸的周期与幅度；
 * - `POSTURE`：姿态切换（站位/缩放/胶囊）的时长与缓动；
 * - `DRAWER`：抽屉回弹的弹簧参数。
 *
 * 散落在组件里时，调一次手感要在三个文件里找字面量，容易只改一处而破坏一致性。
 */

/** 呼吸：一次完整「收—放」的周期（毫秒）与最小缩放。 */
export const BREATH = { durationMs: 3100, minScale: 0.97 } as const;

/** 姿态切换：位移动画时长（毫秒）。 */
export const POSTURE = { durationMs: 260 } as const;

/** 抽屉回弹：弹簧刚度与阻尼。刚度越大回弹越快，阻尼越大越不晃。 */
export const DRAWER = { stiffness: 320, damping: 32, mass: 1 } as const;
