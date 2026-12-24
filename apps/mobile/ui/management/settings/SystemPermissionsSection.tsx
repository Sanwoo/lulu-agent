import { useState } from "react";
import { Linking, StyleSheet, Text, View } from "react-native";
import type { ScheduleView, StartupSnapshot } from "../../../shared/protocol";
import { presentFailure, type BusinessClient, type FailurePresentation } from "../../client";
import { Action, FeedbackLine, Section, type SpaceTheme } from "../controls";
import { createTranslator } from "../../../shared/i18n/messages";
import { voicePermissionNotice } from "../voice/voice-permission";

const notificationKeys = {
  granted: "schedulePermGranted",
  denied: "schedulePermDenied",
  undetermined: "schedulePermUndetermined",
} as const;

/** 设置总览与定时勿扰页共用的系统权限区块；传 voice 时额外显示麦克风权限。 */
export function SystemPermissionsSection({ token, translate, client, schedule, voice, title, divider, onOpenVoice, onFailure }: {
  token: SpaceTheme["token"]; translate: SpaceTheme["translate"]; client: BusinessClient;
  schedule: ScheduleView; voice?: StartupSnapshot["voice"]; title?: string; divider?: boolean; onOpenVoice?: () => void;
  /** 传入时把失败交给父级统一错误行（Schedules 保留 `schedule-error`），避免本地与父级重复渲染。 */
  onFailure?: (failure: FailurePresentation | undefined) => void;
}) {
  const t = createTranslator(translate);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<FailurePresentation>();
  const failureLabels = { show: t("showDiagnostics"), hide: t("hideDiagnostics") };
  const foreground = token("foreground");
  const muted = token("muted-foreground");
  const notification = notificationKeys[schedule.notification as keyof typeof notificationKeys] ?? "schedulePermUnavailable";
  const alarm = schedule.alarm;
  const permission = voice ? voicePermissionNotice(voice.state.microphonePermission, voice.state.microphonePermissionPending) : undefined;

  async function act(work: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setFailure(undefined);
    onFailure?.(undefined);
    try {
      await work();
    } catch (error) {
      const presentation = presentFailure(error, translate);
      if (onFailure) onFailure(presentation);
      else setFailure(presentation);
    } finally {
      setBusy(false);
    }
  }

  return <Section token={token} divider={divider} title={title}>
    {voice ? <View testID="system-permission-voice" style={styles.row}>
      <View style={styles.text}>
        <Text style={{ color: foreground }}>{t("voiceMicrophonePermission")}</Text>
        <Text selectable style={{ color: muted, fontSize: 13 }}>{permission ? t(permission.messageKey) : t("schedulePermGranted")}</Text>
        {permission?.showDeniedHint ? <Text selectable style={{ color: muted, fontSize: 13 }}>{t("voiceMicPermissionDeniedHint")}</Text> : null}
      </View>
      <View style={styles.actions}>
        {permission?.showRequestAction && onOpenVoice ? <Action token={token} testID="system-permission-voice-request"
          label={t("voiceOpenVoicePermission")} disabled={busy || permission.requestActionDisabled} onPress={onOpenVoice} /> : null}
        {permission?.showSettingsAction ? <Action token={token} testID="system-permission-voice-settings"
          label={t("voiceOpenSystemSettings")} disabled={busy}
          onPress={() => void act(() => Linking.openSettings())} /> : null}
      </View>
    </View> : null}
    <View testID="system-permission-notification" style={styles.row}>
      <View style={styles.text}>
        <Text style={{ color: foreground }}>{t("scheduleNotificationPermission")}</Text>
        <Text style={{ color: muted, fontSize: 13 }}>{t(notification)}</Text>
      </View>
      {schedule.notification !== "granted" ? <Action token={token} testID="system-permission-notification-request"
        label={t("scheduleRequestPermission")} disabled={busy}
        onPress={() => void act(() => client.scheduleControl({ type: "permission" }))} /> : null}
    </View>
    {alarm?.degraded && alarm.canOpenSettings ? <View testID="system-permission-alarm" style={styles.alarm}>
      <Text selectable style={{ color: muted, fontSize: 13, lineHeight: 18 }}>
        {t("scheduleExactAlarmDegradedDesc", { reason: alarm.reason })}
      </Text>
      <Action token={token} testID="system-permission-alarm-settings" label={t("scheduleOpenSystemSettings")} disabled={busy}
        onPress={() => void act(() => client.scheduleControl({ type: "exactAlarm" }))} />
    </View> : null}
    {failure ? <FeedbackLine token={token} tone="error" message={failure.message} diagnostic={failure.diagnostic}
      testID="system-permission-error" labels={failureLabels} /> : null}
  </Section>;
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  text: { flex: 1, gap: 2 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" },
  alarm: { gap: 8 },
});
