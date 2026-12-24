import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ElementRef, type RefObject } from "react";
import {
  Keyboard, Linking, Platform, Pressable, ScrollView, StatusBar, StyleSheet, Text, TextInput, View,
} from "react-native";
import type { CompatibleApiProtocol } from "@lulu/runtime/agent/llm-providers";
import type { StartupSnapshot } from "../../../shared/protocol";
import { presentFailure, type BusinessClient, type FailurePresentation } from "../../client";
import { Action, FeedbackLine, Field, IndexCaption, NavRow, PageHeader, Section, SelectRow, Workbench, type SpaceTheme } from "../controls";
import { fieldRevealOffset } from "./field-reveal";
import { localizeModelCatalog, MODEL_LABELS } from "./model-catalog-display";
import { channelForBrand, groupModelBrands, modelFieldVisibility, selectedBrand, selectedChannel } from "./model-selection";
import { RecordRow } from "./RecordRow";
import { MONO_FONT, TEXT } from "../../font";
import { RADIUS } from "../../radius";
import { createTranslator, formatMessage } from "../../../shared/i18n/messages";

interface Props extends SpaceTheme {
  client: BusinessClient;
  catalog: StartupSnapshot["models"];
  authorization: StartupSnapshot["modelAuthorization"];
  visible: boolean;
  wide: boolean;
  notice: (message: string) => void;
  nestedBackRef: RefObject<(() => void) | undefined>;
}

type ModelBrand = StartupSnapshot["models"]["brands"][number];
type ModelChannel = ModelBrand["channels"][number];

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

