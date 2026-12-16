import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ElementRef } from "react";
import {
  Keyboard, Linking, Platform, Pressable, ScrollView, StatusBar, StyleSheet, Text, TextInput, View,
} from "react-native";
import type { CompatibleApiProtocol } from "@lulu/runtime/agent/llm-providers";
import type { StartupSnapshot } from "../../../shared/protocol";
import { describeHostError, failureMessage, type BusinessClient } from "../../client";
import { Action, Field, PageHeader, SelectRow, type SpaceTheme } from "../controls";
import { fieldRevealOffset } from "./field-reveal";
import { localizeModelCatalog } from "./model-catalog-display";
import { channelForBrand, selectedBrand, selectedChannel } from "./model-selection";
import { RecordRow } from "./RecordRow";
import { MONO_FONT, TEXT } from "../../font";
import { formatMessage } from "../../../shared/i18n/messages";

interface Props extends SpaceTheme {
  client: BusinessClient;
  catalog: StartupSnapshot["models"];
  authorization: StartupSnapshot["modelAuthorization"];
  visible: boolean;
  wide: boolean;
  notice: (message: string) => void;
}

type ModelBrand = StartupSnapshot["models"]["brands"][number];
type ModelChannel = ModelBrand["channels"][number];
type Pane = "left" | "right" | "stack";

const protocolLabels: Record<CompatibleApiProtocol, string> = {
  "openai-completions": "OpenAI Chat Completions",
  "openai-responses": "OpenAI Responses",
  "anthropic-messages": "Anthropic Messages",
};
const protocolOptions = Object.entries(protocolLabels).map(([id, label]) => ({
  id: id as CompatibleApiProtocol, label, testID: `model-protocol-${id}`,
}));

// Android 横屏键盘会占掉大半高度；剩余可用高度不足时先收起页头，把高度让给表单。
const COMPACT_KEYBOARD_ROOM = 300;

export function ModelsSpace({ catalog: source, authorization, client, visible, wide, token, labels, translate, notice }: Props) {
  const catalog = useMemo(() => localizeModelCatalog(source, translate), [source, translate]);
  const [brandId, setBrandId] = useState(catalog.active?.brandId ?? catalog.brands[0]?.brandId);
  const [providerId, setProviderId] = useState<string>();
  const brand = selectedBrand(catalog, brandId);
  const channel = selectedChannel(brand, providerId, catalog.active?.providerId);
  const activeProvider = catalog.active?.providerId;
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [availableHeight, setAvailableHeight] = useState(0);
  const compactKeyboard = Platform.OS === "android" && keyboardOpen && availableHeight > 0
    && availableHeight < COMPACT_KEYBOARD_ROOM;

  useEffect(() => {
    if (!catalog.active) return;
    setBrandId(catalog.active.brandId);
    setProviderId(catalog.active.providerId);
  }, [catalog.active?.brandId, activeProvider]);

  useEffect(() => {
    if (Platform.OS !== "android" || !visible) {
      setKeyboardOpen(false);
      return;
    }
    setKeyboardOpen(Keyboard.isVisible());
    const shown = Keyboard.addListener("keyboardDidShow", () => {
      // 状态栏被系统临时唤出时会挤压横屏表单，键盘展开前重新收起它。
      StatusBar.setHidden(true);
      setKeyboardOpen(true);
    });
    const hidden = Keyboard.addListener("keyboardDidHide", () => setKeyboardOpen(false));
    return () => { shown.remove(); hidden.remove(); };
  }, [visible]);

  function selectBrand(nextBrandId: string) {
    const nextBrand = catalog.brands.find(item => item.brandId === nextBrandId);
    if (!nextBrand) return;
    setBrandId(nextBrand.brandId);
    setProviderId(channelForBrand(nextBrand, catalog.active?.providerId)?.providerId);
  }

  if (!brand || !channel) return null;
  return (
    <View style={styles.space} onLayout={event => setAvailableHeight(event.nativeEvent.layout.height)}>
      {compactKeyboard ? null : <PageHeader title={labels.models} meta="Model" token={token} />}
      <ProviderSettings key={channel.providerId} {...{ catalog, authorization, client, visible, wide, token, labels, translate, notice }}
        brand={brand} channel={channel} onSelectBrand={selectBrand} onSelectChannel={setProviderId} />
    </View>
  );
}

