import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Alert, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import type { QuietHoursWindow, ScheduleRule, ScheduleTrigger } from "@lulu/runtime/schedule";
import type { ScheduleControl, ScheduleView } from "../../../shared/protocol";
import { describeHostError, type BusinessClient } from "../../client";
import { Action, Field, PageHeader, SpacePanels, type SpaceTheme, Toggle } from "../controls";
import { createTranslator, type MessageKey, type Translator, type AppLocale, formatMessage } from "../../../shared/i18n/messages";
import { RADIUS } from "../../radius";
import { TABULAR_NUMBERS, TEXT } from "../../font";

type RuleDraft = { title: string; prompt: string; kind: "once" | "interval" | "daily" | "cron"; timing: string; policy: ScheduleRule["executionPolicy"]; id?: string };
type QuietDraft = { label: string; start: string; end: string; days: number[]; enabled: boolean; id?: string };
const ruleStates = { active: "scheduleStateActive", running: "scheduleStateRunning", paused: "scheduleStatePaused",
  completed: "scheduleStateCompleted", expired: "scheduleStateExpired", cancelled: "scheduleStateCancelled",
  unconfirmed: "scheduleStateUnconfirmed" } as const;
const runStates = { running: "scheduleRunRunning", succeeded: "scheduleRunSucceeded", failed: "scheduleRunFailed",
  awaiting_user: "scheduleRunAwaitingUser", result_unconfirmed: "scheduleRunUnconfirmed", missed: "scheduleRunMissed",
  skipped: "scheduleRunSkipped" } as const;
const dayKeys = ["daySun", "dayMon", "dayTue", "dayWed", "dayThu", "dayFri", "daySat"] as const;
const triggerKeys = { once: "scheduleKindOnce", interval: "scheduleKindInterval", daily: "scheduleKindDaily",
  cron: "scheduleKindCron" } as const;

function clock(minutes: number) {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

function parseClock(value: string) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) return undefined;
  return Number(match[1]) * 60 + Number(match[2]);
}

function localMinute(date: Date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16).replace("T", " ");
}

function draftFor(rule?: ScheduleRule): RuleDraft {
  if (!rule) return { title: "", prompt: "", kind: "once", timing: localMinute(new Date(Date.now() + 15 * 60_000)), policy: "check_only" };
  const { trigger } = rule;
  const daily = trigger.kind === "cron" ? /^(\d+) (\d+) \* \* \*$/.exec(trigger.expr) : null;
  const timing = trigger.kind === "once" ? localMinute(new Date(trigger.runAt)) : trigger.kind === "interval"
    ? String(trigger.everySeconds / 60) : daily ? clock(Number(daily[2]) * 60 + Number(daily[1])) : trigger.expr;
  return { id: rule.id, title: rule.title, prompt: rule.prompt, kind: daily ? "daily" : trigger.kind, timing, policy: rule.executionPolicy };
}

function triggerFor(draft: RuleDraft): ScheduleTrigger {
  if (draft.kind === "once") {
    const timing = draft.timing.trim().replace("T", " ");
    const date = new Date(timing.replace(" ", "T"));
    if (!Number.isFinite(date.getTime()) || localMinute(date) !== timing) throw new Error(formatMessage("scheduleInvalidDateTime"));
    return { kind: "once", runAt: date.toISOString() };
  }
  if (draft.kind === "interval") {
    const everySeconds = Math.round(Number(draft.timing) * 60);
    if (!Number.isFinite(everySeconds) || everySeconds < 60) throw new Error(formatMessage("scheduleInvalidInterval"));
    return { kind: "interval", everySeconds };
  }
  if (draft.kind === "daily") {
    const minutes = parseClock(draft.timing);
    if (minutes === undefined) throw new Error(formatMessage("scheduleInvalidTimeHHMM"));
    return { kind: "cron", expr: `${minutes % 60} ${Math.floor(minutes / 60)} * * *` };
  }
  return { kind: "cron", expr: draft.timing.trim() };
}

