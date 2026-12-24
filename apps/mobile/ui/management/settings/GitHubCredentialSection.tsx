import { useState } from "react";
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
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>();
  const color = token("foreground");
  const muted = token("muted-foreground");

  async function run(action: () => Promise<void>, success: string) {
    if (busy) return;
    setBusy(true);
    setFeedback(undefined);
    try {
      await action();
      setFeedback({ tone: "success", message: success });
    } catch (failure) {
      setFeedback({ tone: "error", ...presentFailure(failure, translate) });
    } finally {
      setBusy(false);
    }
  }

  function save() {
    const value = draft.trim();
    if (!value) return;
    void run(async () => {
      await client.scheduleControl({ type: "github.save", value });
      setDraft("");
    }, t("settingsSaved"));
  }

  async function verify() {
    if (busy) return;
    setBusy(true);
    setFeedback(undefined);
    try {
      const receipt = await client.verifyGitHubCredential();
      if (receipt.failure) {
        setFeedback({ tone: "error", ...presentFailure(receipt.failure, translate) });
      } else if (receipt.valid) {
        setFeedback({ tone: "success", message: t("githubPatVerifyOk", {
          remaining: receipt.rateLimit?.remaining ?? "—", limit: receipt.rateLimit?.limit ?? "—",
        }) });
      } else {
        setFeedback({ tone: "error", message: t("githubPatVerify") + " · " + t("githubPatUnconfigured") });
      }
    } catch (failure) {
      setFeedback({ tone: "error", ...presentFailure(failure, translate) });
    } finally {
      setBusy(false);
    }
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
        <Action token={token} disabled={busy || !schedule.github.configured} label={t("githubPatVerify")} onPress={() => void verify()} />
        {schedule.github.configured ? <Action token={token} disabled={busy} label={t("githubPatClear")}
          onPress={() => void run(async () => { await client.scheduleControl({ type: "github.clear" }); }, t("settingsSaved"))} /> : null}
      </View>
    </> : null}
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
