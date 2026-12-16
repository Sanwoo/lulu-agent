import { useEffect, useState } from "react";
import { Linking } from "react-native";
import {
  attachBusinessClient,
  describeHostError,
  type BusinessClient,
} from "./client";
import { applyEvent } from "./client-events";
import { publishVoiceLevel } from "./voice-level";
import type { StartupSnapshot } from "../shared/protocol";
import {
  clearDynamicFaceRecipe,
  registerDynamicFaceRecipe,
  type PluginFaceExpressionId,
} from "./face/face-recipes";

export type Startup =
  | { phase: "loading" }
  | { phase: "ready"; client: BusinessClient; snapshot: StartupSnapshot }
  | { phase: "failed"; error: string };

/** 建立业务连接并持续消费客户端事件；重试由 `attempt` 触发。 */
export function useStartupConnection(
  attempt: number,
  showNotice: (message: string) => void,
  onCleanup: () => void,
) {
  const [state, setState] = useState<Startup>({ phase: "loading" });
  const [activity, setActivity] = useState(0);
  useEffect(() => {
    const lifetime = new AbortController();
    const recipes = new Set<PluginFaceExpressionId>();
    let mounted: BusinessClient | undefined;
    function applyRecipe(id: PluginFaceExpressionId, recipe: Record<string, unknown> | null) {
      if (recipe) {
        registerDynamicFaceRecipe(id, recipe);
        recipes.add(id);
      } else {
        clearDynamicFaceRecipe(id);
        recipes.delete(id);
      }
    }
    async function connect() {
      const client = await attachBusinessClient(lifetime.signal);
      if (!client) return;
      if (lifetime.signal.aborted) {
        await client.detach();
        return;
      }
      mounted = client;
      for (const [id, recipe] of Object.entries(client.snapshot.faceRecipes)) {
        if (recipe) applyRecipe(id as PluginFaceExpressionId, recipe);
      }
      setState({ phase: "ready", client, snapshot: client.snapshot });
      while (!lifetime.signal.aborted) {
        const event = await client.nextEvent();
        if (lifetime.signal.aborted || event === null) break;
        if (event.type === "face.recipe") applyRecipe(event.id, event.recipe);
        if (event.type === "voice.level") {
          publishVoiceLevel(event.level);
          continue;
        }
        if (event.type === "voice.state"
          && event.view.state.phase !== "connecting"
          && event.view.state.phase !== "listening"
          && event.view.state.phase !== "speaking") publishVoiceLevel(0);
        if (event.type === "plugin.event" && event.event.type === "auth_challenge") {
          const challenge = event.event;
          void client.pluginSnapshots().then(snapshots => {
            const plugin = snapshots.find(item => item.id === challenge.pluginId);
            if (!lifetime.signal.aborted && !client.pluginLoginCancelled(challenge.sessionId) && plugin?.enabled && plugin.auth?.state === "authorizing"
                && plugin.auth.sessionId === challenge.sessionId && plugin.auth.url === challenge.url) return Linking.openURL(challenge.url);
          }).catch(error => {
            if (!lifetime.signal.aborted) showNotice(describeHostError(error));
          });
        }
        if (event.type === "tasks.activity") {
          setActivity(value => value + 1);
          // 主页右半屏的「上次」读的是任务历史第一条，所以历史一有变化就把第一页换新。
          // 放在这里而不是 HomeConversation 里，是为了让「快照是唯一数据源」这条边界不变。
          if (event.historyChanged) {
            void client.taskPage(0).then(page => {
              if (lifetime.signal.aborted) return;
              setState(current => current.phase === "ready" && current.client === client
                ? { ...current, snapshot: { ...current.snapshot, tasks: page } } : current);
            }).catch(error => console.error(describeHostError(error)));
          }
        }
        else if (event.type === "notice") showNotice(event.message);
        else if (event.type === "oauth.authorization") {
          // MCP 首次登录在系统浏览器完成，授权完成后由 deep link 送回回调地址。
          void Linking.openURL(event.url).catch(error => {
            if (!lifetime.signal.aborted) showNotice(describeHostError(error));
          });
        }
        else {
          setState(current => {
            if (current.phase !== "ready" || current.client !== client) return current;
            return { ...current, snapshot: applyEvent(current.snapshot, event) };
          });
        }
      }
    }
    void connect().catch(error => {
      if (!lifetime.signal.aborted) setState({ phase: "failed", error: describeHostError(error) });
      else console.error(describeHostError(error));
    });
    return () => {
      lifetime.abort();
      for (const id of recipes) clearDynamicFaceRecipe(id);
      onCleanup();
      void mounted?.detach().catch(error => console.error(describeHostError(error)));
    };
  }, [attempt, showNotice, onCleanup]);
  return { state, setState, activity };
}
