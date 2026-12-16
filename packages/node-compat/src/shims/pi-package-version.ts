import { unsupported } from "../host/client.js";
/** `package-manager.js` 只在这两处用 semver 描述包源：
 *  - `parseSource` 用 `valid` / `validRange` 把 `npm:name@range` 拆成 range 与 pinned
 *  - 更新检查用 `gt` / `satisfies` / `maxSatisfying` / `rcompare` 比较已安装版本
 *  App 的扩展来源只有本地路径与内置扩展，更新检查不会执行；但用户在 workspace 的
 *  `.pi/settings.json` 里写了 npm 包源是可能的，那时上游会尝试安装、失败后记一条
 *  install failure warning 并继续。因此前两个必须返回“没有区间”让这条路径照旧走完，
 *  不能让解析阶段抛错把整个会话拖垮。后四个只服务更新检查，真被走到就报出阶段。 */
export const valid = (): null => null;
export const validRange = (): null => null;
function unavailable(): never {
  return unsupported("pi package update checks");
}
export const satisfies = unavailable;
export const maxSatisfying = unavailable;
export const gt = unavailable;
export const rcompare = unavailable;
