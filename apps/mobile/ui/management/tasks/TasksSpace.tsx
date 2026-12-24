import type { AppLocale } from "../../../shared/i18n/messages";
import { useEffect, useRef, useState, type RefObject } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import type { ForegroundTaskView, StartupSnapshot, TaskDetails } from "../../../shared/protocol";
import { presentFailure, type BusinessClient, type FailurePresentation } from "../../client";
import { MarkdownReply } from "../../home/MarkdownReply";
import { Action, FailureLine, IndexCaption, NavRow, PageHeader, Workbench, type SpaceTheme } from "../controls";
import { TABULAR_NUMBERS, TEXT } from "../../font";
import { TaskActivity, TaskReceipts, TaskValue, taskTitle } from "./TaskActivity";
import { createTranslator, formatMessage } from "../../../shared/i18n/messages";

export function TasksSpace({ client, initial, live, visible, wide, token, labels, translate, language, change, onNewConversation, nestedBackRef, focusTask }: SpaceTheme & {
  client: BusinessClient;
  initial: StartupSnapshot["tasks"];
  live: ForegroundTaskView;
  visible: boolean;
  wide: boolean;
  language: AppLocale;
  change: number;
  onNewConversation: () => void;
  nestedBackRef: RefObject<(() => void) | undefined>;
  focusTask?: { id: string };
}) {
  const [page, setPage] = useState(initial);
  const [offset, setOffset] = useState(initial.offset);
  const pageRequest = useRef(0);
  const [selected, setSelected] = useState<string>();
  const [details, setDetails] = useState<TaskDetails>();
  const [tab, setTab] = useState<"overview" | "execution" | "receipts">("overview");
  const [failure, setFailure] = useState<FailurePresentation>();
  const [refresh, setRefresh] = useState(0);
  const foreground = token("foreground");
  const muted = token("muted-foreground");
  const t = createTranslator(translate);
  const empty = !page.items.length;
  const target = empty ? undefined : selected ?? (wide ? page.items[0]?.id : undefined);
  useEffect(() => {
    if (focusTask) { setSelected(focusTask.id); setTab("overview"); setFailure(undefined); }
  }, [focusTask]);

  useEffect(() => {
    if (!visible) return;
    const operation = ++pageRequest.current;
    void client.taskPage(offset).then(result => {
      if (operation === pageRequest.current) setPage(result);
    }, error => { if (operation === pageRequest.current) setFailure(presentFailure(error, translate)); });
    return () => { ++pageRequest.current; };
  }, [client, offset, translate, visible, change, refresh]);

  useEffect(() => {
    if (!visible || !target) return;
    let active = true;
    void client.taskDetails(target).then(result => {
      if (active) setDetails(result);
    }, error => { if (active) setFailure(presentFailure(error, translate)); });
    return () => { active = false; };
  }, [client, target, translate, visible, change, refresh]);

  const detail = details?.id === target ? details : undefined;
  const result = detail && "result" in detail ? detail.result : undefined;
  const directTool = detail && "voiceToolCall" in detail ? detail.voiceToolCall : undefined;
  const shellBase = live.shell;
  const sameShellTask = shellBase?.taskId === detail?.id;
  const shellAlreadyRecorded = result?.executions?.some(execution => execution.callId === shellBase?.callId);
  const shell = shellBase && sameShellTask && !shellAlreadyRecorded ? shellBase : undefined;
  const theme = { token, labels, translate };
  const detailsVisible = !!target;
  const narrowDetail = !wide && detailsVisible;
  const titleText = detail ? taskTitle(detail, theme) : labels.tasks;

  useEffect(() => {
    if (!visible || wide || !detailsVisible) return;
    nestedBackRef.current = () => setSelected(undefined);
    return () => { nestedBackRef.current = undefined; };
  }, [detailsVisible, nestedBackRef, visible, wide]);

  function newConversation() {
    setFailure(undefined);
    void client.newConversation().then(onNewConversation, error => setFailure(presentFailure(error, translate)));
  }

  function turnPage(next: number) {
    ++pageRequest.current;
    setFailure(undefined);
    setSelected(undefined);
    setTab("overview");
    setOffset(next);
  }

  const header = narrowDetail ? null : <PageHeader title={labels.tasks} meta="Tasks" token={token} right={<>
    {empty ? null : <Action token={token} label={labels.newConversation} primary disabled={live.pending} onPress={newConversation} />}
    <Action token={token} label={labels.refresh} onPress={() => { setFailure(undefined); setRefresh(value => value + 1); }} />
  </>} />;

  if (empty) return (
    <View style={styles.space}>
      {header}
      <FailureLine token={token} failure={failure} testID="task-error" t={t} />
      <ScrollView testID="task-list" style={styles.emptyList} contentContainerStyle={styles.emptyState}>
        <Text style={[styles.emptyTitle, { color: muted }]}>{labels.noTaskHistoryYet}</Text>
        <View style={styles.emptyAction}>
          <Action token={token} label={labels.newConversation} primary disabled={live.pending} onPress={newConversation} />
        </View>
        {offset > 0 ? <View style={styles.emptyAction}>
          <Action token={token} label={labels.previous} onPress={() => turnPage(Math.max(0, offset - 10))} />
        </View> : null}
      </ScrollView>
    </View>
  );

  const index = <>
    <IndexCaption token={token}>{t("taskHistory")}</IndexCaption>
    <View style={styles.nav}>
      {page.items.map(item => (
        <NavRow key={item.id} token={token} testID={`task-record-${item.id}`} title={taskTitle(item, theme)}
          meta={`${stateLabel(item.state, labels)} · ${new Date(item.updatedAt).toLocaleString(language)}`}
          selected={target === item.id}
          onPress={() => { setSelected(item.id); setTab("overview"); setFailure(undefined); }} />
      ))}
    </View>
    {page.total > 10 ? <View style={styles.actions}>
      <Action token={token} testID="task-previous-page" label={labels.previous} disabled={offset === 0} onPress={() => turnPage(Math.max(0, offset - 10))} />
      <Action token={token} testID="task-next-page" label={labels.next} disabled={offset + 10 >= page.total} onPress={() => turnPage(offset + 10)} />
    </View> : null}
  </>;

  const detailContent = detail ? <>
    {wide ? <Text selectable accessibilityRole="header" numberOfLines={2} style={[styles.header, { color: foreground }]}>{titleText}</Text> : null}
    <View style={styles.actions}>
      <Action token={token} testID="task-tab-overview" label={labels.taskOverview} selected={tab === "overview"} onPress={() => setTab("overview")} />
      <Action token={token} testID="task-tab-activity" label={labels.taskExecution} selected={tab === "execution"} onPress={() => setTab("execution")} />
      <Action token={token} testID="task-tab-receipts" label={labels.taskReceipts} selected={tab === "receipts"} onPress={() => setTab("receipts")} />
    </View>
    <View testID="task-overview-content" key={`overview-${detail.id}`} style={[styles.section, tab !== "overview" && styles.hidden]}>
      <Text style={{ color: muted }}>{stateLabel(detail.state, labels)}</Text>
      {detail.error ? <TaskValue token={token} title={labels.traceError} value={translate(detail.error)} /> : null}
      {result?.answer ? <View style={styles.answer}>
        <Text accessibilityRole="header" style={{ color: foreground, fontWeight: "500" }}>{labels.taskAnswer}</Text>
        <MarkdownReply token={token} reply={result.answer} onError={error => setFailure(presentFailure(error, translate))} />
      </View> :
        !detail.error && !directTool ? <Text style={{ color: muted }}>{labels.taskNoAnswer}</Text> : null}
      <TaskValue token={token} title={directTool ? labels.traceInput : labels.taskRequest} value={directTool ? directTool.input : detail.prompt} />
      <Text selectable style={[{ color: muted }, TABULAR_NUMBERS]}>{translate(formatMessage("taskUpdatedAt", { time: new Date(detail.updatedAt).toLocaleString(language) }))}</Text>
      <Text selectable style={{ color: muted }}>{translate(formatMessage("taskIdentifier", { id: detail.id }))}</Text>
    </View>
    <View testID="task-activity-content" key={`execution-${detail.id}`} style={[styles.section, tab !== "execution" && styles.hidden]}>
      <TaskActivity {...theme} detail={detail} shell={tab === "execution" ? shell : undefined} language={language} />
    </View>
    <View testID="task-receipts-content" key={`receipts-${detail.id}`} style={[styles.section, tab !== "receipts" && styles.hidden]}>
      <TaskReceipts {...theme} detail={detail} />
    </View>
  </> : <Text style={{ color: muted }}>{labels.selectATaskToInspectItsSteps}</Text>;

  return (
    <View style={styles.space}>
      {header}
      <FailureLine token={token} failure={failure} testID="task-error" t={t} />
      <Workbench wide={wide} token={token} active={narrowDetail}
        indexTestID="task-list" indexScrollKey={`tasks-list:${offset}`} detailScrollKey={target ?? "tasks-none"}
        index={index} detail={detailContent}
        onBack={() => setSelected(undefined)} backLabel={labels.tasks} backTestID="task-back-list"
        drillTitle={titleText} />
    </View>
  );
}

function stateLabel(state: string, labels: SpaceTheme["labels"]): string {
  switch (state) {
    case "queued": return labels.queued;
    case "running": return labels.running;
    case "awaiting_approval": return labels.awaitingApproval;
    case "awaiting_input": return labels.awaitingYourAnswer;
    case "cancelling": return labels.stopping;
    case "succeeded": return labels.completed;
    case "answered": return labels.answered;
    case "cancelled": return labels.stopped;
    case "failed": return labels.taskFailed;
    case "needs_selection": return labels.taskNeedsSelection;
    default: return labels.resultUnverified;
  }
}

const styles = StyleSheet.create({
  space: { flex: 1, gap: 12 },
  nav: { gap: 2 },
  header: { ...TEXT.sectionTitle, flexShrink: 1 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  emptyList: { flex: 1 },
  emptyState: { flexGrow: 1, justifyContent: "center", alignItems: "center", gap: 12, paddingBottom: 24 },
  emptyAction: { alignSelf: "center" },
  emptyTitle: { ...TEXT.body, textAlign: "center" },
  section: { gap: 12, paddingBottom: 8 },
  answer: { gap: 8 },
  hidden: { display: "none" },
});
