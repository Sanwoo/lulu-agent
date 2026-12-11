import { TEXT } from "../../font";
import { useState } from "react";
import { Linking, StyleSheet, Text, View } from "react-native";
import { VOICE_PROVIDERS, defaultVoiceIdForProvider, voicePresetsForProvider } from "../models/doubao-voices";
import type { VoiceControl, VoiceView } from "../../../shared/protocol";
import { describeHostError, type BusinessClient } from "../../client";
import { Action, Field, PageHeader, SpacePanels, type SpaceTheme, Toggle } from "../controls";
import { createTranslator } from "../../../shared/i18n/messages";
import { RADIUS } from "../../radius";
import { useVoiceLevel } from "../../voice-level";
import { voiceIsLive, voiceStatus } from "../../voice-status";

export function VoiceSpace({ token, labels, translate, voice, client, wide }: SpaceTheme & {
  voice: VoiceView; client: BusinessClient; wide: boolean;
}) {
  const { state, configuration } = voice;
  const level = useVoiceLevel();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, { key?: string; voice?: string; endpoint?: string }>>({});
  const provider = configuration.providerId;
  const currentDraft = drafts[provider];
  const key = currentDraft?.key ?? "";
  const voiceId = currentDraft?.voice ?? configuration.voiceId;
  const endpoint = currentDraft?.endpoint ?? configuration.endpoint;
  const color = token("foreground");
  const muted = token("muted-foreground");
  const live = voiceIsLive(state);
  const previewing = live && state.purpose === "preview";
  const t = createTranslator(translate);

  function updateDraft(patch: { key?: string; voice?: string; endpoint?: string }) {
    setDrafts(previous => ({ ...previous, [provider]: { ...previous[provider], ...patch } }));
  }

  async function apply(input: VoiceControl) {
    if (saving) return;
    setError("");
    const savingCredential = input.type === "provider" || input.type === "apiKey" || input.type === "voiceId"
      || input.type === "endpoint" || input.type === "clear";
    if (savingCredential) setSaving(true);
    try {
      await client.voice(input);
      if (input.type === "apiKey") updateDraft({ key: "" });
      if (input.type === "voiceId") updateDraft({ voice: undefined });
      if (input.type === "endpoint") updateDraft({ endpoint: undefined });
    } catch (failure) { setError(describeHostError(failure)); }
    if (savingCredential) setSaving(false);
  }

  return (
    <View style={styles.page}>
      <PageHeader title={labels.voice} meta="Voice" token={token} />
      <SpacePanels {...{ wide, token }}>
      <>
        <Text accessibilityRole="header" style={[styles.title, { color }]}>{labels.liveVoice}</Text>
        <View style={[styles.wave, !wide && styles.compactWave]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          {[0.14, 0.24, 0.52, 0.34, 0.82, 0.56, 1, 0.56, 0.82, 0.34, 0.52, 0.24, 0.14].map((ratio, index) => (
            <View key={index} style={[styles.bar, { backgroundColor: token("accent-warm"),
              height: Math.max(6, (wide ? 64 : 48) * ratio * Math.min(1, 0.28 + level * 0.72)) }]} />
          ))}
        </View>
        <Text testID="voice-status" accessibilityLiveRegion="polite" style={{ color }}>{previewing ? t("voicePreviewingStatus") : voiceStatus(state, labels)}</Text>
        <View style={styles.actions}>
          <Action testID="voice-start" token={token} label={live ? labels.endLiveVoice : labels.startLiveVoice} primary
            onPress={() => void apply({ type: live ? "end" : "start" })} disabled={saving || !configuration.hasKey} />
          {live && !previewing ? <>
            <Action token={token} label={state.muted ? labels.unmute : labels.muteMicrophone}
              onPress={() => void apply({ type: "mute", enabled: !state.muted })} />
            <Action token={token} label={labels.interruptPlayback} disabled={state.phase !== "speaking"}
              onPress={() => void apply({ type: "interrupt" })} />
            <Action token={token} label={t("runtimeStartVoiceAgain")} onPress={() => void apply({ type: "restart" })} />
          </> : null}
        </View>
        {error || state.error ? <Text testID="voice-error" selectable accessibilityLiveRegion="polite" style={{ color }}>{error || translate(state.error)}</Text> : null}
        {state.phase === "error" && state.wakeEnabled && configuration.hasKey && !state.wakeNeedsConfiguration
          ? <Action token={token} label={t("voiceRetryWake")} onPress={() => void apply({ type: "retryWake" })} /> : null}
        {state.userTranscript || state.transcript ? <View style={styles.content}>
          <Text accessibilityRole="header" style={{ color }}>{labels.liveTranscript}</Text>
          {state.userTranscript ? <Text selectable style={{ color: muted }}>{state.userTranscript}</Text> : null}
          {state.transcript ? <Text selectable style={{ color }}>{state.transcript}</Text> : null}
        </View> : null}
        <View style={styles.row}>
          <Text style={{ color }}>Hey LULU</Text>
          <Toggle token={token} testID="voice-wake" accessibilityLabel={state.wakeEnabled ? labels.disableHeyLuluWakeup : labels.enableHeyLuluWakeup}
            value={state.wakeEnabled} onValueChange={enabled => void apply({ type: "wake", enabled })} />
        </View>
      </>
      <>
        <Text accessibilityRole="header" style={[styles.title, { color }]}>{t("voiceServiceConfiguration")}</Text>
        <View style={styles.actions}>
          {VOICE_PROVIDERS.map(option => <Action key={option.id} testID={`voice-provider-${option.id}`} token={token}
            label={translate(option.label)} selected={option.id === provider} disabled={saving}
            onPress={() => void apply({ type: "provider", value: option.id })} />)}
        </View>
        <Field testID="voice-key" token={token} label={labels.liveVoiceCredentials} secureTextEntry value={key}
          editable={!saving} onChangeText={value => updateDraft({ key: value })}
          returnKeyType="done" onSubmitEditing={() => { if (key.trim()) void apply({ type: "apiKey", value: key }); }}
          placeholder={configuration.keyHint ?? (configuration.hasKey ? labels.savedSecurelyLeaveBlankToKeep : labels.enterVoiceApiKey)} />
        <View style={styles.actions}>
          <Action testID="voice-save-key" token={token} primary label={labels.saveCredentials} disabled={saving || !key.trim()}
            onPress={() => void apply({ type: "apiKey", value: key })} />
          {configuration.hasKey ? <Action token={token} label={labels.clearCredentials} disabled={saving}
            onPress={() => void apply({ type: "clear" })} /> : null}
          <Action token={token} label={t("officialDocumentation")} onPress={() => {
            const url = VOICE_PROVIDERS.find(option => option.id === provider)?.docsUrl;
            if (url) void Linking.openURL(url).catch(failure => setError(describeHostError(failure)));
          }} />
        </View>
        <Field testID="voice-endpoint" token={token} mono label={labels.voiceEndpoint} value={endpoint} editable={!saving}
          onChangeText={value => updateDraft({ endpoint: value })} keyboardType="url"
          placeholder={configuration.defaultEndpoint}
          returnKeyType="done" onSubmitEditing={() => { if (endpoint.trim() !== configuration.endpoint) void apply({ type: "endpoint", value: endpoint }); }} />
        <View style={styles.actions}>
          <Action testID="voice-save-endpoint" token={token} label={labels.saveEndpoint}
            disabled={saving || endpoint.trim() === configuration.endpoint}
            onPress={() => void apply({ type: "endpoint", value: endpoint })} />
          {configuration.endpoint ? <Action testID="voice-reset-endpoint" token={token} label={labels.resetToDefault} disabled={saving}
            onPress={() => void apply({ type: "endpoint", value: "" })} /> : null}
        </View>
        <Field testID="voice-speaker-id" token={token} mono label={labels.speakerId} value={voiceId} editable={!saving}
          onChangeText={value => updateDraft({ voice: value })} placeholder={defaultVoiceIdForProvider(provider)}
          returnKeyType="done" onSubmitEditing={() => { if (voiceId !== configuration.voiceId) void apply({ type: "voiceId", value: voiceId }); }} />
        <View style={styles.actions}>
          <Action token={token} label={labels.saveSpeakerId} disabled={saving || voiceId === configuration.voiceId}
            onPress={() => void apply({ type: "voiceId", value: voiceId })} />
          <Action token={token} label={labels.resetToDefault} disabled={saving} onPress={() => void apply({ type: "voiceId", value: "" })} />
          <Action testID="voice-preview" token={token} label={t(previewing ? "voiceStopPreview" : live ? "voiceEndAndPreview" : "voicePreviewBtn")}
            disabled={saving || !configuration.hasKey} onPress={() => void apply(previewing ? { type: "end" } : { type: "preview", voiceId })} />
        </View>
        <View style={styles.actions}>
          {voicePresetsForProvider(provider).map(preset => <Action key={preset.id} token={token} label={t(preset.name)}
            disabled={saving} selected={preset.id === (voiceId || defaultVoiceIdForProvider(provider))}
            onPress={() => updateDraft({ voice: preset.id })} />)}
        </View>
      </>
      </SpacePanels>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, gap: 12 },
  content: { gap: 8 }, title: { ...TEXT.sectionTitle },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  wave: { minHeight: 80, alignItems: "center", justifyContent: "center", flexDirection: "row", gap: 8 },
  // 320pt 高的紧凑机首屏要放下「开启 LIVE 语音」，波形压到 48。
  compactWave: { minHeight: 48 },
  bar: { borderRadius: RADIUS.pill, width: 6 },
});
