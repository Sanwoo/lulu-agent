import { TEXT } from "../../font";
import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View, useColorScheme } from "react-native";
import type { AppPreferences, PreferenceUpdate } from "../../../shared/preferences";
import { describeHostError, type BusinessClient } from "../../client";
import { PageHeader, SelectRow, type SpaceTheme } from "../controls";
import { createTranslator, formatMessage, type MessageKey, type AppLocale } from "../../../shared/i18n/messages";
import { RADIUS } from "../../radius";

const appearance = ["system", "light", "dark"] as const;
const languages = ["system", "zh-CN", "en-US"] as const;
const approvals: ReadonlyArray<{ id: AppPreferences["taskApprovalMode"]; title: MessageKey; detail: MessageKey }> = [
  { id: "ask", title: "taskApprovalAsk", detail: "taskApprovalAskDescription" },
  { id: "local_auto", title: "taskApprovalLocalAuto", detail: "taskApprovalLocalAutoDescription" },
  { id: "yolo", title: "taskApprovalYolo", detail: "taskApprovalYoloDescription" },
] as const;

export function SettingsSpace({ token, translate, client, preferences, language, wide, visible }: SpaceTheme & {
  client: BusinessClient; preferences: AppPreferences; language: AppLocale; wide: boolean; visible: boolean;
}) {
  const [error, setError] = useState("");
  const colorScheme = useColorScheme();
  const currentAppearance = preferences.appearance === "system" ? colorScheme : preferences.appearance;
  const t = createTranslator(translate);
  const languageLabels = [t("systemDefault"), "简体中文", "English"];
  const appearanceLabels = [t("systemDefault"), t("appearanceOptionLight"), t("appearanceOptionDark")];
  const active = (value: string) => translate(formatMessage("currentlyActive", { value }));
  const foreground = token("foreground");
  const muted = token("muted-foreground");
  const border = token("border");

  function update(change: PreferenceUpdate) {
    setError("");
    void client.updatePreference(change).catch(failure => setError(describeHostError(failure)));
  }

  function radioDot(selected: boolean) {
    return <View style={[styles.radio, { borderColor: selected ? token("accent-warm") : token("muted-foreground") }]}>
      {selected ? <View style={[styles.radioDot, { backgroundColor: token("accent-warm") }]} /> : null}
    </View>;
  }

  // 任务审批三项的差异全在说明里，必须并排比较，所以继续用带描述的单选列表；
  // 外观与语言只关心当前值，各占一行 Select。
  const approvalOptions = approvals.map(({ id, title, detail }) => {
    const selected = preferences.taskApprovalMode === id;
    return <Pressable key={id} testID={`task-approval-${id}`} accessibilityRole="radio" accessibilityState={{ checked: selected }}
      onPress={() => update({ key: "taskApprovalMode", value: id })}
      style={[styles.option, { backgroundColor: token(selected ? "secondary" : "transparent") }]}>
      <View style={styles.optionText}>
        <Text style={[styles.optionTitle, { color: foreground }]}>{t(title)}</Text>
        <Text style={[styles.description, { color: muted }]}>{t(detail)}</Text>
      </View>
      {radioDot(selected)}
    </Pressable>;
  });

  const preferencesForm = <View style={styles.fields}>
    <View style={styles.field}>
      <SelectRow token={token} testID="settings-appearance" label={t("appearance")} selectedId={preferences.appearance} visible={visible}
        value={appearanceLabels[appearance.indexOf(preferences.appearance)]}
        options={appearance.map((id, index) => ({ id, label: appearanceLabels[index], testID: `appearance-${id}` }))}
        onSelect={value => update({ key: "appearance", value })} />
      {preferences.appearance === "system"
        ? <Text style={[styles.description, { color: muted }]}>{active(appearanceLabels[currentAppearance === "dark" ? 2 : 1])}</Text> : null}
      <Text style={[styles.description, { color: muted }]}>{t("appearanceDescription")}</Text>
    </View>
    <View style={styles.field}>
      <SelectRow token={token} testID="settings-language" label={t("language")} selectedId={preferences.language} visible={visible}
        value={languageLabels[languages.indexOf(preferences.language)]}
        options={languages.map((id, index) => ({ id, label: languageLabels[index], testID: `language-${id}` }))}
        onSelect={value => update({ key: "language", value })} />
      {preferences.language === "system"
        ? <Text style={[styles.description, { color: muted }]}>{active(languageLabels[language === "en-US" ? 2 : 1])}</Text> : null}
      <Text style={[styles.description, { color: muted }]}>{t("languageDescription")}</Text>
    </View>
  </View>;

  function approvalSection(divider: boolean) {
    return <View style={[styles.section, divider && [styles.sectionDivider, { borderColor: border }]]}>
      <View style={styles.sectionHeader}>
        <Text accessibilityRole="header" style={[styles.sectionTitle, { color: foreground }]}>{t("taskApprovalMode")}</Text>
        <Text style={[styles.description, { color: muted }]}>{t("taskApprovalModeDescription")}</Text>
      </View>
      {approvalOptions}
    </View>;
  }

  return <View style={styles.space}>
    <PageHeader title={translate(formatMessage("settings"))} meta="Settings" token={token} />
    {error ? <Text selectable testID="preference-error" accessibilityLiveRegion="polite" style={{ color: foreground }}>{error}</Text> : null}
    {wide ? <View style={styles.columns}>
      <ScrollView style={styles.column} contentContainerStyle={styles.content}>{preferencesForm}</ScrollView>
      <ScrollView style={[styles.column, styles.rightColumn, { borderColor: border }]} contentContainerStyle={styles.content}>
        {approvalSection(false)}
      </ScrollView>
    </View> : <ScrollView contentContainerStyle={styles.stack}>
      {preferencesForm}
      {approvalSection(true)}
    </ScrollView>}
  </View>;
}

const styles = StyleSheet.create({
  space: { flex: 1, gap: 12 },
  columns: { flex: 1, flexDirection: "row" },
  column: { flex: 1, minWidth: 0 },
  rightColumn: { borderLeftWidth: StyleSheet.hairlineWidth, paddingLeft: 20 },
  content: { paddingRight: 20, paddingBottom: 20 },
  stack: { paddingBottom: 12 },
  fields: { gap: 16 },
  field: { gap: 4 },
  section: { gap: 12, paddingVertical: 2 },
  sectionDivider: { borderTopWidth: StyleSheet.hairlineWidth, marginTop: 16, paddingTop: 16 },
  sectionHeader: { gap: 4 },
  sectionTitle: { ...TEXT.sectionTitle },
  description: { fontSize: 13, lineHeight: 18 },
  option: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 56, borderRadius: RADIUS.control, paddingHorizontal: 12, paddingVertical: 8 },
  optionText: { flex: 1, gap: 4 },
  optionTitle: { fontSize: 15, fontWeight: "500" },
  radio: { width: 18, height: 18, borderRadius: RADIUS.pill, borderWidth: 1.5, alignItems: "center", justifyContent: "center" },
  radioDot: { width: 8, height: 8, borderRadius: RADIUS.pill },
});
