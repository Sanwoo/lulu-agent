import { TEXT } from "../../font";
import { useEffect, useRef, useState, type RefObject } from "react";
import { Linking, StyleSheet, Text, View } from "react-native";
import { VOICE_PROVIDERS, defaultVoiceIdForProvider, voicePresetsForProvider } from "../models/doubao-voices";
import type { VoiceControl, VoiceView } from "../../../shared/protocol";
import { presentFailure, type BusinessClient, type FailurePresentation } from "../../client";
import { Action, FailureLine, FeedbackLine, Field, NavRow, PageHeader, Section, SelectRow, Workbench, type SpaceTheme } from "../controls";
import { createTranslator, type MessageKey } from "../../../shared/i18n/messages";
import { RADIUS } from "../../radius";
import { useVoiceLevel } from "../../voice-level";
import { voiceIsLive, voiceStatus } from "../../voice-status";
import {
  canPreviewVoice,
  canRetryVoiceWake,
  visibleVoiceRuntimeError,
  voicePermissionNotice,
} from "./voice-permission";

const providerHelp: Record<string, MessageKey> = {
  doubao: "voiceProviderHelpDoubao",
  moss: "voiceProviderHelpMoss",
  openai: "voiceProviderHelpOpenai",
};
const WAVE_RATIOS = [0.14, 0.24, 0.52, 0.34, 0.82, 0.56, 1, 0.56, 0.82, 0.34, 0.52, 0.24, 0.14] as const;