export function SchedulesSpace({ token, labels, translate, view, client, wide, visible, language, focus, onTask, onContinue, onFormOpenChange, nestedBackRef }: SpaceTheme & {
  view: ScheduleView; client: BusinessClient; wide: boolean; visible: boolean;
  language: AppLocale; focus?: ScheduleView["focus"]; onTask: (taskId: string) => void; onContinue: () => void;
  onFormOpenChange: (open: boolean) => void; nestedBackRef: RefObject<(() => void) | undefined>;
}) {
  const [tab, setTab] = useState<"rules" | "quiet">("rules");
  const [filter, setFilter] = useState<"all" | ScheduleRule["origin"]>("all");
  const [selection, setSelection] = useState<string>();
  const [editRule, setEditRule] = useState<RuleDraft>();
  const [editQuiet, setEditQuiet] = useState<QuietDraft>();
  const [formSerial, setFormSerial] = useState(0);
  const [runs, setRuns] = useState<ScheduleView["recentRuns"]>([]);
  const [error, setError] = useState("");
  const [tokenDraft, setTokenDraft] = useState("");
  const [verification, setVerification] = useState("");
  const [running, setRunning] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [viewportHeight, setViewportHeight] = useState(Infinity);
  const savingForm = useRef(false);
  const [quietNow, setQuietNow] = useState(view.isQuietNow);
  const t = createTranslator(translate);
  const foreground = token("foreground");
  const muted = token("muted-foreground");
  const filtered = useMemo(() => view.rules.filter(rule => filter === "all" || rule.origin === filter), [filter, view.rules]);
  const selected = filtered.find(rule => rule.id === selection) ?? (wide ? filtered[0] : undefined);
  const selectedId = selected?.id;
  const listKey = tab === "rules" ? selectedId ?? "list" : "list";
  const panelKey = `${tab}:${editRule ? `rule-edit:${editRule.id ?? "new"}:${formSerial}` : editQuiet ? `quiet-edit:${editQuiet.id ?? "new"}:${formSerial}` : listKey}`;
  const localizeDate = (value: string) => new Date(value).toLocaleString(language);
  const showRules = wide || (!selected && !editRule);
  const showRuleDetail = wide || Boolean(selected || editRule);
  const compactEditor = Platform.OS === "android" && viewportHeight < 110;
  // 短横屏表单让出页头和标签，把纵向空间留给输入框；Android 的紧凑编辑器另有 viewport 阈值。
  const compactForm = !wide && Boolean(editRule || editQuiet);

  useEffect(() => {
    onFormOpenChange(visible && Boolean(editRule || editQuiet));
  }, [editQuiet, editRule, onFormOpenChange, visible]);

  useEffect(() => {
    if (!visible) return;
    const back = editRule ? () => { setError(""); setEditRule(undefined); }
      : editQuiet ? () => { setError(""); setEditQuiet(undefined); }
      : !wide && tab === "quiet" ? () => { setError(""); setSelection(undefined); setTab("rules"); }
      : !wide && selectedId ? () => { setError(""); setSelection(undefined); }
      : undefined;
    nestedBackRef.current = back;
    return () => { if (nestedBackRef.current === back) nestedBackRef.current = undefined; };
  }, [editQuiet, editRule, nestedBackRef, selectedId, tab, visible, wide]);

  useEffect(() => {
    if (focus) { setError(""); setTab("rules"); setFilter("all"); setSelection(focus.id); setEditRule(undefined); }
  }, [focus]);
  useEffect(() => {
    if (!visible || !selectedId) return;
    let active = true;
    void client.scheduleRuns(selectedId).then(result => { if (active) setRuns(result); }, failure => {
      if (active) setError(describeHostError(failure));
    });
    return () => { active = false; };
  }, [client, visible, selectedId, view.recentRuns]);
  useEffect(() => {
    setQuietNow(view.isQuietNow);
    if (!visible || tab !== "quiet") return;
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    function update() {
      void client.scheduleSnapshot().then(snapshot => {
        if (current) setQuietNow(snapshot.isQuietNow);
      }, failure => { if (current) setError(describeHostError(failure)); });
      timer = setTimeout(update, 60_000 - Date.now() % 60_000 + 50);
    }
    update();
    return () => { current = false; clearTimeout(timer); };
  }, [client, tab, view.isQuietNow, visible]);

  async function perform(input: ScheduleControl) {
    setError("");
    try { await client.scheduleControl(input); return true; }
    catch (failure) { setError(describeHostError(failure, translate)); return false; }
  }

  async function saveRule(draft: RuleDraft) {
    if (savingForm.current) return;
    if (!draft.title.trim() || !draft.prompt.trim()) { setError(t("scheduleTitlePromptRequired")); return; }
    savingForm.current = true;
    setSaving(true);
    try {
      // triggerFor throws on invalid date/interval/time; keep it inside the guard so
      // the form always unlocks after a validation failure.
      const properties = { title: draft.title.trim(), prompt: draft.prompt.trim(), trigger: triggerFor(draft), executionPolicy: draft.policy };
      const control = draft.id ? { type: "update" as const, id: draft.id, patch: properties }
        : { type: "create" as const, rule: { ...properties, origin: "user" as const } };
      const saved = await client.saveScheduleRule(control);
      if (filter !== "all" && filter !== saved.origin) setFilter("all");
      setSelection(saved.id);
      setEditRule(undefined);
      setError("");
    } catch (failure) {
      setError(describeHostError(failure, translate));
    } finally {
      savingForm.current = false;
      setSaving(false);
    }
  }

  function quietDraft(window?: QuietHoursWindow): QuietDraft {
    return window ? { id: window.id, label: window.label ?? "", start: clock(window.startMinute), end: clock(window.endMinute),
      days: window.daysOfWeek ?? [], enabled: window.enabled } : { label: "", start: "23:00", end: "08:00", days: [], enabled: true };
  }

  function openRuleForm(rule?: ScheduleRule) {
    setError("");
    setFormSerial(value => value + 1);
    setEditQuiet(undefined);
    setEditRule(draftFor(rule));
  }

  function openQuietForm(window?: QuietHoursWindow) {
    setError("");
    setFormSerial(value => value + 1);
    setEditRule(undefined);
    setEditQuiet(quietDraft(window));
  }

  async function saveQuiet(draft: QuietDraft) {
    if (savingForm.current) return;
    const startMinute = parseClock(draft.start);
    const endMinute = parseClock(draft.end);
    if (startMinute === undefined || endMinute === undefined) { setError(t("scheduleInvalidTimeHHMM")); return; }
    if (startMinute === endMinute) { setError(t("quietSameMinuteError")); return; }
    const window = { label: draft.label.trim(), startMinute, endMinute, daysOfWeek: draft.days, enabled: draft.enabled };
    savingForm.current = true;
    setSaving(true);
    const saved = await perform(draft.id ? { type: "quiet.update", id: draft.id, patch: window } : { type: "quiet.add", window });
    savingForm.current = false;
    setSaving(false);
    if (saved) setEditQuiet(undefined);
  }

  function heading(key: MessageKey) { return <Text accessibilityRole="header" style={[styles.heading, { color: foreground }]}>{t(key)}</Text>; }
  function label(text: string) { return <Text selectable style={{ color: muted }}>{text}</Text>; }
  function triggerSummary(rule: ScheduleRule) {
    const { trigger } = rule;
    if (trigger.kind === "once") return t("scheduleTriggerOnce", { time: localizeDate(trigger.runAt) });
    if (trigger.kind === "interval") {
      return trigger.everySeconds % 60 === 0
        ? t("scheduleTriggerIntervalMin", { minutes: trigger.everySeconds / 60 })
        : t("scheduleTriggerIntervalSec", { seconds: trigger.everySeconds });
    }
    const draft = draftFor(rule);
    return draft.kind === "daily" ? t("scheduleTriggerDaily", { time: draft.timing }) : t("scheduleTriggerCron", { expr: trigger.expr });
  }
  const permissionKey = ({ granted: "schedulePermGranted", denied: "schedulePermDenied",
    undetermined: "schedulePermUndetermined" } as const)[view.notification as "granted" | "denied" | "undetermined"] ?? "schedulePermUnavailable";
  const autoFollow = <View style={styles.row}>
    <Text style={{ color: foreground }}>{t("scheduleAutoFollowUp")}</Text>
    <Toggle token={token} value={view.settings.autoFollowUpEnabled} accessibilityLabel={t("scheduleAutoFollowUp")}
      onValueChange={autoFollowUpEnabled => void perform({ type: "settings", patch: { autoFollowUpEnabled } })} />
  </View>;

  const compactFormTitle = editRule ? t(editRule.id ? "scheduleEditRuleTitle" : "scheduleCreateRuleTitle")
    : editQuiet ? t(editQuiet.id ? "quietEditDialogTitle" : "quietAddDialogTitle") : "";
  return <View style={styles.space} onLayout={event => setViewportHeight(event.nativeEvent.layout.height)}>
    {compactForm ? <View style={[styles.compactBar, { borderColor: token("border") }]}>
      <Action token={token} compact label={t("back")} onPress={() => {
        setError("");
        if (editRule) setEditRule(undefined); else setEditQuiet(undefined);
      }} />
      <Text numberOfLines={1} accessibilityRole="header" style={[styles.compactTitle, { color: foreground }]}>{compactFormTitle}</Text>
      <Action token={token} compact primary label={t(editRule ? "scheduleSaveRule" : "quietSaveWindow")} disabled={saving}
        onPress={() => { if (editRule) void saveRule(editRule); else if (editQuiet) void saveQuiet(editQuiet); }} />
    </View> : null}
    {!compactEditor && !compactForm ? <>
      <PageHeader title={translate(formatMessage("schedules"))} meta="Schedule" token={token} right={
        <Action testID={tab === "rules" ? "schedule-add-rule" : "schedule-add-quiet"} token={token} primary
          label={t(tab === "rules" ? "scheduleNewRule" : "scheduleAddQuietWindow")}
          onPress={() => tab === "rules" ? openRuleForm() : openQuietForm()} />
      } />
      <View style={styles.actions}>
      <Action testID="schedule-tab-rules" token={token} tabular label={t("schedulesTabRules", { count: view.rules.length })} selected={tab === "rules"} onPress={() => { setError(""); setTab("rules"); }} />
      <Action testID="schedule-tab-quiet" token={token} label={t("schedulesTabQuiet")} selected={tab === "quiet"} onPress={() => { setError(""); setTab("quiet"); }} />
      </View>
    </> : null}
    {error ? <ScrollView testID="schedule-error" style={[styles.error, { backgroundColor: token("card"), borderColor: token("destructive") }]}>
      <Text accessibilityLiveRegion="polite" selectable style={{ color: token("destructive") }}>{error}</Text>
    </ScrollView> : null}
    {tab === "rules" && !view.rules.length && !editRule ? (
      <ScrollView testID="schedule-empty" style={styles.emptyScroll} contentContainerStyle={styles.emptyState}>
        <Text style={[styles.emptyText, { color: muted }]}>{t("scheduleEmptyDesc")}</Text>
        <View style={styles.emptyAutoFollow}>{autoFollow}</View>
      </ScrollView>
    ) : tab === "rules" ? <SpacePanels {...{ wide, token }} scrollKey={wide ? "wide" : panelKey}>
      {showRules ? <>
        {view.rules.length ? <View style={styles.actions}>
          {([ ["all", "scheduleFilterAll"], ["user", "scheduleFilterUser"], ["agent_inferred", "scheduleFilterInferred"] ] as const).map(([key, name]) => (
            <Action key={key} token={token} label={t(name)} selected={filter === key} onPress={() => setFilter(key)} />
          ))}
        </View> : null}
        {filtered.length ? filtered.map(rule => <RuleRow key={rule.id} testID={`schedule-rule-${rule.id}`} token={token}
          title={rule.title || t("scheduleUntitledRule")} state={t(ruleStates[rule.state])} selected={selectedId === rule.id}
          onPress={() => { setError(""); setSelection(rule.id); setEditRule(undefined); }} />)
          : label(t(view.rules.length ? "scheduleFilteredEmptyDesc" : "scheduleEmptyDesc"))}
        {autoFollow}
      </> : null}
      {showRuleDetail ? <>
        {!wide && !compactForm && !compactEditor ? <Action token={token} label={t("scheduleShowAllRules")} onPress={() => { setError(""); setSelection(undefined); setEditRule(undefined); }} /> : null}
        {editRule ? <RuleForm key={editRule.id ?? "create"} draft={editRule} change={setEditRule} save={draft => void saveRule(draft)} cancel={() => setEditRule(undefined)}
          policyLocked={view.rules.some(rule => rule.id === editRule.id && rule.origin === "agent_inferred")}
          previewSchedule={client.previewSchedule} language={language} {...{ token, t, saving }} />
          : selected ? <>
            <Text accessibilityRole="header" style={[styles.heading, { color: foreground }]}>{selected.title}</Text>
            {label(selected.prompt)}
            <Text testID="schedule-trigger-description" selectable style={[{ color: muted }, TABULAR_NUMBERS]}>{triggerSummary(selected)}</Text>
            {selected.nextRunAt ? <Text selectable style={[{ color: muted }, TABULAR_NUMBERS]}>{t("scheduleNextRunPrefix", { time: localizeDate(selected.nextRunAt) })}</Text> : label(t("scheduleNoNextRun"))}
            {label(t(selected.executionPolicy === "check_only" ? "schedulePolicyCheckOnly" : "schedulePolicyAuthorizedAction"))}
            <View style={styles.row}><Text style={{ color: foreground }}>{t(ruleStates[selected.state])}</Text>
              <Toggle token={token} accessibilityLabel={t("scheduleStateActive")} value={selected.enabled} disabled={selected.state !== "active" && selected.state !== "paused"}
                onValueChange={enabled => void perform({ type: "enable", id: selected.id, enabled })} />
            </View>
            <View style={styles.actions}>
              <Action token={token} label={t(running === selected.id || selected.state === "running" ? "scheduleRunningNow" : "scheduleRunNow")}
                disabled={running === selected.id || selected.state === "running"}
                onPress={() => { setRunning(selected.id); void perform({ type: "run", id: selected.id }).finally(() => setRunning(undefined)); }} />
              <Action token={token} label={t("editEllipsis")} onPress={() => openRuleForm(selected)} />
              <Action token={token} label={t("delete")} onPress={() => Alert.alert(t("scheduleDeleteRuleConfirmTitle", { title: selected.title }),
                t("scheduleDeleteRuleConfirmDesc"), [{ text: labels.cancel, style: "cancel" }, { text: t("delete"), style: "destructive",
                  onPress: () => void perform({ type: "delete", id: selected.id }) }])} />
            </View>
            {selected.state === "unconfirmed" ? label(t("scheduleUnconfirmedBanner")) : null}
            {heading("scheduleHistorySection")}
            {runs.filter(run => run.ruleId === selected.id).map(run => <View key={run.id} style={styles.group}>
              <Text style={[{ color: foreground, fontWeight: "500" }, TABULAR_NUMBERS]}>{`${t(runStates[run.status])} · ${localizeDate(run.startedAt)}`}</Text>
              {run.summary ? label(run.summary) : null}
              {run.error ? label(`${run.error.stage}${run.error.code ? ` (${run.error.code})` : ""} · ${run.error.reason}`) : null}
              {run.toolFailures?.map(tool => <Text selectable key={tool.callId} style={{ color: muted }}>{`${tool.toolName} · ${tool.stage} · ${tool.code ?? ""} · ${tool.reason}`}</Text>)}
              {run.taskId ? <Action token={token} label={t("scheduleViewTask")} onPress={() => onTask(run.taskId!)} /> : null}
              {run.sessionId ? <Action token={token} label={t("scheduleContinueSession")} onPress={() => {
                void client.adoptConversation(run.sessionId!).then(onContinue, failure => setError(describeHostError(failure)));
              }} /> : null}
            </View>)}
            {!runs.some(run => run.ruleId === selected.id) ? label(t("scheduleNoRunsYet")) : null}
          </> : label(t("scheduleSelectRuleHint"))}
      </> : null}
    </SpacePanels> : <SpacePanels {...{ wide, token }} scrollKey={wide ? "wide" : panelKey}>
      <>
        <View style={styles.row}>{heading("quietHoursMasterLabel")}
          <Toggle token={token} testID="schedule-quiet-toggle" value={view.settings.quietHoursEnabled} accessibilityLabel={t("quietHoursMasterLabel")}
            onValueChange={enabled => void perform({ type: "quiet.toggle", enabled })} />
        </View>
        {label(t(quietNow ? "quietHoursActiveNow" : "quietHoursInactiveNow"))}
        {heading("quietWindowsHeader")}
        {view.settings.quietHours.map(window => <View key={window.id} style={styles.group}>
          <Text style={{ color: foreground }}>{window.label || t("quietWindowsHeader")}</Text>
          {label(t(window.startMinute > window.endMinute ? "quietNextDayTime" : "quietSameDayTime",
            { start: clock(window.startMinute), end: clock(window.endMinute) }))}
          {label(window.daysOfWeek?.length ? window.daysOfWeek.map(day => t(dayKeys[day])).join(" · ") : t("quietEveryDay"))}
          <View style={styles.actions}>
            <Toggle token={token} accessibilityLabel={window.label || t("quietWindowsHeader")} value={window.enabled}
              onValueChange={enabled => void perform({ type: "quiet.update", id: window.id, patch: { enabled } })} />
            <Action token={token} label={t("editEllipsis")} onPress={() => openQuietForm(window)} />
            <Action token={token} label={t("delete")} onPress={() => void perform({ type: "quiet.remove", id: window.id })} />
          </View>
        </View>)}
        {!view.settings.quietHours.length ? label(t("quietWindowsEmpty")) : null}
      </>
      <>
        {editQuiet ? <QuietForm draft={editQuiet} change={setEditQuiet} save={draft => void saveQuiet(draft)} cancel={() => setEditQuiet(undefined)} {...{ token, t, saving }} /> : <>
          {heading("scheduleNotificationPermission")}
          {label(t(permissionKey))}
          {view.notification !== "granted" ? <Action token={token} label={t("scheduleRequestPermission")} onPress={() => void perform({ type: "permission" })} /> : null}
          {view.alarm?.degraded && view.alarm.canOpenSettings ? <>
            {label(t("scheduleExactAlarmDegradedDesc", { reason: view.alarm.reason }))}
            <Action token={token} label={t("scheduleOpenSystemSettings")} onPress={() => void perform({ type: "exactAlarm" })} />
          </> : null}
          {heading("githubPatTitle")}
          {label(view.github.configured ? t("githubPatConfigured", { hint: view.github.tokenHint ?? "" }) : t("githubPatUnconfigured"))}
          <Field testID="schedule-github-token" token={token} label={t("githubPatTitle")} placeholder={t("githubPatPlaceholder")}
            secureTextEntry value={tokenDraft} onChangeText={setTokenDraft} />
          <View style={styles.actions}>
            <Action token={token} disabled={!tokenDraft.trim()} label={t("githubPatSave")}
              onPress={() => void perform({ type: "github.save", value: tokenDraft }).then(done => { if (done) setTokenDraft(""); })} />
            <Action token={token} disabled={!view.github.configured} label={t("githubPatVerify")} onPress={() => {
              setVerification(t("githubPatVerifying"));
              void client.verifyGitHubCredential().then(receipt => {
                if (receipt.failure) {
                  const { stage, code, reason } = receipt.failure;
                  setVerification(`${stage}${code === undefined ? "" : ` (${code})`} · ${reason}`);
                } else if (receipt.valid) {
                  setVerification(t("githubPatVerifyOk", { remaining: receipt.rateLimit?.remaining ?? "—", limit: receipt.rateLimit?.limit ?? "—" }));
                }
              }, failure => setVerification(describeHostError(failure)));
            }} />
            {view.github.configured ? <Action token={token} label={t("githubPatClear")} onPress={() => void perform({ type: "github.clear" })} /> : null}
          </View>
          {verification ? label(verification) : null}
        </>}
      </>
    </SpacePanels>}
  </View>;
}

