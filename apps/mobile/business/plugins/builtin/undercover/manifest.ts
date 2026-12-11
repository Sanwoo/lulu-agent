import {
  HOST_PLUGIN_API_VERSION,
  type PluginManifest,
} from "../../../../shared/plugin-api/index.js";
import { UNDERCOVER_PLUGIN_ID } from "../../../../shared/plugin-public/undercover.js";

export const undercoverManifest: PluginManifest = {
  id: UNDERCOVER_PLUGIN_ID,
  version: "1.0.0",
  minHostApiVersion: HOST_PLUGIN_API_VERSION,
  category: "games_social",
  icon: "gamepad",
  name: {
    "zh-CN": "谁是卧底主持人",
    "en-US": "Undercover Host",
  },
  summary: {
    "zh-CN": "4–12 人线下聚会谁是卧底：本机按住防窥看词或扫码分发到各自手机，支持发言计时、投票结算、卧底/白板阵营与再来一局。",
    "en-US": "Offline 4–12 player Undercover host with on-device hold-to-reveal words or per-phone LAN dealing, speech timer, vote tally, undercover/blank camps and instant rematch.",
  },
  author: {
    name: "Lulu",
    verified: true,
  },
  permissions: [
    "face.control",
    "face.register",
    "ai.proactive",
    "stage.ui",
    "network.lan_room",
  ],
  activation: "on_demand",
};