export function VoiceSpace({ token, labels, translate, voice, client, wide, visible, nestedBackRef }: SpaceTheme & {
  voice: VoiceView; client: BusinessClient; wide: boolean; visible: boolean;
  nestedBackRef: RefObject<(() => void) | undefined>;
}) {
  const { state, configuration } = voice;
  const [failure, setFailure] = useState<FailurePresentation>();
  const [saved, setSaved] = useState("");
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [drill, setDrill] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, { key?: string; endpoint?: string }>>({});
  const provider = configuration.providerId;
  const currentDraft = drafts[provider];
  const key = currentDraft?.key ?? "";
  const endpoint = currentDraft?.endpoint ?? configuration.endpoint;
  const color = token("foreground");
  const muted = token("muted-foreground");
  const live = voiceIsLive(state);
  const previewing = live && state.purpose === "preview";
  const permission = state.microphonePermission;
  const permissionNotice = voicePermissionNotice(permission, state.microphonePermissionPending);
  const runtimeError = visibleVoiceRuntimeError(state);
  const t = createTranslator(translate);
  const presets = voicePresetsForProvider(provider);
  const defaultVoiceId = defaultVoiceIdForProvider(provider);
  // 未保存音色时把默认音色视为当前选择，界面不会出现“空选项”。
  const selectedVoiceId = configuration.voiceId.trim() || defaultVoiceId;
  const selectedPreset = presets.find(preset => preset.id === selectedVoiceId);
  const narrowDetail = !wide && drill;
  const showDetail = wide || drill;
  const configVisible = visible && showDetail;

  useEffect(() => {
    if (!visible || wide || !drill) return;
    const back = () => { setFailure(undefined); setDrill(false); };
    nestedBackRef.current = back;
    return () => { if (nestedBackRef.current === back) nestedBackRef.current = undefined; };
  }, [drill, nestedBackRef, visible, wide]);

  useEffect(() => {
    if (!visible) {
      setFailure(undefined);
      setSaved("");
      return;
    }
    if (!saved) return;
    const timer = setTimeout(() => setSaved(""), 2500);
    return () => clearTimeout(timer);
  }, [failure, saved, visible]);

  function updateDraft(patch: { key?: string; endpoint?: string }) {
    setDrafts(previous => ({ ...previous, [provider]: { ...previous[provider], ...patch } }));
  }

  async function apply(input: VoiceControl, success?: string) {
    if (savingRef.current) return;
    setFailure(undefined);
    setSaved("");
    const savingCredential = input.type === "provider" || input.type === "apiKey" || input.type === "voiceId"
      || input.type === "endpoint" || input.type === "clear";
    if (savingCredential) {
      savingRef.current = true;
      setSaving(true);
    }
    try {
      await client.voice(input);
      if (input.type === "apiKey") updateDraft({ key: "" });
      if (input.type === "endpoint") updateDraft({ endpoint: undefined });
      if (success) setSaved(success);
    } catch (error) { setFailure(presentFailure(error, translate)); }
    finally {
      if (savingCredential) {
        savingRef.current = false;
        setSaving(false);
      }
    }
  }

  const problemFailure: FailurePresentation | undefined = failure ?? (runtimeError ? presentFailure(runtimeError, translate) : undefined);

  const index = <>
    <Text accessibilityRole="header" style={[styles.indexTitle, { color }]}>{labels.liveVoice}</Text>
    <VoiceWave token={token} wide={wide} active={visible} />
    <Text testID="voice-status" accessibilityLiveRegion="polite" style={{ color }}>{previewing ? t("voicePreviewingStatus") : voiceStatus(state, labels)}</Text>
    {permissionNotice ? (
      <View testID="voice-permission-notice" style={styles.notice}>
        <Text selectable style={{ color }}>{t(permissionNotice.messageKey)}</Text>
        {permissionNotice.showDeniedHint ? <Text selectable style={{ color: muted }}>{t("voiceMicPermissionDeniedHint")}</Text> : null}
        {permissionNotice.showRequestAction ? (
          <Action testID="voice-request-permission" token={token} label={t("voiceRequestMicrophonePermission")}
            onPress={() => void apply({ type: "retryWake" })}
            disabled={saving || permissionNotice.requestActionDisabled} />
        ) : null}
        {permissionNotice.showSettingsAction ? (
          <Action testID="voice-open-settings" token={token} label={t("voiceOpenSystemSettings")}
            onPress={() => { void Linking.openSettings().catch(error => setFailure(presentFailure(error, translate))); }} />
        ) : null}
      </View>
    ) : null}
    <Text testID="voice-wake-words" style={{ color: muted }}>{t("voiceWakeWords")}</Text>
    {live && !previewing ? (
      <View style={styles.actions}>
        <Action testID="voice-end" token={token} label={labels.endLiveVoice} primary
          onPress={() => void apply({ type: "end" })} disabled={saving} />
        <Action token={token} label={state.muted ? labels.unmute : labels.muteMicrophone}
          onPress={() => void apply({ type: "mute", enabled: !state.muted })} />
        <Action token={token} label={labels.interruptPlayback} disabled={state.phase !== "speaking"}
          onPress={() => void apply({ type: "interrupt" })} />
      </View>
    ) : null}
    {canRetryVoiceWake(state, configuration.hasKey)
      ? <Action token={token} label={t("voiceRetryWake")} onPress={() => void apply({ type: "retryWake" })} /> : null}
    {!showDetail ? <FailureLine token={token} failure={problemFailure} testID="voice-error" t={t} /> : null}
    {!wide ? <NavRow token={token} testID="voice-config" title={t("voiceServiceConfiguration")}
      meta={translate(configuration.providerLabel)} selected={drill} onPress={() => setDrill(true)} /> : null}
    {state.userTranscript || state.transcript ? <View style={styles.content}>
      <Text accessibilityRole="header" style={[styles.subTitle, { color }]}>{labels.liveTranscript}</Text>
      {state.userTranscript ? <Text selectable style={{ color: muted }}>{state.userTranscript}</Text> : null}
      {state.transcript ? <Text selectable style={{ color }}>{state.transcript}</Text> : null}
    </View> : null}
  </>;

  const docsUrl = VOICE_PROVIDERS.find(option => option.id === provider)?.docsUrl;
  const detail = <>
    {showDetail ? <FailureLine token={token} failure={problemFailure} testID="voice-error" t={t} /> : null}
    {saved ? <FeedbackLine token={token} tone="success" message={saved} testID="voice-feedback" t={t} /> : null}
    <Section token={token} title={narrowDetail ? undefined : t("voiceServiceConfiguration")}>
      <SelectRow token={token} testID="voice-provider" label={t("voiceProvider")}
        value={translate(configuration.providerLabel)} selectedId={provider} visible={configVisible} disabled={saving}
        options={VOICE_PROVIDERS.map(option => ({
          id: option.id, label: translate(option.label), testID: `voice-provider-${option.id}`,
        }))}
        onSelect={nextProvider => {
          if (nextProvider !== provider) void apply({ type: "provider", value: nextProvider }, t("settingsSaved"));
        }} />
      {providerHelp[provider] ? <Text style={[styles.description, { color: muted }]}>{t(providerHelp[provider])}</Text> : null}
      <Field testID="voice-key" token={token} label={labels.liveVoiceCredentials} secureTextEntry value={key}
        editable={!saving} onChangeText={value => updateDraft({ key: value })}
        returnKeyType="done" onSubmitEditing={() => { if (key.trim()) void apply({ type: "apiKey", value: key }, t("settingsSaved")); }}
        placeholder={configuration.keyHint ?? (configuration.hasKey ? labels.savedSecurelyLeaveBlankToKeep : labels.enterVoiceApiKey)} />
      <View style={styles.actions}>
        <Action testID="voice-save-key" token={token} primary label={labels.saveCredentials} disabled={saving || !key.trim()}
          onPress={() => void apply({ type: "apiKey", value: key }, t("settingsSaved"))} />
      </View>
    </Section>
    <Section token={token} divider>
      <SelectRow token={token} testID="voice-preset" label={t("voicePreset")}
        value={selectedPreset ? t(selectedPreset.name) : selectedVoiceId}
        selectedId={selectedVoiceId} visible={configVisible} disabled={saving}
        options={presets.map(preset => ({
          id: preset.id, label: t(preset.name), testID: `voice-preset-${provider}-${preset.id}`,
        }))}
        onSelect={presetId => void apply({ type: "voiceId", value: presetId }, t("settingsSaved"))} />
      <View style={styles.actions}>
        <Action testID="voice-preview" token={token} label={t(previewing ? "voiceStopPreview" : live ? "voiceEndAndPreview" : "voicePreviewBtn")}
          disabled={saving || !canPreviewVoice(configuration.hasKey)} onPress={() => void apply(previewing ? { type: "end" } : { type: "preview", voiceId: selectedVoiceId })} />
      </View>
    </Section>
    <View style={styles.actions}>
      <Action token={token} testID="voice-advanced-toggle" label={advanced ? t("hideAdvanced") : t("advancedSettings")}
        selected={advanced} onPress={() => setAdvanced(value => !value)} />
      {advanced ? <Action token={token} label={t("officialDocumentation")} onPress={() => {
        if (docsUrl) void Linking.openURL(docsUrl).catch(error => setFailure(presentFailure(error, translate)));
      }} /> : null}
      {advanced && configuration.hasKey ? <Action token={token} label={labels.clearCredentials} disabled={saving}
        onPress={() => void apply({ type: "clear" }, t("settingsSaved"))} /> : null}
    </View>
    {advanced ? <Section token={token} divider>
      <Field testID="voice-endpoint" token={token} mono label={labels.voiceEndpoint} value={endpoint} editable={!saving}
        onChangeText={value => updateDraft({ endpoint: value })} keyboardType="url"
        placeholder={configuration.defaultEndpoint}
        returnKeyType="done" onSubmitEditing={() => { if (endpoint.trim() !== configuration.endpoint) void apply({ type: "endpoint", value: endpoint }, t("settingsSaved")); }} />
      <View style={styles.actions}>
        <Action testID="voice-save-endpoint" token={token} label={labels.saveEndpoint}
          disabled={saving || endpoint.trim() === configuration.endpoint}
          onPress={() => void apply({ type: "endpoint", value: endpoint }, t("settingsSaved"))} />
        {configuration.endpoint ? <Action testID="voice-reset-endpoint" token={token} label={labels.resetToDefault} disabled={saving}
          onPress={() => void apply({ type: "endpoint", value: "" }, t("settingsSaved"))} /> : null}
      </View>
    </Section> : null}
  </>;

  return (
    <View style={styles.page}>
      {narrowDetail ? null : <PageHeader title={labels.voice} meta="Voice" token={token} />}
      <Workbench wide={wide} token={token} active={narrowDetail}
        indexScrollKey="voice-index" detailScrollKey="voice-detail"
        onBack={() => { setFailure(undefined); setDrill(false); }}
        backLabel={labels.voice} drillTitle={t("voiceServiceConfiguration")}
        index={index} detail={detail} />
    </View>
  );
}

