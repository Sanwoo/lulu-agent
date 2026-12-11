import type { StartupSnapshot } from "../shared/protocol";
import type { ClientEvent } from "../shared/protocol";
import { applyPluginOutput } from "../shared/plugin-output";

/** 非副作用连接事件到启动快照的纯投影。 */
export function applyEvent(snapshot: StartupSnapshot, event: Exclude<ClientEvent, { type: "tasks.activity" | "voice.level" | "notice" | "oauth.authorization" }>): StartupSnapshot {
  switch (event.type) {
    case "face": return { ...snapshot, face: event.state };
    case "face.recipe": {
      const faceRecipes = { ...snapshot.faceRecipes };
      if (event.recipe) faceRecipes[event.id] = event.recipe;
      else delete faceRecipes[event.id];
      return { ...snapshot, faceRecipes };
    }
    case "agent.state": return { ...snapshot, foregroundTask: event.state };
    case "agent.shell": return { ...snapshot, foregroundTask: { ...snapshot.foregroundTask, shell: event.preview } };
    case "models.catalog": return { ...snapshot, models: event.catalog };
    case "models.authorization": return { ...snapshot, modelAuthorization: event.authorization };
    case "voice.state": return { ...snapshot, voice: event.view };
    case "preferences.changed": return { ...snapshot, preferences: event.preferences };
    case "schedule.state": return { ...snapshot, schedule: event.view };
    case "home.state": return { ...snapshot, home: event.view };
    case "plugin.event": {
      const plugin = event.event;
      switch (plugin.type) {
        case "state_changed": return { ...snapshot, plugins: snapshot.plugins.map(item => item.id === plugin.pluginId ? plugin.snapshot : item) };
        case "stage_changed": {
          const ownerSnapshot = plugin.snapshot;
          return {
            ...snapshot,
            plugins: ownerSnapshot
              ? snapshot.plugins.map(item => item.id === plugin.pluginId ? ownerSnapshot : item)
              : snapshot.plugins,
            stage: plugin.pluginId && plugin.presentation
              ? { pluginId: plugin.pluginId, revision: plugin.revision ?? 0, presentation: plugin.presentation } : null,
          };
        }
        case "resumable_changed": return { ...snapshot, resumableStage: plugin.resumable };
        case "execution_output":
        case "execution_finished": return { ...snapshot, pluginOutput: { ...snapshot.pluginOutput,
          [plugin.pluginId]: applyPluginOutput(snapshot.pluginOutput[plugin.pluginId], plugin) } };
        default: return snapshot;
      }
    }
  }
}
