import type { AppLocale } from "../../../shared/i18n/messages";
import { useEffect, useRef, useState, type RefObject } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import type { ForegroundTaskView, StartupSnapshot, TaskDetails } from "../../../shared/protocol";
import { describeHostError, type BusinessClient } from "../../client";
import { MarkdownReply } from "../../home/MarkdownReply";
import { Action, PageHeader, type SpaceTheme } from "../controls";
import { TABULAR_NUMBERS, TEXT } from "../../font";
import { TaskActivity, TaskReceipts, TaskValue, taskTitle } from "./TaskActivity";
import { formatMessage } from "../../../shared/i18n/messages";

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
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const foreground = token("foreground");
  const muted = token("muted-foreground");
  const border = token("border");
  const target = selected ?? (wide ? page.items[0]?.id : undefined);
  useEffect(() => {
    if (focusTask) { setSelected(focusTask.id); setTab("overview"); setError(""); }
  }, [focusTask]);

  useEffect(() => {
    if (!visible) return;
    const operation = ++pageRequest.current;
    void client.taskPage(offset).then(result => {
      if (operation === pageRequest.current) setPage(result);
    }, failure => { if (operation === pageRequest.current) setError(describeHostError(failure)); });
    return () => { ++pageRequest.current; };
  }, [client, offset, visible, change, refresh]);

  useEffect(() => {
    if (!visible || !target) return;
    let active = true;
    void client.taskDetails(target).then(result => {
      if (active) setDetails(result);
    }, failure => { if (active) setError(describeHostError(failure)); });
    return () => { active = false; };
  }, [client, target, visible, change, refresh]);

  const detail = details?.id === target ? details : undefined;
  const result = detail && "result" in detail ? detail.result : undefined;
  const directTool = detail && "voiceToolCall" in detail ? detail.voiceToolCall : undefined;
  const shellBase = live.shell;
  const sameShellTask = shellBase?.taskId === detail?.id;
  const shellAlreadyRecorded = result?.executions?.some(execution => execution.callId === shellBase?.callId);
  const shell = shellBase && sameShellTask && !shellAlreadyRecorded ? shellBase : undefined;
  const theme = { token, labels, translate };
  const detailsVisible = !!target;
  const empty = !page.items.length;
  const section = [styles.section, !wide && styles.compactSection];
  const detailTitle = detail ? (
    <Text selectable accessibilityRole="header" numberOfLines={1} style={[styles.header, !wide && styles.compactTitle, { color: foreground }]}>
      {taskTitle(detail, theme)}
    </Text>
  ) : null;

  useEffect(() => {
    if (!visible || wide || !detailsVisible) return;
    nestedBackRef.current = () => setSelected(undefined);
    return () => { nestedBackRef.current = undefined; };
  }, [detailsVisible, nestedBackRef, visible, wide]);

  function newConversation() {
    setError("");
    void client.newConversation().then(onNewConversation, failure => setError(describeHostError(failure)));
  }

  function turnPage(next: number) {
    ++pageRequest.current;
    setError("");
    setSelected(undefined);
    setTab("overview");
    setOffset(next);
  }

  return (
    <View style={styles.space}>
      <PageHeader title={labels.tasks} meta="Tasks" token={token} right={<>
        {empty ? null : <Action token={token} label={labels.newConversation} primary disabled={live.pending} onPress={newConversation} />}
        <Action token={token} label={labels.refresh} onPress={() => { setError(""); setRefresh(value => value + 1); }} />
      </>} />
      {error ? <Text selectable accessibilityLiveRegion="polite" style={{ color: foreground }}>{error}</Text> : null}
      {empty ? (
        <ScrollView testID="task-list" style={styles.emptyList} contentContainerStyle={styles.emptyState}>
          <Text style={[styles.emptyTitle, { color: muted }]}>{labels.noTaskHistoryYet}</Text>
          <View style={styles.emptyAction}>
            <Action token={token} label={labels.newConversation} primary disabled={live.pending} onPress={newConversation} />
          </View>
          {offset > 0 ? <View style={styles.emptyAction}>
            <Action token={token} label={labels.previous} onPress={() => turnPage(Math.max(0, offset - 10))} />
          </View> : null}
        </ScrollView>
      ) : <View style={styles.columns}>
        <ScrollView testID="task-list" style={[styles.list, wide && [styles.listDivider, { borderColor: border }], !wide && detailsVisible && styles.hidden]} contentContainerStyle={styles.content}>
          {page.items.map(item => (
            <Pressable key={item.id} testID={`task-record-${item.id}`} accessibilityRole="button" accessibilityState={{ selected: target === item.id }}
              onPress={() => { setSelected(item.id); setTab("overview"); setError(""); }}
              style={[styles.record, { borderColor: target === item.id ? token("accent-warm") : border, backgroundColor: token(target === item.id ? "secondary" : "transparent") }]}>
              <Text numberOfLines={2} style={{ color: foreground, fontWeight: "500" }}>{taskTitle(item, theme)}</Text>
              <Text style={[{ color: muted }, TABULAR_NUMBERS]}>{stateLabel(item.state, labels)} · {new Date(item.updatedAt).toLocaleString(language)}</Text>
            </Pressable>
          ))}
          {page.total > 10 ? <View style={styles.actions}>
            <Action token={token} testID="task-previous-page" label={labels.previous} disabled={offset === 0} onPress={() => turnPage(Math.max(0, offset - 10))} />
            <Action token={token} testID="task-next-page" label={labels.next} disabled={offset + 10 >= page.total} onPress={() => turnPage(offset + 10)} />
          </View> : null}
        </ScrollView>
        {wide || detailsVisible ? (
          <View style={[styles.inspector, wide && [styles.inspectorDivider, { borderColor: border }], !wide && styles.compactInspector]}>
            {wide ? detailTitle : (
              <View style={styles.compactHeader}>
                <Action token={token} testID="task-back-list" label={labels.backToTaskList} onPress={() => setSelected(undefined)} />
                {detailTitle}
              </View>
            )}
            {detail ? (
              <>
                <View style={[styles.actions, !wide && styles.compactTabs]}>
                  <Action token={token} testID="task-tab-overview" label={labels.taskOverview} selected={tab === "overview"} onPress={() => setTab("overview")} />
                  <Action token={token} testID="task-tab-activity" label={labels.taskExecution} selected={tab === "execution"} onPress={() => setTab("execution")} />
                  <Action token={token} testID="task-tab-receipts" label={labels.taskReceipts} selected={tab === "receipts"} onPress={() => setTab("receipts")} />
                </View>
                <ScrollView testID="task-overview-content" key={`overview-${detail.id}`} style={[styles.tab, tab !== "overview" && styles.hidden]} contentContainerStyle={section}>
                  <Text style={{ color: muted }}>{stateLabel(detail.state, labels)}</Text>
                  {detail.error ? <TaskValue token={token} title={labels.traceError} value={translate(detail.error)} /> : null}
                  {result?.answer ? <View style={styles.answer}>
                    <Text accessibilityRole="header" style={{ color: foreground, fontWeight: "500" }}>{labels.taskAnswer}</Text>
                    <MarkdownReply token={token} reply={result.answer} onError={failure => setError(describeHostError(failure, translate))} />
                  </View> :
                    !detail.error && !directTool ? <Text style={{ color: muted }}>{labels.taskNoAnswer}</Text> : null}
                  <TaskValue token={token} title={directTool ? labels.traceInput : labels.taskRequest} value={directTool ? directTool.input : detail.prompt} />
                  <Text selectable style={[{ color: muted }, TABULAR_NUMBERS]}>{translate(formatMessage("taskUpdatedAt", { time: new Date(detail.updatedAt).toLocaleString(language) }))}</Text>
                  <Text selectable style={{ color: muted }}>{translate(formatMessage("taskIdentifier", { id: detail.id }))}</Text>
                </ScrollView>
                <ScrollView testID="task-activity-content" key={`execution-${detail.id}`} style={[styles.tab, tab !== "execution" && styles.hidden]} contentContainerStyle={section}>
                  <TaskActivity {...theme} detail={detail} shell={tab === "execution" ? shell : undefined} language={language} />
                </ScrollView>
                <ScrollView testID="task-receipts-content" key={`receipts-${detail.id}`} style={[styles.tab, tab !== "receipts" && styles.hidden]} contentContainerStyle={section}>
                  <TaskReceipts {...theme} detail={detail} />
                </ScrollView>
              </>
            ) : <Text style={{ color: muted }}>{labels.selectATaskToInspectItsSteps}</Text>}
          </View>
        ) : null}
      </View>}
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
  header: { ...TEXT.sectionTitle, flexShrink: 1 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  columns: { flex: 1, flexDirection: "row" },
  list: { flexBasis: 0, flexGrow: 4, minWidth: 0 },
  listDivider: { borderRightWidth: StyleSheet.hairlineWidth, paddingRight: 20 },
  content: { gap: 8, paddingBottom: 12 },
  emptyList: { flex: 1 },
  emptyState: { flexGrow: 1, justifyContent: "center", alignItems: "center", gap: 12, paddingBottom: 24 },
  emptyAction: { alignSelf: "center" },
  emptyTitle: { ...TEXT.body, textAlign: "center" },
  inspector: { flex: 8, minWidth: 0, gap: 12 },
  inspectorDivider: { paddingLeft: 20 },
  compactInspector: { gap: 0, padding: 0 },
  compactHeader: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12 },
  compactTitle: { flex: 1 },
  compactTabs: { paddingHorizontal: 12 },
  tab: { flex: 1 },
  section: { gap: 12, paddingBottom: 8 },
  compactSection: { padding: 12 },
  answer: { gap: 8 },
  hidden: { display: "none" },
  record: { minHeight: 52, borderBottomWidth: StyleSheet.hairlineWidth, paddingHorizontal: 12, paddingVertical: 8, gap: 4 },
});
