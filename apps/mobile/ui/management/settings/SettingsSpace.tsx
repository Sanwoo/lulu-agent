import { useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, useColorScheme, View } from "react-native";
import type { AppPreferences, PreferenceUpdate } from "../../../shared/preferences";
import type { StartupSnapshot } from "../../../shared/protocol";
import { presentFailure, type FailurePresentation, type BusinessClient } from "../../client";
import {
  FailureLine, FeedbackLine, NavRow, PageHeader, Section, SelectRow, Toggle, type SpaceTheme,
} from "../controls";
import { createTranslator, formatMessage, type MessageKey, type AppLocale } from "../../../shared/i18n/messages";
import { RADIUS } from "../../radius";
import type { ManagementSpace } from "../spaces";
import { GitHubCredentialSection } from "./GitHubCredentialSection";
import { SystemPermissionsSection } from "./SystemPermissionsSection";
import { setupItems, type SetupItem } from "./settings-status";

const appearance = ["system", "light", "dark"] as const;
const languages = ["system", "zh-CN", "en-US"] as const;
const approvals: ReadonlyArray<{ id: AppPreferences["taskApprovalMode"]; title: MessageKey; detail: MessageKey }> = [
  { id: "ask", title: "taskApprovalAsk", detail: "taskApprovalAskDescription" },
  { id: "local_auto", title: "taskApprovalLocalAuto", detail: "taskApprovalLocalAutoDescription" },
  { id: "yolo", title: "taskApprovalYolo", detail: "taskApprovalYoloDescription" },
] as const;
const setupStateLabels: Record<SetupItem["state"], MessageKey> = {
  ready: "setupReady", needs_setup: "setupNeedsSetup", optional: "setupOptional",
  attention: "setupAttention", unavailable: "setupUnavailable",
};

type SaveState =
  | { kind: "idle" }
  | { kind: "pending"; key: keyof AppPreferences }
  | { kind: "saved"; key: keyof AppPreferences }
  | { kind: "failed"; failure: FailurePresentation };

