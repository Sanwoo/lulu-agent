import type { ModalProps } from "react-native";

/** 产品只支持横屏；iOS 的 Modal 必须显式声明支持的朝向。 */
export const LANDSCAPE: ModalProps["supportedOrientations"] = ["landscape"];

/** 需要区分左右横屏的场景（全屏预览、二维码）。 */
export const LANDSCAPE_BOTH: ModalProps["supportedOrientations"] = ["landscape-left", "landscape-right"];
