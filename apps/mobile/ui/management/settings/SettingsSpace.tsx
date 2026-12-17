import { useEffect, useState, type RefObject } from "react";
import { Pressable, StyleSheet, Text, View, useColorScheme } from "react-native";
import type { AppPreferences, PreferenceUpdate } from "../../../shared/preferences";
import { describeHostError, type BusinessClient } from "../../client";
import { IndexCaption, NavRow, PageHeader, Section, SelectRow, Workbench, type SpaceTheme } from "../controls";
import { createTranslator, formatMessage, type MessageKey, type AppLocale } from "../../../shared/i18n/messages";
import { RADIUS } from "../../radius";

const appearance = ["system", "light", "dark"] as const;
const languages = ["system", "zh-CN", "en-US"] as const;
const approvals: ReadonlyArray<{ id: AppPreferences["taskApprovalMode"]; title: MessageKey; detail: MessageKey }> = [
  { id: "ask", title: "taskApprovalAsk", detail: "taskApprovalAskDescription" },
  { id: "local_auto", title: "taskApprovalLocalAuto", detail: "taskApprovalLocalAutoDescription" },
  { id: "yolo", title: "taskApprovalYolo", detail: "taskApprovalYoloDescription" },
] as const;

type SettingsSection = "appearance" | "language" | "approval";

export function SettingsSpace({ token, translate, client, preferences, language, wide, visible, nestedBackRef }: SpaceTheme & {
  client: BusinessClient; preferences: AppPreferences; language: AppLocale; wide: boolean; visible: boolean;
  nestedBackRef: RefObject<(() => void) | undefined>;
}) {
  const [section, setSection] = useState<SettingsSection>("appearance");
  const [drill, setDrill] = useState(false);
  const [error, setError] = useState("");
  const colorScheme = useColorScheme();
  const currentAppearance = preferences.appearance === "system" ? colorScheme : preferences.appearance;
  const t = createTranslator(translate);
  const languageLabels = [t("systemDefault"), "简体中文", "English"];
  const appearanceLabels = [t("systemDefault"), t("appearanceOptionLight"), t("appearanceOptionDark")];
  const active = (value: string) => translate(formatMessage("currentlyActive", { value }));
  const foreground = token("foreground");
  const muted = token("muted-foreground");
  const narrowDetail = !wide && drill;
  const showDetail = wide || drill;
  const sectionTitles: Record<SettingsSection, string> = {
    appearance: t("appearance"), language: t("language"), approval: t("taskApprovalMode"),
  };
  const approvalTitle = t(approvals.find(item => item.id === preferences.taskApprovalMode)?.title ?? approvals[0].title);

  function update(change: PreferenceUpdate) {
    setError("");
    void client.updatePreference(change).catch(failure => setError(describeHostError(failure)));
  }

  function openSection(next: SettingsSection) {
    setError("");
    setSection(next);
    if (!wide) setDrill(true);
  }

  useEffect(() => {
    if (!visible || wide || !drill) return;
    const back = () => { setError(""); setDrill(false); };
    nestedBackRef.current = back;
    return () => { if (nestedBackRef.current === back) nestedBackRef.current = undefined; };
  }, [drill, nestedBackRef, visible, wide]);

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

  const appearanceContent = <Section token={token} title={narrowDetail ? undefined : t("appearance")}>
    <SelectRow token={token} testID="settings-appearance-select" label={t("appearance")} selectedId={preferences.appearance}
      visible={visible && showDetail}
      value={appearanceLabels[appearance.indexOf(preferences.appearance)]}
      options={appearance.map((id, index) => ({ id, label: appearanceLabels[index], testID: `appearance-${id}` }))}
      onSelect={value => update({ key: "appearance", value })} />
    {preferences.appearance === "system"
      ? <Text style={[styles.description, { color: muted }]}>{active(appearanceLabels[currentAppearance === "dark" ? 2 : 1])}</Text> : null}
    <Text style={[styles.description, { color: muted }]}>{t("appearanceDescription")}</Text>
  </Section>;

  const languageContent = <Section token={token} title={narrowDetail ? undefined : t("language")}>
    <SelectRow token={token} testID="settings-language-select" label={t("language")} selectedId={preferences.language}
      visible={visible && showDetail}
      value={languageLabels[languages.indexOf(preferences.language)]}
      options={languages.map((id, index) => ({ id, label: languageLabels[index], testID: `language-${id}` }))}
      onSelect={value => update({ key: "language", value })} />
    {preferences.language === "system"
      ? <Text style={[styles.description, { color: muted }]}>{active(languageLabels[language === "en-US" ? 2 : 1])}</Text> : null}
    <Text style={[styles.description, { color: muted }]}>{t("languageDescription")}</Text>
  </Section>;

  const approvalContent = <Section token={token} title={narrowDetail ? undefined : t("taskApprovalMode")}
    description={t("taskApprovalModeDescription")}>
    {approvalOptions}
  </Section>;

  const index = <>
    <IndexCaption token={token}>{t("settingsSections")}</IndexCaption>
    <View style={styles.nav}>
      <NavRow token={token} testID="settings-appearance" title={t("appearance")}
        meta={appearanceLabels[appearance.indexOf(preferences.appearance)]}
        selected={section === "appearance"} onPress={() => openSection("appearance")} />
      <NavRow token={token} testID="settings-language" title={t("language")}
        meta={languageLabels[languages.indexOf(preferences.language)]}
        selected={section === "language"} onPress={() => openSection("language")} />
      <NavRow token={token} testID="settings-task-approval" title={t("taskApprovalMode")} meta={approvalTitle}
        selected={section === "approval"} onPress={() => openSection("approval")} />
    </View>
  </>;

  return <View style={styles.space}>
    {narrowDetail ? null : <PageHeader title={translate(formatMessage("settings"))} meta="Settings" token={token} />}
    {error ? <Text selectable testID="preference-error" accessibilityLiveRegion="polite" style={{ color: foreground }}>{error}</Text> : null}
    <Workbench wide={wide} token={token} active={narrowDetail}
      indexScrollKey="settings-index" detailScrollKey={section}
      onBack={() => { setError(""); setDrill(false); }}
      backLabel={t("settings")} drillTitle={sectionTitles[section]}
      index={index} detail={section === "appearance" ? appearanceContent : section === "language" ? languageContent : approvalContent} />
  </View>;
}

const styles = StyleSheet.create({
  space: { flex: 1, gap: 12 },
  nav: { gap: 2 },
  description: { fontSize: 13, lineHeight: 18 },
  option: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 56, borderRadius: RADIUS.control, paddingHorizontal: 12, paddingVertical: 8 },
  optionText: { flex: 1, gap: 4 },
  optionTitle: { fontSize: 15, fontWeight: "500", lineHeight: 20 },
  radio: { width: 18, height: 18, borderRadius: RADIUS.pill, borderWidth: 1.5, alignItems: "center", justifyContent: "center" },
  radioDot: { width: 8, height: 8, borderRadius: RADIUS.pill },
});