export function SettingsSpace({ token, translate, client, preferences, language, visible, schedule, models, voice, home, onOpenSpace }: SpaceTheme & {
  client: BusinessClient; preferences: AppPreferences; language: AppLocale; visible: boolean;
  schedule: StartupSnapshot["schedule"]; models: StartupSnapshot["models"];
  voice: StartupSnapshot["voice"]; home: StartupSnapshot["home"];
  onOpenSpace: (space: ManagementSpace) => void;
}) {
  const [saveState, setSaveState] = useState<SaveState>({ kind: "idle" });
  const operation = useRef<symbol | undefined>(undefined);
  const visibleRef = useRef(visible);
  const colorScheme = useColorScheme();
  const currentAppearance = preferences.appearance === "system" ? colorScheme : preferences.appearance;
  const t = createTranslator(translate);
  const languageLabels = [t("systemDefault"), "简体中文", "English"];
  const appearanceLabels = [t("systemDefault"), t("appearanceOptionLight"), t("appearanceOptionDark")];
  const active = (value: string) => translate(formatMessage("currentlyActive", { value }));
  const foreground = token("foreground");
  const muted = token("muted-foreground");
  const items = setupItems({ models, voice, home });

  useEffect(() => {
    visibleRef.current = visible;
    if (!visible) setSaveState({ kind: "idle" });
  }, [visible]);

  useEffect(() => {
    if (saveState.kind !== "saved") return;
    const timer = setTimeout(() => setSaveState(current => current.kind === "saved" ? { kind: "idle" } : current), 2500);
    return () => clearTimeout(timer);
  }, [saveState.kind]);

  function update(change: PreferenceUpdate) {
    if (operation.current) return;
    const request = Symbol();
    operation.current = request;
    setSaveState({ kind: "pending", key: change.key });
    void Promise.resolve(client.updatePreference(change)).then(
      () => {
        if (operation.current !== request) return;
        operation.current = undefined;
        if (visibleRef.current) setSaveState({ kind: "saved", key: change.key });
      },
      failure => {
        if (operation.current !== request) return;
        operation.current = undefined;
        setSaveState({ kind: "failed", failure: presentFailure(failure, translate) });
      },
    );
  }

  function statusMeta(item: SetupItem): string {
    if (item.state === "ready" && item.id === "models" && models.active) {
      return `${t("setupReady")} · ${models.active.modelId}`;
    }
    return t(setupStateLabels[item.state]);
  }

  function statusTitle(item: SetupItem): string {
    if (item.id === "models") return t("setupChatModel");
    if (item.id === "voice") return t("liveVoice");
    return t("homeConnection");
  }

  function radioDot(selected: boolean) {
    return <View style={[styles.radio, { borderColor: selected ? token("accent-warm") : token("muted-foreground") }]}>
      {selected ? <View style={[styles.radioDot, { backgroundColor: token("accent-warm") }]} /> : null}
    </View>;
  }

  const feedback = saveState.kind === "failed"
    ? <View testID="preference-error">
      <FailureLine token={token} failure={saveState.failure} testID="settings-feedback" t={t} />
    </View>
    : saveState.kind === "saved"
      ? <FeedbackLine token={token} tone="success" message={t("settingsSaved")} testID="settings-feedback" t={t} />
      : saveState.kind === "pending"
        ? <FeedbackLine token={token} tone="info" message={t("saving")} testID="settings-feedback" t={t} />
        : null;

  const approvalOptions = approvals.map(({ id, title, detail }) => {
    const selected = preferences.taskApprovalMode === id;
    return <Pressable key={id} testID={`task-approval-${id}`} accessibilityRole="radio" accessibilityState={{ checked: selected }}
      disabled={saveState.kind === "pending"}
      onPress={() => update({ key: "taskApprovalMode", value: id })}
      style={[styles.option, { backgroundColor: token(selected ? "secondary" : "transparent") }]}>
      <View style={styles.optionText}>
        <Text style={[styles.optionTitle, { color: foreground }]}>{t(title)}</Text>
        <Text style={[styles.description, { color: muted }]}>{t(detail)}</Text>
      </View>
      {radioDot(selected)}
    </Pressable>;
  });

  return <View style={styles.space}>
    <PageHeader title={translate(formatMessage("settings"))} meta="Settings" token={token} />
    {feedback}
    <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent}
      keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
      <View style={styles.measure}>
        <Section token={token} title={t("settingsConfigStatus")} description={t("settingsConfigIntro")}>
          <View style={styles.nav}>
            {items.map(item => <NavRow key={item.id} token={token} testID={`settings-status-${item.id}`}
              title={statusTitle(item)} meta={statusMeta(item)} disabled={item.state === "unavailable"}
              onPress={() => { if (item.state !== "unavailable") onOpenSpace(item.id); }} />)}
          </View>
        </Section>

        <Section token={token} divider title={t("settingsGeneral")}>
          <View testID="settings-appearance">
            <SelectRow token={token} testID="settings-appearance-select" label={t("appearance")} selectedId={preferences.appearance}
              visible={visible} value={appearanceLabels[appearance.indexOf(preferences.appearance)]}
              options={appearance.map((id, index) => ({ id, label: appearanceLabels[index], testID: `appearance-${id}` }))}
              disabled={saveState.kind === "pending"}
              onSelect={value => update({ key: "appearance", value })} />
            {preferences.appearance === "system"
              ? <Text style={[styles.description, { color: muted }]}>{active(appearanceLabels[currentAppearance === "dark" ? 2 : 1])}</Text> : null}
            <Text style={[styles.description, { color: muted }]}>{t("appearanceDescription")}</Text>
          </View>
          <View testID="settings-language">
            <SelectRow token={token} testID="settings-language-select" label={t("language")} selectedId={preferences.language}
              visible={visible} value={languageLabels[languages.indexOf(preferences.language)]}
              options={languages.map((id, index) => ({ id, label: languageLabels[index], testID: `language-${id}` }))}
              disabled={saveState.kind === "pending"}
              onSelect={value => update({ key: "language", value })} />
            {preferences.language === "system"
              ? <Text style={[styles.description, { color: muted }]}>{active(languageLabels[language === "en-US" ? 2 : 1])}</Text> : null}
            <Text style={[styles.description, { color: muted }]}>{t("languageDescription")}</Text>
          </View>
          <View style={styles.row}>
            <View style={styles.rowText}>
              <Text style={[styles.optionTitle, { color: foreground }]}>{t("settingsShowWakeGuide")}</Text>
              <Text style={[styles.description, { color: muted }]}>{t("settingsShowWakeGuideDescription")}</Text>
            </View>
            <Toggle token={token} testID="settings-show-wake-guide" accessibilityLabel={t("settingsShowWakeGuide")}
              value={!preferences.wakeGuideDismissed} disabled={saveState.kind === "pending"}
              onValueChange={show => update({ key: "wakeGuideDismissed", value: !show })} />
          </View>
        </Section>

        <Section token={token} divider title={t("settingsAutomation")}>
          <View testID="settings-task-approval" style={styles.subGroup}>
            <Text style={[styles.optionTitle, { color: foreground }]}>{t("taskApprovalMode")}</Text>
            <Text style={[styles.description, { color: muted }]}>{t("taskApprovalModeDescription")}</Text>
            {approvalOptions}
          </View>
          <SystemPermissionsSection token={token} translate={translate} client={client} schedule={schedule} voice={voice}
            title={t("settingsPermissions")} divider onOpenVoice={() => onOpenSpace("voice")} />
        </Section>

        <Section token={token} divider title={t("settingsConnections")}>
          <GitHubCredentialSection token={token} translate={translate} client={client} schedule={schedule} />
        </Section>

        <Section token={token} divider title={t("settingsAdvanced")}>
          <NavRow token={token} testID="settings-plugins" title={t("settingsFeatures")}
            meta={translate(formatMessage("plugins"))} onPress={() => onOpenSpace("plugins")} />
        </Section>
      </View>
    </ScrollView>
  </View>;
}

const styles = StyleSheet.create({
  space: { flex: 1, gap: 12 },
  scroll: { flex: 1, minHeight: 0 },
  scrollContent: { alignItems: "center", paddingBottom: 12 },
  measure: { width: "100%", maxWidth: 560, gap: 12 },
  nav: { gap: 2 },
  row: { flexDirection: "row", alignItems: "center", gap: 12 },
  subGroup: { gap: 8 },
  rowText: { flex: 1, gap: 4 },
  description: { fontSize: 13, lineHeight: 18 },
  option: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 56, borderRadius: RADIUS.control, paddingHorizontal: 12, paddingVertical: 8 },
  optionText: { flex: 1, gap: 4 },
  optionTitle: { fontSize: 15, fontWeight: "500", lineHeight: 20 },
  radio: { width: 18, height: 18, borderRadius: RADIUS.pill, borderWidth: 1.5, alignItems: "center", justifyContent: "center" },
  radioDot: { width: 8, height: 8, borderRadius: RADIUS.pill },
});
