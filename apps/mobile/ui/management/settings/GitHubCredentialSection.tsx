import { useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { ScheduleView } from "../../../shared/protocol";
import { presentFailure, type BusinessClient } from "../../client";
import { createTranslator } from "../../../shared/i18n/messages";
import { Action, FeedbackLine, Field, Section, type SpaceTheme } from "../controls";

type Feedback = { tone: "error" | "success" | "info"; message: string; diagnostic?: string };

/**
 * GitHub 只读令牌表单：从定时空间迁移到设置的「账号与连接」分组。
 * 默认收起，保存 / 校验 / 清除全部经由现有 scheduleControl 与全局快照更新。
 */
export function GitHubCredentialSection({ token, translate, schedule, client }: {
  token: SpaceTheme["token"]; translate: SpaceTheme["translate"];
  schedule: ScheduleView; client: BusinessClient;
}) {
  const t = createTranslator(translate);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState<"save" | "verify" | "clear">();
  const [feedback, setFeedback] = useState<Feedback>();
  const operation = useRef<symbol | undefined>(undefined);
  const color = token("foreground");
  const muted = token("muted-foreground");
  const busy = pending !== undefined;

  async function run(mode: "save" | "verify" | "clear", action: () => Promise<void>, success: string) {
    if (operation.current) return;
    const request = Symbol();
    operation.current = request;
    setPending(mode);
    setFeedback(undefined);
    try {
      await action();
      if (operation.current === request && success) setFeedback({ tone: "success", message: success });
    } catch (failure) {
      if (operation.current === request) setFeedback({ tone: "error", ...presentFailure(failure, translate) });
    } finally {
      if (operation.current === request) {
        operation.current = undefined;
        setPending(undefined);
      }
    }
  }

  function save() {
    const value = draft.trim();
    if (!value) return;
    void run("save", async () => {
      await client.scheduleControl({ type: "github.save", value });
      setDraft("");
    }, t("settingsSaved"));
  }

  function verify() {
    void run("verify", async () => {
      const receipt = await client.verifyGitHubCredential();
      if (receipt.failure) {
        const presentation = presentFailure(receipt.failure, translate);
        setFeedback({ tone: "error", ...presentation });
        return;
      }
      if (receipt.valid) {
        setFeedback({ tone: "success", message: t("githubPatVerifyOk", {
          remaining: receipt.rateLimit?.remaining ?? "—", limit: receipt.rateLimit?.limit ?? "—",
        }) });
        return;
      }
      setFeedback({ tone: "error", message: t("githubPatVerifyFailed") });
    }, "");
  }

  return <Section token={token} title={t("githubPatTitle")} description={t("githubPatHelp")}>
    <View style={styles.row}>
      <Text selectable style={[styles.status, { color: schedule.github.configured ? color : muted }]}>
        {schedule.github.configured ? t("githubPatConfigured", { hint: schedule.github.tokenHint ?? "" }) : t("githubPatUnconfigured")}
      </Text>
      <Action token={token} testID="settings-github-toggle" label={open ? t("githubPatClose") : t("githubPatOpen")}
        selected={open} onPress={() => { setOpen(value => !value); setFeedback(undefined); }} />
    </View>
    {open ? <>
      <Field testID="schedule-github-token" token={token} label={t("githubPatTitle")} placeholder={t("githubPatPlaceholder")}
        secureTextEntry value={draft} editable={!busy} onChangeText={setDraft} />
      <View style={styles.actions}>
        <Action token={token} disabled={busy || !draft.trim()} label={t("githubPatSave")} onPress={save} />
        <Action token={token} disabled={busy || !schedule.github.configured} label={pending === "verify" ? t("githubPatVerifying") : t("githubPatVerify")} onPress={verify} />
        {schedule.github.configured ? <Action token={token} disabled={busy} label={t("githubPatClear")}
          onPress={() => void run("clear", async () => { await client.scheduleControl({ type: "github.clear" }); }, t("settingsSaved"))} /> : null}
      </View>
    </> : null}
    {pending && !feedback?.message ? <FeedbackLine token={token} tone="info"
      message={pending === "verify" ? t("githubPatVerifying") : t("saving")} testID="settings-github-pending" /> : null}
    {feedback?.message ? <FeedbackLine token={token} tone={feedback.tone} message={feedback.message}
      diagnostic={feedback.diagnostic} testID="settings-github-feedback"
      labels={{ show: t("showDiagnostics"), hide: t("hideDiagnostics") }} /> : null}
  </Section>;
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  status: { flex: 1, fontSize: 13, lineHeight: 18 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" },
});