function RuleRow({ token, title, state, selected, onPress, testID }: {
  token: SpaceTheme["token"]; title: string; state: string; selected: boolean; onPress: () => void; testID: string;
}) {
  return <Pressable testID={testID} accessibilityRole="button" accessibilityState={{ selected }}
    accessibilityLabel={`${title} · ${state}`} onPress={onPress}
    style={({ pressed }) => [styles.ruleRow, {
      borderColor: selected ? token("accent-warm") : token("border"),
      backgroundColor: token(selected ? "secondary" : "transparent"),
      opacity: pressed ? 0.72 : 1,
    }]}>
    <Text numberOfLines={1} style={[styles.ruleTitle, { color: token("foreground") }]}>{title}</Text>
    <Text numberOfLines={1} style={[styles.ruleState, { color: token("muted-foreground") }]}>{state}</Text>
  </Pressable>;
}

type FormTheme = { token: SpaceTheme["token"]; t: Translator; saving: boolean };

function RuleForm({ token, t, draft, change, save, cancel, previewSchedule, language, policyLocked, saving }: FormTheme & {
  draft: RuleDraft; change: (draft: RuleDraft) => void; save: (draft: RuleDraft) => void; cancel: () => void;
  previewSchedule: BusinessClient["previewSchedule"]; language: AppLocale; policyLocked: boolean;
}) {
  const [preview, setPreview] = useState<string[]>([]);
  const [previewError, setPreviewError] = useState("");
  const previousTiming = useRef<Partial<Record<RuleDraft["kind"], string>>>({});
  useEffect(() => {
    setPreview([]);
    setPreviewError("");
    if (draft.kind !== "cron" || !draft.timing.trim()) return;
    let current = true;
    const timer = setTimeout(() => {
      void previewSchedule(draft.timing.trim()).then(dates => {
        if (current) setPreview(dates.map(date => new Date(date).toLocaleString(language)));
      }, failure => { if (current) setPreviewError(describeHostError(failure)); });
    }, 180);
    return () => { current = false; clearTimeout(timer); };
  }, [draft.kind, draft.timing, language, previewSchedule]);
  const timingLabels = { once: "scheduleOnceDatetimeLabel", interval: "scheduleIntervalMinutesLabel", daily: "scheduleDailyTimeLabel", cron: "scheduleCronExprLabel" } as const;
  return <>
    <Text accessibilityRole="header" style={[styles.heading, { color: token("foreground") }]}>{t(draft.id ? "scheduleEditRuleTitle" : "scheduleCreateRuleTitle")}</Text>
    <Field testID="schedule-rule-title" token={token} label={t("scheduleRuleTitleLabel")} value={draft.title} onChangeText={title => change({ ...draft, title })} />
    <Field testID="schedule-rule-prompt" token={token} label={t("scheduleRulePromptLabel")} multiline value={draft.prompt} onChangeText={prompt => change({ ...draft, prompt })} />
    <View style={styles.actions}>{(Object.keys(triggerKeys) as RuleDraft["kind"][]).map(kind => <Action key={kind} token={token} testID={`schedule-kind-${kind}`}
      label={t(triggerKeys[kind])} selected={draft.kind === kind} onPress={() => {
        if (kind === draft.kind) return;
        previousTiming.current[draft.kind] = draft.timing;
        const defaultTiming = kind === "once" ? draftFor().timing : kind === "interval" ? "15" : kind === "daily" ? "08:00" : "0 8 * * *";
        change({ ...draft, kind, timing: previousTiming.current[kind] ?? defaultTiming });
      }} />)}</View>
    {draft.kind === "once" ? <View style={styles.actions}>{([ [5,"scheduleDelay5m"], [15,"scheduleDelay15m"], [30,"scheduleDelay30m"], [60,"scheduleDelay1h"] ] as const)
      .map(([minutes,key]) => <Action key={minutes} token={token} label={t(key)} onPress={() => change({ ...draft, timing: localMinute(new Date(Date.now() + minutes * 60_000)) })} />)}</View> : null}
    <Field testID="schedule-rule-trigger" token={token} label={t(timingLabels[draft.kind])} value={draft.timing} onChangeText={timing => change({ ...draft, timing })} />
    {preview.length ? <Text testID="schedule-trigger-preview" selectable style={[{ color: token("muted-foreground") }, TABULAR_NUMBERS]}>{preview.join("\n")}</Text> : null}
    {previewError ? <Text selectable style={{ color: token("foreground") }}>{previewError}</Text> : null}
    <View style={styles.actions}>{([ ["check_only","schedulePolicyCheckOnly"], ["authorized_action","schedulePolicyAuthorizedAction"] ] as const).map(([policy,key]) =>
      <Action key={policy} token={token} label={t(key)} selected={draft.policy === policy}
        disabled={policyLocked} onPress={() => change({ ...draft, policy })} />)}</View>
    {policyLocked ? <Text style={{ color: token("muted-foreground") }}>{t("schedulePolicyLockedNote")}</Text> : null}
    <View style={styles.actions}><Action testID="schedule-save-rule" token={token} label={t(draft.id ? "scheduleSaveRule" : "scheduleCreateRuleBtn")} primary disabled={saving} onPress={() => save(draft)} />
      <Action token={token} label={t("cancel")} disabled={saving} onPress={cancel} /></View>
  </>;
}