/** 仅波形订阅高频电平，避免声音事件驱动整个语音配置页重渲染。 */
function VoiceWave({ token, wide, active }: { token: SpaceTheme["token"]; wide: boolean; active: boolean }) {
  const level = useVoiceLevel(active);
  return <View style={[styles.wave, !wide && styles.compactWave]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
    {WAVE_RATIOS.map((ratio, i) => (
      <View key={i} style={[styles.bar, { backgroundColor: token("accent-warm"),
        height: Math.max(6, (wide ? 64 : 48) * ratio * Math.min(1, 0.28 + level * 0.72)) }]} />
    ))}
  </View>;
}

const styles = StyleSheet.create({
  page: { flex: 1, gap: 12 },
  content: { gap: 8 },
  notice: { gap: 8 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" },
  description: { fontSize: 13, lineHeight: 18 },
  indexTitle: { ...TEXT.sectionTitle },
  subTitle: { fontSize: 15, fontWeight: "500" },
  wave: { minHeight: 80, alignItems: "center", justifyContent: "center", flexDirection: "row", gap: 8 },
  // 320pt 高的紧凑机首屏要放下状态与操作，波形压到 48。
  compactWave: { minHeight: 48 },
  bar: { borderRadius: RADIUS.pill, width: 6 },
});