export function ModelsSpace({ catalog: source, authorization, client, visible, wide, token, labels, translate, notice, nestedBackRef }: Props) {
  const catalog = useMemo(() => localizeModelCatalog(source, translate), [source, translate]);
  const [brandId, setBrandId] = useState(catalog.active?.brandId ?? catalog.brands[0]?.brandId);
  const [providerId, setProviderId] = useState<string>();
  const [drill, setDrill] = useState(false);
  const [busy, setBusy] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const brand = selectedBrand(catalog, brandId);
  const channel = selectedChannel(brand, providerId, catalog.active?.providerId);
  const activeProvider = catalog.active?.providerId;
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [availableHeight, setAvailableHeight] = useState(0);
  const compactKeyboard = Platform.OS === "android" && keyboardOpen && availableHeight > 0
    && availableHeight < COMPACT_KEYBOARD_ROOM;
  const detailScroll = useRef<ElementRef<typeof ScrollView>>(null);
  const viewport = useRef(0);
  const offset = useRef(0);
  const focused = useRef(false);
  const narrowDetail = !wide && drill;
  const groups = useMemo(() => groupModelBrands(catalog), [catalog]);

  useEffect(() => {
    if (!catalog.active) return;
    setBrandId(catalog.active.brandId);
    setProviderId(catalog.active.providerId);
  }, [catalog.active?.brandId, activeProvider]);

  useEffect(() => {
    if (brand && groups.others.some(item => item.brandId === brand.brandId)) setMoreOpen(true);
  }, [brand?.brandId, groups]);

  useEffect(() => { setBusy(false); }, [channel?.providerId]);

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

  useLayoutEffect(() => {
    viewport.current = 0;
    offset.current = 0;
  }, [wide]);

  useEffect(() => {
    if (!visible) {
      focused.current = false;
      return;
    }
    if (Platform.OS !== "android") return;
    const shown = Keyboard.addListener("keyboardDidShow", () => requestAnimationFrame(revealFocusedField));
    return () => shown.remove();
    // revealFocusedField 只读写 ref；布局切换时重订阅，让闭包里的 wide 保持最新。
  }, [wide, visible]);

  useEffect(() => {
    if (!visible || wide || !drill) return;
    const back = () => setDrill(false);
    nestedBackRef.current = back;
    return () => { if (nestedBackRef.current === back) nestedBackRef.current = undefined; };
  }, [drill, nestedBackRef, visible, wide]);

  function revealFocusedField() {
    if (Platform.OS !== "android") return;
    const scroll = detailScroll.current;
    const content = scroll?.getNativeScrollRef();
    const field = TextInput.State.currentlyFocusedInput();
    if (!scroll || !content || !field || !focused.current) return;
    field.measureLayout(content, (_left, top, _width, height) => {
      if (!focused.current || detailScroll.current !== scroll || TextInput.State.currentlyFocusedInput() !== field) return;
      const target = fieldRevealOffset({ top, height, visibleTop: offset.current, viewport: viewport.current });
      if (target !== undefined) scroll.scrollTo({ y: target, animated: true });
    });
  }

  function focusField() {
    focused.current = true;
    if (Platform.OS === "android") requestAnimationFrame(revealFocusedField);
  }

  function handleDetailLayout(height: number) {
    viewport.current = height;
    if (Platform.OS === "android") requestAnimationFrame(revealFocusedField);
  }

  function handleDetailScroll(y: number) {
    offset.current = y;
  }

  function selectBrand(nextBrandId: string) {
    const nextBrand = catalog.brands.find(item => item.brandId === nextBrandId);
    if (!nextBrand) return;
    setBrandId(nextBrand.brandId);
    setProviderId(channelForBrand(nextBrand, catalog.active?.providerId)?.providerId);
  }

  function openBrand(nextBrandId: string) {
    if (nextBrandId === brand?.brandId) {
      if (!wide) setDrill(true);
      return;
    }
    const nextBrand = catalog.brands.find(item => item.brandId === nextBrandId);
    selectBrand(nextBrandId);
    if (!wide && (nextBrand?.channels.length ?? 1) <= 1) setDrill(true);
  }

  function openChannel(nextProviderId: string) {
    setProviderId(nextProviderId);
    if (!wide) setDrill(true);
  }

  if (!brand || !channel) return null;
  const t = createTranslator(translate);
  const providersLocked = Boolean(authorization?.running) || busy;

  const brandRows = (items: ModelBrand[]) => items.map(item => {
    const activeBrand = item.brandId === brand.brandId;
    const meta = item.brandId === catalog.active?.brandId ? t("modelCurrent")
      : item.configured ? t("modelConfigured") : t("modelNotConfigured");
    return <Fragment key={item.brandId}>
      <NavRow token={token} testID={`model-provider-${item.brandId}`} title={item.label} meta={meta}
        selected={activeBrand} disabled={providersLocked} onPress={() => openBrand(item.brandId)} />
      {activeBrand && item.channels.length > 1 ? item.channels.map(itemChannel =>
        <NavRow key={itemChannel.providerId} token={token} nested testID={`model-channel-${itemChannel.providerId}`}
          title={itemChannel.label} selected={itemChannel.providerId === channel.providerId}
          disabled={providersLocked} onPress={() => openChannel(itemChannel.providerId)} />) : null}
    </Fragment>;
  });

  const index = <>
    <IndexCaption token={token}>{labels.modelProvider}</IndexCaption>
    <View style={styles.nav}>
      {groups.configured.length ? <>
        <IndexCaption token={token}>{t("modelGroupConfigured")}</IndexCaption>
        {brandRows(groups.configured)}
      </> : null}
      {groups.recommended.length ? <>
        <IndexCaption token={token}>{t("recommended")}</IndexCaption>
        {brandRows(groups.recommended)}
      </> : null}
      {groups.others.length ? <>
        <Action token={token} testID="model-more-providers" compact
          label={moreOpen ? `${t("hideMoreProviders")} · ${groups.others.length}` : `${t("moreProviders")} · ${groups.others.length}`}
          selected={moreOpen} onPress={() => setMoreOpen(value => !value)} />
        {moreOpen ? brandRows(groups.others) : null}
      </> : null}
    </View>
  </>;

  return (
    <View style={styles.space} onLayout={event => setAvailableHeight(event.nativeEvent.layout.height)}>
      {compactKeyboard || narrowDetail ? null : <PageHeader title={labels.models} meta="Model" token={token} />}
      <Workbench wide={wide} token={token} active={narrowDetail} hideDrillHeader={compactKeyboard}
        indexTestID="model-index" indexScrollKey={`model-index:${moreOpen}`} detailScrollKey={`${brand.brandId}:${channel.providerId}`}
        onBack={() => setDrill(false)} backLabel={labels.models} drillTitle={brand.label}
        index={index} detailRef={detailScroll} onDetailLayout={handleDetailLayout} onDetailScroll={handleDetailScroll}
        detail={<ProviderSettings key={channel.providerId} {...{ catalog, authorization, client, visible, wide, token, labels, translate, notice, busy, setBusy }}
          brand={brand} channel={channel} narrowDetail={narrowDetail} onFocusField={focusField} />} />
    </View>
  );
}

