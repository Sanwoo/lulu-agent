import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { MIOT_REGIONS, type MiotRegion } from "@lulu/contracts";
import { HOME_SOURCE_IDS } from "@lulu/home-devices";
import type { AppLocale } from "../../../shared/i18n/messages";
import type { HomeControl, HomeView } from "../../../shared/protocol";
import { Action, Field, Section, SelectRow, Toggle, type SpaceTheme } from "../controls";

type SourceId = (typeof HOME_SOURCE_IDS)[number];
export type HomeServiceSection = "account" | "sources" | "video" | "ha" | "demo";

const regionLabels: Record<MiotRegion, keyof SpaceTheme["labels"]> = {
  cn: "mainlandChina",
  de: "europe",
  i2: "india",
  ru: "russia",
  sg: "singapore",
  us: "unitedStates",
};

/**
 * Home service binding panel.
 *
 * The form state deliberately lives here: typing an HA URL or token must not
 * re-render the device grid/tile layout in the parent.
 */
export function HomeServices({ view, section, visible, narrowDetail, language, busy, region, setRegion, perform, onStartVideo, onEnableDemo,
  token, labels, translate }: SpaceTheme & {
  view: HomeView; section: HomeServiceSection; visible: boolean; narrowDetail: boolean; language: AppLocale; busy: boolean;
  region: MiotRegion; setRegion: (region: MiotRegion) => void;
  perform: (input: HomeControl, receiptId?: string) => Promise<boolean>;
  onStartVideo: () => void; onEnableDemo: () => void;
}) {
  const [url, setUrl] = useState(view.configuration.haUrl);
  const [accessToken, setAccessToken] = useState("");
  const local = (zh: string, en: string) => language === "zh-CN" ? zh : en;
  const foreground = token("foreground");
  const muted = token("muted-foreground");
  const enabledSources = view.configuration.enabledSources
    ?? Object.fromEntries(HOME_SOURCE_IDS.map(source => [source, view.configuration.mode === source]));
  const savedMiotSelected = view.configuration.hasMiotAccount && region === view.configuration.region;
  const labelOf = (source: SourceId) => source === "direct_miot" ? labels.xiaomiHome
    : source === "simulation" ? labels.offlineDemo : "Home Assistant";
  const title = (text: string) => narrowDetail ? undefined : text;

  function note(text: string) {
    return <Text style={{ color: muted }} selectable>{text}</Text>;
  }

  if (section === "account") return <Section token={token} title={title(labels.xiaomiHomeAccount)}>
    {note(labels.chooseTheSameRegionAsInThe)}
    <SelectRow token={token} testID="home-region" label={local("地区", "Region")} value={labels[regionLabels[region]]}
      selectedId={region} options={MIOT_REGIONS.map(id => ({ id, label: labels[regionLabels[id]], testID: `home-region-${id}` }))}
      onSelect={setRegion} visible={visible} disabled={view.signingIn || busy} />
    {view.signingIn ? <>
      {note(labels.waitingForXiaomiAuthorization)}
      <Action token={token} label={labels.cancelXiaomiSignin} onPress={() => void perform({ type: "miot.cancel" })} />
    </> : <View style={styles.actions}>
      <Action testID="home-miot-login" token={token} primary disabled={busy}
        label={savedMiotSelected ? labels.signInToXiaomiHomeAgain : labels.signInToXiaomiHome}
        onPress={() => void perform({ type: "miot.start", region })} />
      {savedMiotSelected ? <Action token={token} label={labels.signOutOfXiaomiHome} disabled={busy}
        onPress={() => void perform({ type: "miot.logout" })} /> : null}
    </View>}
  </Section>;

  if (section === "sources") return <Section token={token} title={title(labels.homeConnection)}>
    {HOME_SOURCE_IDS.map(source => {
      const status = view.connection.sources?.[source];
      return <View key={source} style={styles.row}>
        <View style={styles.description}><Text style={{ color: foreground }}>{labelOf(source)}</Text>
          {note(status?.error ? translate(status.error) : status?.healthy ? labels.serviceAvailable : labels.notConnected)}
          {status?.diagnostics ? note(JSON.stringify(status.diagnostics)) : null}
        </View>
        <Toggle token={token} testID={`home-source-${source}`} accessibilityLabel={labelOf(source)} disabled={busy || view.signingIn}
          value={Boolean(enabledSources[source])} onValueChange={enabled => void perform({ type: "source", source, enabled })} />
      </View>;
    })}
  </Section>;

  if (section === "video") return <Section token={token} title={title(local("小米视频账号", "Xiaomi video account"))}>
    {note(view.video.auth.authorized ? `${view.video.auth.account} · ${view.video.auth.cameraCount}` : labels.notConnected)}
    {view.video.login.error ? note(view.video.login.error) : null}
    <View style={styles.actions}>
      <Action testID="home-video-login" token={token} label={view.video.auth.authorized ? local("重新登录", "Sign in again") : local("登录小米视频", "Sign in to Xiaomi video")}
        disabled={busy || view.video.login.busy || view.signingIn} onPress={onStartVideo} />
      {view.video.auth.authorized ? <Action token={token} label={local("退出视频账号", "Sign out of Xiaomi video")} disabled={busy}
        onPress={() => void perform({ type: "video.logout" })} /> : null}
    </View>
  </Section>;

  if (section === "ha") return <Section token={token} title={title(labels.connectAHomeAssistantInstance)}>
    <Field testID="home-ha-url" token={token} mono label={labels.homeAssistantServerUrl} keyboardType="url" value={url} onChangeText={setUrl} />
    <Field testID="home-ha-token" token={token} label={labels.longlivedAccessToken} secureTextEntry value={accessToken} onChangeText={setAccessToken}
      placeholder={view.configuration.hasToken ? labels.savedSecurelyLeaveBlankForTheSame : labels.enterToken} />
    <Action testID="home-ha-connect" token={token} primary label={labels.connectHomeAssistant} disabled={busy || !url.trim()}
      onPress={() => void perform({ type: "configure", settings: { mode: "external_ha", haUrl: url.trim(), haToken: accessToken.trim() || undefined,
        enabledSources: { ...enabledSources, external_ha: true } } })
        .then(saved => { if (saved) setAccessToken(""); })} />
  </Section>;

  return <Section token={token} title={title(labels.offlineDemo)}>
    {note(labels.offlineDemoNoRealDevices)}
    <View style={styles.actions}>
      <Action testID="home-simulation" token={token} label={labels.enableDemoDevices} disabled={busy || view.signingIn}
        onPress={onEnableDemo} />
      <Action token={token} label={labels.disableHome} disabled={busy || view.signingIn}
        onPress={() => void perform({ type: "configure", settings: { mode: "disabled" } })} />
    </View>
  </Section>;
}

const styles = StyleSheet.create({
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  description: { flex: 1 },
});
