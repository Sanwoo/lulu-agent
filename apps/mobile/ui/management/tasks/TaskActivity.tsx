import type { AppLocale } from "../../../shared/i18n/messages";
import { memo, useMemo, useState, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { contextMessages, traceError, traceInput, traceOutput, tracePreview, traceRows, traceState, traceText } from "./task-trace-model";
import type { ShellPreview, TaskDetails } from "../../../shared/protocol";
import { failureMessage } from "../../client";
import type { SpaceTheme } from "../controls";
import { RADIUS } from "../../radius";
import { MONO_FONT } from "../../font";
import { formatMessage } from "../../../shared/i18n/messages";

type Observation = TaskDetails["observations"][number];
type Labels = SpaceTheme["labels"];
type Token = SpaceTheme["token"];

const traceTitles: Record<string, keyof Labels> = {
  "voice.session": "traceVoiceSession", "realtime.handshake": "traceConnection", "realtime.user_turn": "traceUserSpeech",
  "realtime.response": "traceVoiceResponse", "realtime.context": "traceVoiceContext", "realtime.tool_call": "traceDelegation",
  "realtime.cancel": "stopping", "realtime.error": "traceError", "agent.run": "traceTask", "agent.context": "traceHistory",
  "llm.chat": "traceGeneration", "agent.approval": "traceApproval", "agent.question": "traceQuestion",
  "voice.notice": "traceNotice", "voice.delivery": "traceDelivery",
};

const traceStates: Record<ReturnType<typeof traceState>, keyof Labels> = {
  active: "traceActive", ended: "traceEnded", error: "traceFailed", cancelled: "stopped", interrupted: "traceInterrupted",
};

function withValues(translate: SpaceTheme["translate"], key: keyof Labels, values: Record<string, unknown>) {
  return translate(formatMessage(key, values));
}

export function taskTitle(item: { id: string; prompt: string; voiceToolName?: string }, { labels, translate }: SpaceTheme) {
  const name = item.voiceToolName;
  if (!name) return item.prompt || item.id;
  const title = name === "control_home_device" ? labels.taskVoiceHomeControl : name === "list_home_devices" ? labels.taskVoiceHomeQuery
    : withValues(translate, "taskVoiceTool", { name });
  return item.prompt ? `${title} · ${item.prompt}` : title;
}

export function TaskValue({ token, title, value, raw, mono }: { token: Token; title: string; value: unknown; raw?: boolean; mono?: boolean }) {
  if (value === undefined) return null;
  return <View style={styles.value}>
    <Text style={{ color: token("muted-foreground"), fontSize: 12 }}>{title}</Text>
    <Text selectable style={[styles.data, { color: token("foreground"), backgroundColor: token("muted") }, (raw || mono) && styles.code]}>
      {raw ? JSON.stringify(value, null, 2) : traceText(value)}
    </Text>
  </View>;
}

function RecordDisclosure({ token, title, summary, status, depth = 0, testID, mono, children }: {
  token: Token; title: string; summary?: string; testID?: string; depth?: number; mono?: boolean;
  status?: { label: string; error: boolean }; children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  return <View style={[styles.record, { borderColor: token("border"), backgroundColor: token("background") }]}>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded }} testID={testID}
      onPress={() => setExpanded(value => !value)}
      style={({ pressed }) => [styles.row, { paddingLeft: 12 + Math.min(depth, 4) * 12, opacity: pressed ? 0.7 : 1 }]}>
      <Text accessible={false} style={{ color: token("muted-foreground") }}>{expanded ? "−" : "+"}</Text>
      <View style={styles.rowContent}>
        <Text numberOfLines={2} style={[{ color: token("foreground"), fontWeight: "500" }, mono && styles.monoTitle]}>{title}</Text>
        {summary ? <Text numberOfLines={3} style={{ color: token("muted-foreground"), fontSize: 12 }}>{summary}</Text> : null}
      </View>
      {status ? <Text style={{ color: token(status.error ? "destructive" : "muted-foreground"), fontSize: 12 }}>{status.label}</Text> : null}
    </Pressable>
    {expanded ? <View style={styles.expanded}>{children}</View> : null}
  </View>;
}