function ProviderSettings({ catalog, authorization, brand, channel, client, visible, wide, token, labels, translate, notice, narrowDetail, onFocusField, busy, setBusy }: {
  catalog: Props["catalog"]; authorization: Props["authorization"]; brand: ModelBrand; channel: ModelChannel;
  client: BusinessClient; visible: boolean; wide: boolean; token: SpaceTheme["token"]; labels: SpaceTheme["labels"];
  translate: SpaceTheme["translate"]; notice: (message: string) => void; narrowDetail: boolean; onFocusField: () => void;
  busy: boolean; setBusy: (busy: boolean) => void;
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
  const [advanced, setAdvanced] = useState(false);
  const [callback, setCallback] = useState<{ requestId: string; text: string }>();
  const callbackText = callback?.requestId && callback.requestId === flow?.requestId ? callback.text : "";
  const [refreshing, setRefreshing] = useState(false);
  const [failure, setFailure] = useState<FailurePresentation>();
  const operation = useRef<symbol | undefined>(undefined);
  const canceling = useRef<string | undefined>(undefined);
  const mounted = useRef(true);
  const color = token("foreground");
  const secondary = token("muted-foreground");
  const border = token("border");
  const t = createTranslator(translate);
  const failureLabels = { show: t("showDiagnostics"), hide: t("hideDiagnostics") };

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  function fail(error: unknown) {
    if (mounted.current) setFailure(presentFailure(error, translate));
  }

  function perform(work: () => Promise<unknown>): Promise<void> | undefined {
    if (operation.current) return undefined;
    const request = Symbol();
    operation.current = request;
    setBusy(true);
    setFailure(undefined);
    return (async () => {
      try {
        await work();
      } catch (error) {
        if (mounted.current && operation.current === request) fail(error);
      } finally {
        if (operation.current === request) {
          operation.current = undefined;
          if (mounted.current) setBusy(false);
        }
      }
    })();
  }

  async function cancelAuthorization(requestId: string) {
    if (canceling.current === requestId) return;
    canceling.current = requestId;
    setFailure(undefined);
    try {
      await client.cancelModelAuthorization(requestId);
    } catch (error) {
      fail(error);
    } finally {
      if (canceling.current === requestId) canceling.current = undefined;
    }
  }

  useEffect(() => {
    if (!visible || !connected) return;
    let mounted = true;
    setRefreshing(true);
    void client.refreshModels(providerId).catch(error => {
      if (mounted) setFailure(presentFailure(error, translate));
    }).finally(() => { if (mounted) setRefreshing(false); });
    return () => { mounted = false; };
    // A credential saved on this page already refreshes the directory in the host.
  }, [client, providerId, visible]);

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

  const chosenModel = isCustom
    ? selected || defaultModel.trim()
    : selected || active || channel.defaultModelId || manualModel.trim();
  const visibility = modelFieldVisibility({
    isCustom, connected, advanced,
    modelCount: channel.models.length,
    hasSavedOrDefaultModel: Boolean(active || channel.defaultModelId),
  });
  const canSave = (channel.hasApiKey || !!key.trim()) && (isCustom ? (!!endpoint.trim() && !!chosenModel) : !!chosenModel);

  function addManualModel() {
    if (manualModel.trim() && !busy && !flow?.running) setModel(manualModel.trim(), true);
  }
  function save() {
    if (busy || flow?.running || !canSave) return;
    void perform(async () => {
      await client.saveModel({ providerId, apiKey: key.trim() || undefined, modelId: chosenModel,
        ...(isCustom ? { custom: { api: protocol, baseUrl: endpoint.trim(), modelId: chosenModel } } : {}), setActive: true });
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

  function openKeyHelp(url: string) {
    void Linking.openURL(url).catch(error => fail(error));
  }

  const keyUrl = isCustom ? undefined : MODEL_LABELS.brands[brand.brandId]?.keyUrl;
  const keyHelp = keyUrl ? <Action token={token} testID={`model-key-help-${brand.brandId}`} label={t("getApiKey")}
    onPress={() => openKeyHelp(keyUrl)} /> : null;
  const authorizationUrl = flow?.url;
  const flowFailure = flow?.failure ? presentFailure(flow.failure, translate) : undefined;
  // 认证优先于摘要：首屏先给用户能做的事，再把协议 / 凭证 / 默认模型放到下面。
  // 顺序跟着渠道声明的 authTypes 走，OpenAI / Kimi 的 OAuth 会排在 API Key 前。
  const authBlocks = channel.authTypes.map(type => type === "oauth" ? (
    <View key="oauth" style={styles.authBlock}>
      {/* OAuth 是状态机，不是可枚举配置：保持纵向序列，不能压成记录行。 */}
      <Text accessibilityRole="header" style={[styles.subheading, { color }]}>{labels.subscriptionSigninOauth}</Text>
      {channel.hasOAuth ? <Text style={{ color: secondary, fontSize: 13 }}>{labels.subscriptionAccountConnected}</Text> : null}
      <View style={styles.chips}>
        <Action token={token} label={channel.hasOAuth ? labels.reauthorize : labels.authentication}
          disabled={busy || flow?.running} onPress={() => void perform(() => client.authorizeModel(providerId))} />
        {channel.hasOAuth && advanced ? <Action token={token} label={labels.disconnect} disabled={busy || flow?.running}
          onPress={() => void perform(() => client.removeModelCredential(providerId))} /> : null}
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
                    onFocus={onFocusField}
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
          {flowFailure ? <FeedbackLine token={token} tone="error" message={flowFailure.message}
            diagnostic={flowFailure.diagnostic} testID={`model-flow-error-${providerId}`} labels={failureLabels} /> : null}
          <Action token={token} label={flow.running ? labels.cancelAuthorization : labels.close}
            onPress={() => void cancelAuthorization(flow.requestId)} />
        </View>
      ) : null}
    </View>
  ) : (
    <View key="api_key" style={styles.authBlock}>
      <Field token={token} label={labels.apiKey} value={key} onChangeText={setKey} secureTextEntry
        onFocus={onFocusField}
        placeholder={channel.hasApiKey ? labels.savedInTheSystemKeychainLeaveBlank : labels.enterApiKey} onSubmitEditing={save} />
      {visibility.showModelIdInAuth ? <>
        <Field token={token} mono testID="custom-extra-model-input" label={t("modelIdField")} value={manualModel}
          onChangeText={setManualModel} onFocus={onFocusField} placeholder={labels.enterAModelIdEgGlm5flash}
          onSubmitEditing={save} />
        {!manualModel.trim() ? <Text style={{ color: secondary, fontSize: 13 }}>{t("modelIdRequiredHint")}</Text> : null}
      </> : null}
      <View style={styles.chips}>
        <Action token={token} label={busy ? labels.saving : labels.saveAndUseModel} disabled={busy || flow?.running || !canSave} primary onPress={save} />
        {channel.hasApiKey && advanced ? <Action token={token} label={labels.clearCredentials} disabled={busy || flow?.running}
          onPress={() => void perform(() => client.removeModelCredential(providerId))} /> : null}
        {keyHelp}
      </View>
    </View>
  ));
  const protocolLabel = isCustom ? protocolLabels[protocol] : channel.protocolLabel;

  return <>
    <View>
      {narrowDetail ? null : <Text accessibilityRole="header" style={[styles.title, { color }]}>{brand.label}</Text>}
      <Text style={[styles.titleMeta, { color: secondary }]} numberOfLines={1}>
        {`${channel.label}${isCustom ? ` · ${labels.customEndpoint}` : ""}`}
      </Text>
      {channel.hint ? <Text style={[styles.hintText, { color: secondary }]}>{channel.hint}</Text> : null}
    </View>

    <Action token={token} testID="model-advanced-toggle" label={advanced ? t("hideAdvanced") : t("advancedSettings")}
      selected={advanced} onPress={() => setAdvanced(value => !value)} />

    {visibility.showProtocolSelect ? <SelectRow token={token} testID="model-protocol" label={labels.apiProtocol} value={protocolLabel}
      selectedId={protocol} options={protocolOptions} onSelect={setProtocol} visible={visible && (wide || narrowDetail)}
      disabled={busy || Boolean(flow?.running)} /> : null}
    {visibility.showEndpoint ? <Field token={token} mono label={labels.serviceEndpointHttps} value={endpoint} onChangeText={setEndpoint}
      onFocus={onFocusField} keyboardType="url" /> : null}
    {visibility.showDefaultModelField ? <Field token={token} mono label={labels.defaultModelId} value={defaultModel} onChangeText={value => {
      setDefaultModelDraft(value);
      setSelected(undefined);
    }} onFocus={onFocusField} /> : null}
    {authBlocks}
    {failure ? <FeedbackLine token={token} tone="error" message={failure.message} diagnostic={failure.diagnostic}
      testID={`model-error-${providerId}`} labels={failureLabels} /> : null}

    {/* 可枚举的配置项走记录行：标签 / 值 / 状态三列对齐，行高 44。
        认证动作放在它前面，保证首屏先看到「现在能做什么」。 */}
    <View>
      {visibility.showProtocolRecord ? <RecordRow token={token} label={labels.modelProtocol} value={protocolLabel} tone="muted" /> : null}
      <RecordRow token={token} label={labels.modelCredential}
        value={channel.hasApiKey ? labels.modelSaved : labels.modelNotFilled}
        status={connected ? undefined : labels.modelNeedsSetting} tone={connected ? "muted" : "accent"} />
      <RecordRow token={token} label={labels.modelDefaultModel} mono
        value={active ?? labels.noModelSelected}
        status={active ? labels.inUse : labels.modelConnectFirst} tone={active ? "verified" : "accent"} />
      {visibility.showBaseUrlRecord ? <RecordRow token={token} label={labels.serviceEndpointHttps} value={channel.baseUrl}
        mono tone="muted" /> : null}
    </View>

    <Section token={token} divider title={labels.availableModels} right={
      <Action token={token} label={refreshing ? labels.refreshing : labels.refresh} disabled={!connected || refreshing || busy}
        onPress={() => {
          const task = perform(() => client.refreshModels(providerId));
          if (!task) return;
          setRefreshing(true);
          void task.finally(() => { if (mounted.current) setRefreshing(false); });
        }} />
    }>
      {active || catalog.active ? <Text style={{ color: active ? token("foreground") : secondary, fontSize: 13 }}>
        {active ? labels.activeForThisConversation
          : translate(formatMessage("activeModel", { model: catalog.active?.modelId }))}
      </Text> : null}
      {channel.modelsFailure ? (() => {
        const presentation = presentFailure(channel.modelsFailure, translate);
        return <FeedbackLine token={token} tone="error" message={presentation.message} diagnostic={presentation.diagnostic}
          testID={`model-list-error-${providerId}`} labels={failureLabels} />;
      })() : null}
      {!channel.models.length ? <Text style={{ color: secondary, fontSize: 13 }}>{refreshing ? labels.loadingOnlineModels
        : connected ? labels.noModelsReturnedEnterAModelId : labels.connectToLoadAvailableModels}</Text> : null}
      {channel.models.map(model => {
        const chosen = (selected ?? active ?? channel.defaultModelId) === model.id;
        return <Pressable key={model.id} accessibilityRole="button" accessibilityState={{ selected: chosen }}
          disabled={busy || flow?.running} onPress={() => setModel(model.id)}
          style={({ pressed }) => [styles.model, { borderColor: chosen ? token("muted-foreground") : border,
            backgroundColor: chosen ? token("secondary") : "transparent", opacity: pressed ? 0.74 : 1 }, chosen && styles.modelSelected]}>
          <View style={styles.modelName}>
            <Text numberOfLines={1} style={{ color, fontWeight: "500", fontSize: 15 }}>{model.name}</Text>
            <Text numberOfLines={1} style={[styles.mono, { color: secondary }]}>{model.id}</Text>
          </View>
          {model.reasoning ? <Text style={{ color: secondary, fontSize: 12 }}>{labels.reasoning}</Text> : null}
          {active === model.id ? <Text style={{ color: secondary, fontSize: 12 }}>{labels.inUse}</Text> : null}
        </Pressable>;
      })}
      {visibility.showManualModelInModels ? <>
        <Field token={token} mono testID="custom-extra-model-input" label={labels.customModelId} value={manualModel} onChangeText={setManualModel}
          onFocus={onFocusField} placeholder={labels.enterAModelIdEgGlm5flash} onSubmitEditing={addManualModel} />
        <Action token={token} label={labels.addAndSelect} disabled={!manualModel.trim() || busy || flow?.running}
          testID="add-custom-model-btn" onPress={addManualModel} />
      </> : null}
    </Section>
  </>;
}

const styles = StyleSheet.create({
  space: { flex: 1, gap: 12 },
  nav: { gap: 2 },
  authBlock: { gap: 8 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" },
  title: { ...TEXT.sectionTitle },
  titleMeta: { fontSize: 12, marginTop: 2 },
  hintText: { fontSize: 13, lineHeight: 18, marginTop: 4 },
  subheading: { fontSize: 15, fontWeight: "500" },
  mono: { fontSize: 12, fontFamily: MONO_FONT },
  authorization: { gap: 8 },
  code: { fontSize: 24, fontWeight: "500", letterSpacing: 2 },
  model: { minHeight: 44, flexDirection: "row", alignItems: "center", borderBottomWidth: StyleSheet.hairlineWidth, paddingVertical: 8, paddingHorizontal: 4, gap: 8 },
  modelSelected: { borderWidth: 1, borderRadius: RADIUS.control, paddingVertical: 7 },
  modelName: { flex: 1, gap: 1 },
});