function QuietForm({ token, t, draft, change, save, cancel, saving }: FormTheme & {
  draft: QuietDraft; change: (draft: QuietDraft) => void; save: (draft: QuietDraft) => void; cancel: () => void;
}) {
  return <>
    <Text accessibilityRole="header" style={[styles.heading, { color: token("foreground") }]}>{t(draft.id ? "quietEditDialogTitle" : "quietAddDialogTitle")}</Text>
    <Field token={token} label={t("quietLabelField")} value={draft.label} onChangeText={label => change({ ...draft, label })} />
    <Field testID="quiet-start" token={token} label={t("quietStartField")} value={draft.start} onChangeText={start => change({ ...draft, start })} />
    <Field testID="quiet-end" token={token} label={t("quietEndField")} value={draft.end} onChangeText={end => change({ ...draft, end })} />
    <View style={styles.actions}>{dayKeys.map((key, day) => <Action key={key} token={token} label={t(key)} selected={draft.days.includes(day)}
      onPress={() => change({ ...draft, days: draft.days.includes(day) ? draft.days.filter(value => value !== day) : [...draft.days, day].sort() })} />)}</View>
    <View style={styles.actions}><Action testID="schedule-save-quiet" token={token} primary disabled={saving} label={t("quietSaveWindow")} onPress={() => save(draft)} />
      <Action token={token} label={t("cancel")} disabled={saving} onPress={cancel} /></View>
  </>;
}

const styles = StyleSheet.create({
  space: { flex: 1, gap: 12 }, row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" },
  heading: { ...TEXT.sectionTitle, flexShrink: 1 }, group: { gap: 8, paddingVertical: 4 },
  ruleRow: { minHeight: 44, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8,
    borderBottomWidth: StyleSheet.hairlineWidth, paddingHorizontal: 4, paddingVertical: 8 },
  ruleTitle: { flex: 1, fontSize: 15, fontWeight: "500" },
  ruleState: { fontSize: 12 },
  error: { flexGrow: 0, flexShrink: 1, maxHeight: 84, borderRadius: RADIUS.control, borderWidth: 1, padding: 12 },
  emptyScroll: { flex: 1 },
  emptyState: { flexGrow: 1, justifyContent: "center", alignItems: "center", gap: 16, paddingHorizontal: 32, paddingBottom: 24 },
  emptyText: { maxWidth: 420, ...TEXT.body, textAlign: "center" },
  emptyAutoFollow: { alignSelf: "center", width: "100%", maxWidth: 360, paddingTop: 4 },
  compactBar: { flexDirection: "row", alignItems: "center", gap: 8, paddingBottom: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  compactTitle: { flex: 1, fontSize: 15, fontWeight: "500" },
});