function ObservationDetails({ node, token, labels, translate }: SpaceTheme & { node: Observation }) {
  const messages = contextMessages(traceInput(node));
  const input = traceInput(node) as Record<string, unknown> | undefined;
  const observed = node.attributes["langfuse.observation.metadata.inputKind"] === "observed_transcripts";
  const hosted = node.name === "agent.tool.web_search";
  return <>
    {messages.length ? <View style={styles.section}>
      <Text style={{ color: token("muted-foreground") }}>
        {withValues(translate, observed ? "traceObservedMessages" : "traceInputMessages", { count: messages.length })}
      </Text>
      {messages.map((message, index) => <TaskValue key={index} token={token} title={message.role} value={message.content} />)}
    </View> : <TaskValue token={token} title={labels.traceInput} value={traceInput(node)} />}
    {node.name === "agent.context" ? <>
      <TaskValue token={token} title={labels.traceSystemPrompt} value={input?.systemPrompt} />
      <TaskValue token={token} title={labels.traceCurrentPrompt} value={input?.userPrompt} />
    </> : null}
    {hosted ? <Text style={{ color: token("muted-foreground") }}>{labels.traceHostedSearchDetail}</Text> : null}
    <TaskValue token={token} title={hosted ? labels.traceSearchAction : node.type === "generation" ? labels.traceModelOutput : labels.traceOutput} value={traceOutput(node)} />
    <TaskValue token={token} title={labels.traceError} value={traceError(node)} />
    <TaskValue token={token} title={labels.traceUsage} value={node.attributes["langfuse.observation.usage_details"]} />
    <RecordDisclosure token={token} title={labels.traceRaw}>
      <TaskValue token={token} title={`${node.traceId} / ${node.spanId}`} value={node} raw />
    </RecordDisclosure>
  </>;
}

export const TaskActivity = memo(function TaskActivity({ detail, shell, language, ...theme }: SpaceTheme & {
  detail: TaskDetails; shell?: ShellPreview; language: AppLocale;
}) {
  const { token, labels, translate } = theme;
  const rows = useMemo(() => traceRows(detail.observations), [detail.observations]);
  const rootSpan = detail.trace?.spanId;
  const clock = useMemo(() => new Intl.DateTimeFormat(language, { hour: "2-digit", minute: "2-digit", second: "2-digit" }), [language]);
  const active = ["queued", "running", "awaiting_approval", "awaiting_input", "cancelling"].includes(detail.state);
  return <View style={styles.section} testID="task-trace">
    {shell ? <View style={styles.value}>
      <TaskValue token={token} title={active ? translate(formatMessage("shellLiveOutput")) : labels.taskLastCommandOutput} value={`$ ${shell.command}`} />
      {shell.status ? <Text selectable style={{ color: token("muted-foreground") }}>{translate(shell.status)}</Text> : null}
      {shell.text ? <Text selectable style={[styles.code, { color: token("foreground") }]}>{shell.text}</Text> : null}
    </View> : null}
    <Text accessibilityRole="header" style={{ color: token("foreground"), fontWeight: "500" }}>{labels.traceChain}</Text>
    {rows.length ? rows.map(({ node, depth }) => {
      const key = traceTitles[node.name];
      const title = key ? labels[key] : node.name.replace(/^agent\.tool\./, "");
      const value = tracePreview(node);
      const preview = node.name === "agent.context" ? withValues(translate, "traceHistoryCount", { count: Number(value) }) : value;
      const time = clock.format(node.startedAt);
      const timing = node.endedAt === undefined ? time : `${time} · ${node.endedAt - node.startedAt} ms`;
      const state = traceState(node);
      return <RecordDisclosure key={node.spanId} token={token} testID={`trace-${node.spanId}`} depth={depth}
        title={node.spanId === rootSpan ? `${title} · ${labels.traceCurrentTask}` : title}
        summary={preview ? `${preview}\n${timing}` : timing} status={{ label: labels[traceStates[state]], error: state === "error" }}>
        <ObservationDetails {...theme} node={node} />
      </RecordDisclosure>;
    }) : <>
      <Text style={{ color: token("muted-foreground") }}>{labels.traceMissing}</Text>
      {detail.steps.map((step, index) => <Text selectable key={index} style={{ color: token("foreground") }}>{translate(step.summary)}</Text>)}
    </>}
  </View>;
});