function ProviderSettings({ catalog, authorization, brand, channel, onSelectBrand, onSelectChannel,
  client, visible, wide, token, labels, translate, notice }: Props & {
  brand: ModelBrand; channel: ModelChannel;
  onSelectBrand: (brandId: string) => void; onSelectChannel: (providerId: string) => void;
}) {
  const providerId = channel.providerId;
  const isCustom = providerId === "custom";
  const connected = channel.hasApiKey || channel.hasOAuth;
  const active = catalog.active?.providerId === providerId ? catalog.active.modelId : undefined;
  const flow = authorization?.providerId === providerId ? authorization : null;
  const [key, setKey] = useState("");
  const [endpoint, setEndpoint] = useState(catalog.custom.baseUrl);
  const [protocol, setProtocol] = useState(catalog.custom.api);
  const [defaultModelDraft, setDefaultModelDraft] = useState<string>();
  const defaultModel = defaultModelDraft ?? catalog.custom.modelId;
  const [manualModel, setManualModel] = useState("");
  const [selected, setSelected] = useState<string>();
  const [callback, setCallback] = useState<{ requestId: string; text: string }>();
  const callbackText = callback?.requestId && callback.requestId === flow?.requestId ? callback.text : "";
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const leftScroll = useRef<ElementRef<typeof ScrollView>>(null);
  const rightScroll = useRef<ElementRef<typeof ScrollView>>(null);
  const stackScroll = useRef<ElementRef<typeof ScrollView>>(null);
  const viewports = useRef<Record<Pane, number>>({ left: 0, right: 0, stack: 0 });
  const offsets = useRef<Record<Pane, number>>({ left: 0, right: 0, stack: 0 });
  // 记住聚焦输入框属于左栏还是右栏；窄屏堆叠时两栏共用一个滚动区。
  const focusedRegion = useRef<"left" | "right" | null>(null);
  const color = token("foreground");
  const secondary = token("muted-foreground");
  const border = token("border");

  async function perform(work: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try { await work(); }
    catch (failure) { setError(describeHostError(failure, translate)); }
    setBusy(false);
  }

  useEffect(() => {
    if (!visible || !connected) return;
    let mounted = true;
    setRefreshing(true);
    void client.refreshModels(providerId).catch(failure => {
      if (mounted) setError(describeHostError(failure, translate));
    }).finally(() => { if (mounted) setRefreshing(false); });
    return () => { mounted = false; };
    // A credential saved on this page already refreshes the directory in the host.
  }, [client, providerId, visible]);

  function scrollFor(pane: Pane) {
    return pane === "left" ? leftScroll.current : pane === "right" ? rightScroll.current : stackScroll.current;
  }

  // Android 的 KeyboardAvoidingView 只压缩视口高度，不会把已聚焦的输入框滚到键盘上方；
  // 键盘展开后补一次定位，粘贴菜单才能落在可见的输入框上。
  function revealFocusedField() {
    if (Platform.OS !== "android") return;
    const region = focusedRegion.current;
    const pane: Pane | null = region ? (wide ? region : "stack") : null;
    const scroll = pane ? scrollFor(pane) : null;
    const content = scroll?.getNativeScrollRef();
    const field = TextInput.State.currentlyFocusedInput();
    if (!pane || !scroll || !content || !field) return;
    field.measureLayout(content, (_left, top, _width, height) => {
      if (focusedRegion.current !== region || scrollFor(pane) !== scroll
        || TextInput.State.currentlyFocusedInput() !== field) return;
      const target = fieldRevealOffset({
        top, height, visibleTop: offsets.current[pane], viewport: viewports.current[pane],
      });
      if (target !== undefined) scroll.scrollTo({ y: target, animated: true });
    });
  }

  useLayoutEffect(() => {
    // 分栏与堆叠切换会重建滚动区，旧滚动偏移和视口高度随之失效；
    // 用布局副作用在提交后、新滚动区 onLayout 到达前清空，避免清掉刚测得的布局。
    viewports.current = { left: 0, right: 0, stack: 0 };
    offsets.current = { left: 0, right: 0, stack: 0 };
  }, [wide]);

  useEffect(() => {
    if (!visible) {
      focusedRegion.current = null;
      return;
    }
    if (Platform.OS !== "android") return;
    const shown = Keyboard.addListener("keyboardDidShow", () => requestAnimationFrame(revealFocusedField));
    return () => shown.remove();
    // revealFocusedField 只读写 ref；布局切换时重订阅，让闭包里的 wide 保持最新。
  }, [wide, visible]);

  function focusField(region: "left" | "right") {
    focusedRegion.current = region;
    if (Platform.OS === "android") requestAnimationFrame(revealFocusedField);
  }

  function handlePaneLayout(pane: Pane, height: number) {
    viewports.current[pane] = height;
    if (Platform.OS === "android") requestAnimationFrame(revealFocusedField);
  }

  function handlePaneScroll(pane: Pane, y: number) {
    offsets.current[pane] = y;
  }

  const focusLeft = () => focusField("left");
  const focusRight = () => focusField("right");

  function setModel(modelId: string, manual = false) {
    if (!connected) {
      setSelected(modelId);
      if (manual) setManualModel("");
      notice(formatMessage(manual ? "addPendingModel" : "selectPendingModel", { model: modelId }));
      return;
    }
    void perform(async () => {
      await client.selectModel(providerId, modelId, manual);
      setSelected(undefined);
      if (manual) setManualModel("");
    });
  }

  const modelToSave = selected || (isCustom ? defaultModel.trim() : active ?? channel.defaultModelId);
  const canSave = (channel.hasApiKey || !!key.trim()) && (!isCustom || (!!endpoint.trim() && !!modelToSave));
  function addManualModel() {
    if (manualModel.trim() && !busy && !flow?.running) setModel(manualModel.trim(), true);
  }
  function save() {
    if (busy || flow?.running || !canSave) return;
    void perform(async () => {
      await client.saveModel({ providerId, apiKey: key.trim() || undefined, modelId: modelToSave,
        ...(isCustom ? { custom: { api: protocol, baseUrl: endpoint.trim(), modelId: modelToSave } } : {}), setActive: true });
      if (isCustom) setDefaultModelDraft(value => value === defaultModelDraft ? undefined : value);
      setSelected(undefined);
      setKey("");
    });
  }

  function openLink(url: string, text?: string) {
    void perform(async () => {
      if (text) await client.copyText(text);
      await Linking.openURL(url);
    });
  }

  const authorizationUrl = flow?.url;
  // 认证优先于摘要：首屏先给用户能做的事，再把协议 / 凭证 / 默认模型放到下面。
  // 顺序跟着渠道声明的 authTypes 走，OpenAI / Kimi 的 OAuth 会排在 API Key 前。
  const authBlocks = channel.authTypes.map(type => type === "oauth" ? (
    <View key="oauth" style={styles.authBlock}>
      {/* OAuth 是状态机，不是可枚举配置：保持纵向序列，不能压成记录行。 */}
      <View style={[styles.section, { borderTopColor: border }]}>
        <Text accessibilityRole="header" style={[styles.subheading, { color }]}>{labels.subscriptionSigninOauth}</Text>
        {channel.hasOAuth ? <Text style={{ color: secondary, fontSize: 13 }}>{labels.subscriptionAccountConnected}</Text> : null}
        <View style={styles.chips}>
          <Action token={token} label={channel.hasOAuth ? labels.reauthorize : labels.authentication}
            disabled={busy || flow?.running} onPress={() => void perform(() => client.authorizeModel(providerId))} />
          {channel.hasOAuth ? <Action token={token} label={labels.disconnect} disabled={busy || flow?.running}
            onPress={() => void perform(() => client.removeModelCredential(providerId))} /> : null}
        </View>
      </View>
      {flow ? (
        <View style={styles.authorization}>
          {flow.event.kind === "device_code" ? (
            <>
              <Text style={{ color: secondary }}>{labels.copyTheDeviceCodeBelowThenAuthorize}</Text>
              <Text selectable style={[styles.code, { color }]}>{flow.event.userCode}</Text>
              <Action token={token} label={labels.copyCodeAndOpenBrowser} disabled={busy}
                onPress={() => flow.event.kind === "device_code" && openLink(flow.event.verificationUri, flow.event.userCode)} />
            </>
          ) : (
            <>
              <Text style={{ color: secondary }}>{translate(flow.event.kind === "auth_url" ? flow.event.instructions ?? labels.browserAuthorization : flow.event.message)}</Text>
              {authorizationUrl ? <View style={styles.chips}>
                <Action token={token} label={labels.openSigninPage} disabled={busy} onPress={() => openLink(authorizationUrl)} />
                <Action token={token} label={labels.copyLink} disabled={busy} onPress={() => void perform(() => client.copyText(authorizationUrl))} />
              </View> : null}
              {flow.running && flow.event.kind === "awaiting_callback" ? (
                <>
                  <Field token={token} mono label={labels.ifTheBrowserDidNotRedirectPaste} value={callbackText}
                    onChangeText={text => setCallback({ requestId: flow.requestId, text })}
                    onFocus={focusLeft}
                    placeholder={flow.event.placeholder} keyboardType="url" />
                  <Action token={token} label={labels.submitCallbackUrl} disabled={busy || !callbackText.trim()}
                    onPress={() => {
                      setCallback(undefined);
                      void perform(() => client.submitModelCallback(flow.requestId, callbackText.trim()));
                    }} />
                </>
              ) : null}
            </>
          )}
          {flow.failure ? <Text selectable style={{ color }} accessibilityLiveRegion="polite">{failureMessage(flow.failure, translate)}</Text> : null}
          <Action token={token} label={flow.running ? labels.cancelAuthorization : labels.close}
            onPress={() => void perform(() => client.cancelModelAuthorization(flow.requestId))} />
        </View>
      ) : null}
    </View>
  ) : (
    <View key="api_key" style={styles.authBlock}>
      <Field token={token} label={labels.apiKey} value={key} onChangeText={setKey} secureTextEntry
        onFocus={focusLeft}
        placeholder={channel.hasApiKey ? labels.savedInTheSystemKeychainLeaveBlank : labels.enterApiKey} onSubmitEditing={save} />
      <View style={styles.chips}>
        <Action token={token} label={busy ? labels.saving : labels.saveAndUseModel} disabled={busy || flow?.running || !canSave} primary onPress={save} />
        {channel.hasApiKey ? <Action token={token} label={labels.clearCredentials} disabled={busy || flow?.running}
          onPress={() => void perform(() => client.removeModelCredential(providerId))} /> : null}
      </View>
    </View>
  ));
  const providersLocked = Boolean(authorization?.running) || busy;
  const protocolLabel = isCustom ? protocolLabels[protocol] : channel.protocolLabel;
  const left = <>
        <View>
          <SelectRow token={token} testID="model-provider" label={labels.modelProvider} value={brand.label}
            selectedId={brand.brandId} options={catalog.brands.map(item => ({
              id: item.brandId, label: item.label, testID: `model-provider-${item.brandId}`,
            }))} onSelect={onSelectBrand} visible={visible} disabled={providersLocked} />
          {brand.channels.length > 1 ? (
            <SelectRow token={token} testID="model-channel" label={labels.modelChannel} value={channel.label}
              selectedId={channel.providerId} options={brand.channels.map(item => ({
                id: item.providerId, label: item.label, testID: `model-channel-${item.providerId}`,
              }))} onSelect={onSelectChannel} visible={visible} disabled={providersLocked} />
          ) : null}
        </View>
        <View>
          {brand.channels.length === 1 ? (
            <Text style={[styles.title, { color }]} accessibilityRole="header">{channel.label}</Text>
          ) : null}
          <Text style={[styles.titleMeta, { color: secondary }]} numberOfLines={1}>
            {isCustom ? labels.customEndpoint : channel.baseUrl}
          </Text>
        </View>

        {isCustom ? (
          <>
            <SelectRow token={token} testID="model-protocol" label={labels.apiProtocol} value={protocolLabel}
              selectedId={protocol} options={protocolOptions} onSelect={setProtocol} visible={visible}
              disabled={busy || Boolean(flow?.running)} />
            <Field token={token} mono label={labels.serviceEndpointHttps} value={endpoint} onChangeText={setEndpoint}
              onFocus={focusLeft} keyboardType="url" />
            <Field token={token} mono label={labels.defaultModelId} value={defaultModel} onChangeText={value => {
              setDefaultModelDraft(value);
              setSelected(undefined);
            }} onFocus={focusLeft} />
          </>
        ) : null}
        {authBlocks}

        {/* 可枚举的配置项走记录行：标签 / 值 / 状态三列对齐，行高 44。
            认证动作放在它前面，保证首屏先看到「现在能做什么」。 */}
        <View>
          {isCustom ? null : <RecordRow token={token} label={labels.modelProtocol} value={protocolLabel} tone="muted" />}
          <RecordRow token={token} label={labels.modelCredential}
            value={channel.hasApiKey ? labels.modelSaved : labels.modelNotFilled}
            status={connected ? undefined : labels.modelNeedsSetting} tone={connected ? "muted" : "accent"} />
          <RecordRow token={token} label={labels.modelDefaultModel} mono
            value={active ?? labels.noModelSelected}
            status={active ? labels.inUse : labels.modelConnectFirst} tone={active ? "verified" : "accent"} />
        </View>
        {error ? <Text selectable accessibilityLiveRegion="polite" style={{ color }}>{error}</Text> : null}
  </>;

  const right = <>
        <View style={styles.listHeader}>
          <Text style={[styles.title, { color }]} accessibilityRole="header">{labels.availableModels}</Text>
          <Action token={token} label={refreshing ? labels.refreshing : labels.refresh} disabled={!connected || refreshing || busy}
            onPress={() => { setRefreshing(true); void perform(() => client.refreshModels(providerId)).finally(() => setRefreshing(false)); }} />
        </View>
        {active || catalog.active ? <Text style={{ color: active ? token("foreground") : secondary, fontSize: 13 }}>
          {active ? labels.activeForThisConversation
            : translate(formatMessage("activeModel", { model: catalog.active?.modelId }))}
        </Text> : null}
        {channel.modelsFailure ? <Text selectable style={{ color }} accessibilityLiveRegion="polite">
          {failureMessage(channel.modelsFailure, translate)}
        </Text> : null}
        {!channel.models.length ? <Text style={{ color: secondary, fontSize: 13 }}>{refreshing ? labels.loadingOnlineModels
          : connected ? labels.noModelsReturnedEnterAModelId : labels.connectToLoadAvailableModels}</Text> : null}
        {channel.models.map(model => {
          const chosen = (selected ?? active ?? channel.defaultModelId) === model.id;
          return <Pressable key={model.id} accessibilityRole="button" accessibilityState={{ selected: chosen }}
            style={[styles.model, { borderColor: chosen ? token("accent-warm") : border, backgroundColor: chosen ? token("secondary") : undefined }]}
            disabled={busy || flow?.running} onPress={() => setModel(model.id)}>
            <View style={styles.modelName}>
              <Text numberOfLines={1} style={{ color, fontWeight: "500", fontSize: 15 }}>{model.name}</Text>
              <Text numberOfLines={1} style={[styles.mono, { color: secondary }]}>{model.id}</Text>
            </View>
            {model.reasoning ? <Text style={{ color: secondary, fontSize: 12 }}>{labels.reasoning}</Text> : null}
            {active === model.id ? <Text style={{ color: secondary, fontSize: 12 }}>{labels.inUse}</Text> : null}
          </Pressable>;
        })}
        <Field token={token} mono label={labels.customModelId} value={manualModel} onChangeText={setManualModel}
          onFocus={focusRight}
          testID="custom-extra-model-input" placeholder={labels.enterAModelIdEgGlm5flash} onSubmitEditing={addManualModel} />
        <Action token={token} label={labels.addAndSelect} disabled={!manualModel.trim() || busy || flow?.running}
          testID="add-custom-model-btn" onPress={addManualModel} />
  </>;

  if (!wide) return (
    <ScrollView ref={stackScroll} style={styles.space} contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" automaticallyAdjustKeyboardInsets
      onLayout={event => handlePaneLayout("stack", event.nativeEvent.layout.height)}
      onScroll={event => handlePaneScroll("stack", event.nativeEvent.contentOffset.y)} scrollEventThrottle={16}>
      {left}
      <View style={[styles.stackDivider, { borderColor: border }]} />
      {right}
    </ScrollView>
  );
  return (
    <View style={styles.panes}>
      <ScrollView ref={leftScroll} style={[styles.column, styles.leftColumn]} contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" automaticallyAdjustKeyboardInsets
        onLayout={event => handlePaneLayout("left", event.nativeEvent.layout.height)}
        onScroll={event => handlePaneScroll("left", event.nativeEvent.contentOffset.y)} scrollEventThrottle={16}>{left}</ScrollView>
      <ScrollView ref={rightScroll} style={[styles.column, styles.listColumn, { borderColor: border }]} contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" automaticallyAdjustKeyboardInsets
        onLayout={event => handlePaneLayout("right", event.nativeEvent.layout.height)}
        onScroll={event => handlePaneScroll("right", event.nativeEvent.contentOffset.y)} scrollEventThrottle={16}>{right}</ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  space: { flex: 1, gap: 12 },
  panes: { flex: 1, flexDirection: "row" },
  stackDivider: { borderTopWidth: StyleSheet.hairlineWidth, marginVertical: 8 },
  // 不再用卡片：左栏是记录，右栏是列表，两栏之间只有一道竖 hairline。
  column: { flex: 7, minWidth: 0 },
  leftColumn: { paddingRight: 20 },
  listColumn: { flex: 5, minWidth: 0, borderLeftWidth: StyleSheet.hairlineWidth, paddingLeft: 20 },
  content: { gap: 12, paddingBottom: 12 },
  authBlock: { gap: 8 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" },
  title: { ...TEXT.sectionTitle },
  titleMeta: { fontSize: 12, marginTop: 2 },
  subheading: { fontSize: 15, fontWeight: "500" },
  section: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 12, gap: 8 },
  mono: { fontSize: 12, fontFamily: MONO_FONT },
  authorization: { gap: 8 },
  code: { fontSize: 24, fontWeight: "500", letterSpacing: 2 },
  listHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 },
  model: { minHeight: 44, flexDirection: "row", alignItems: "center", borderBottomWidth: StyleSheet.hairlineWidth, paddingVertical: 8, gap: 8 },
  modelName: { flex: 1, gap: 1 },
});
