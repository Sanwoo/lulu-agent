import { registerRootComponent } from "expo";
import { App } from "../ui/App";

function StageCrashAcceptance() {
  return <App acceptanceStageCrashSlot="StageCanvas" />;
}

registerRootComponent(StageCrashAcceptance);