export function TaskReceipts({ detail, token, labels, translate }: SpaceTheme & { detail: TaskDetails }) {
  const result = "result" in detail ? detail.result : undefined;
  const failure = result?.failure ?? ("failure" in detail ? detail.failure : undefined);
  const voiceOutput = "voiceToolCall" in detail ? detail.voiceToolCall.output : undefined;
  const commands = result?.executions ?? [];
  const artifacts = result?.artifacts ?? [];
  const toolFailures = result?.toolFailures ?? ("toolFailures" in detail ? detail.toolFailures : undefined);
  return <View style={styles.section}>
    {failure ? <TaskValue token={token} title={labels.traceError} value={failureMessage(failure, translate)} /> : null}
    {toolFailures?.map(receipt => <TaskValue key={receipt.callId} token={token} title={receipt.toolName} value={receipt} raw />)}
    <TaskValue token={token} title={labels.traceOutput} value={voiceOutput} />
    {commands.length ? <Text accessibilityRole="header" style={{ color: token("foreground") }}>{labels.shellCommandReceipts}</Text> : null}
    {commands.map(command => <RecordDisclosure key={command.callId} token={token} mono testID={`receipt-command-${command.callId}`}
      title={`$ ${command.command}`} summary={[
        withValues(translate, "taskExitCode", { code: command.exitCode ?? labels.unknown }), command.signal,
        command.timedOut ? labels.taskCommandTimedOut : undefined, command.aborted ? labels.taskCommandAborted : undefined,
      ].filter(Boolean).join(" · ")}>
      <TaskValue token={token} mono title={labels.taskCommand} value={command.command} />
      {command.stdout ? <TaskValue token={token} title="stdout" value={command.stdout} /> : null}
      {command.stderr ? <TaskValue token={token} title="stderr" value={command.stderr} /> : null}
      {!command.stdout && !command.stderr ? <Text style={{ color: token("muted-foreground") }}>{labels.taskCommandNoOutput}</Text> : null}
    </RecordDisclosure>)}
    {artifacts.length ? <Text accessibilityRole="header" style={{ color: token("foreground") }}>{labels.taskArtifacts}</Text> : null}
    {artifacts.map(artifact => <RecordDisclosure key={artifact.path} token={token} mono title={artifact.path} summary={`${artifact.size} B`}>
      <TaskValue token={token} mono title={labels.taskFilePath} value={artifact.path} />
      <TaskValue token={token} mono title="SHA-256" value={artifact.sha256} />
    </RecordDisclosure>)}
    {detail.homeActions.length ? <Text accessibilityRole="header" style={{ color: token("foreground") }}>{labels.homeActionReceipts}</Text> : null}
    {detail.homeActions.map(action => <RecordDisclosure key={action.requestId} token={token}
      title={typeof action.command?.entity_id === "string" ? action.command.entity_id : action.requestId}
      summary={[action.command?.service, action.status].filter(Boolean).join(" · ")}>
      <TaskValue token={token} title={labels.traceRaw} value={action} raw />
    </RecordDisclosure>)}
    {!failure && !toolFailures?.length && voiceOutput === undefined && !commands.length && !artifacts.length && !detail.homeActions.length
      ? <Text style={{ color: token("muted-foreground") }}>{labels.taskNoReceipts}</Text> : null}
  </View>;
}

const styles = StyleSheet.create({
  section: { gap: 8, minWidth: 0 },
  value: { gap: 4, minWidth: 0 },
  data: { borderRadius: RADIUS.small, padding: 12 },
  code: { fontFamily: MONO_FONT, fontSize: 12 },
  monoTitle: { fontFamily: MONO_FONT, fontSize: 13 },
  record: { borderRadius: RADIUS.control, borderWidth: 1, minWidth: 0 },
  row: { flexDirection: "row", alignItems: "flex-start", gap: 8, padding: 12, minHeight: 48 },
  rowContent: { flex: 1, gap: 4, minWidth: 0 },
  expanded: { gap: 12, paddingHorizontal: 12, paddingBottom: 12, minWidth: 0 },
});
