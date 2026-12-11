import { VoiceTaskCoordinator } from "../../business/voice/index.js";
import { wait } from "../helpers/async.js";
import { check } from "../helpers/voice-async.js";

export async function verifyVoiceTaskCoordinatorFailures() {
  // 4. Coordinator: foreground contention, cancellation, and asynchronous failures.
  let externalBusy = true;
  const edgeNotices: string[] = [];
  const edgeNotes: string[] = [];
  let edgeMode: "hang" | "fast_fail" | "slow_fail" = "hang";
  let rejectSlowFail!: (err: Error) => void;
  const edgeCoordinator = new VoiceTaskCoordinator({
    defaultLanguage: () => "zh-CN",
    isExternalBusy: () => externalBusy,
    runTask: async () => {
      if (edgeMode === "fast_fail") {
        await wait(10);
        throw new Error("disk full");
      }
      if (edgeMode === "slow_fail") {
        return new Promise((_, reject) => {
          rejectSlowFail = reject;
        });
      }
      return new Promise(() => {});
    },
    cancelRunningTask: async () => true,
    onNotice: (n) => edgeNotices.push(n.spokenText),
    onContextNote: (note) => edgeNotes.push(note),
  });

  // 4a. External foreground task busy returns busy without polluting context notes or latestTask.
  const extBusyRes = await edgeCoordinator.submit("语音插队任务");
  check(
    extBusyRes.status === "busy" &&
      edgeCoordinator.inspect() === null &&
      edgeNotes.length === 0,
    "external foreground busy polluted coordinator state or context notes",
  );

  // 4b. Cancelling an accepted submission leaves no active work.
  externalBusy = false;
  edgeMode = "hang";
  const pendingFastSubmit = edgeCoordinator.submit("卡住的任务");
  await wait(15);
  const fastCancel = await edgeCoordinator.cancel();
  const fastSubmitResult = await pendingFastSubmit;
  check(
    fastCancel.cancelled === true &&
      fastSubmitResult.status === "running_in_background" &&
      !edgeCoordinator.hasActiveTask,
    "confirmed cancellation left accepted work active",
  );

  // 4c. Both short and long failures deliver one notice and a context receipt.
  edgeMode = "fast_fail";
  const fastFailRes = await edgeCoordinator.submit("快失败任务");
  check(fastFailRes.status === "running_in_background", "short work did not acknowledge");
  await wait(25);
  check(edgeNotices.length === 1 && edgeNotes.some((n) => n.includes("disk full")),
    "short failure did not deliver its notice and receipt");
  edgeMode = "slow_fail";
  const slowFailSubmit = await edgeCoordinator.submit("慢失败后台任务");
  check(slowFailSubmit.status === "running_in_background", "long work did not acknowledge");
  await wait(0);
  rejectSlowFail(new Error("compilation failed"));
  await wait(20);
  check(
    Number(edgeNotices.length) === 2 &&
      edgeNotices[1].includes("没能做完") &&
      edgeNotes.some((n) => n.includes("failed") && n.includes("compilation failed")),
    "promoted background task failure did not emit failure notice and receipt",
  );

}
