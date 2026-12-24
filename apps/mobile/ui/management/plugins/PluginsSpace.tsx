import { Component, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { Canvas, Path } from "@shopify/react-native-skia";
import { PLUGIN_CATEGORIES, type PluginCategory, type PluginDependencyStatus, type PluginSnapshot } from "../../../shared/plugin-api";
import type { PluginOutput, PluginOutputBuffer } from "../../../shared/plugin-output";
import { presentFailure, type BusinessClient, type FailurePresentation } from "../../client";
import { Action, FeedbackLine, NavRow, PageHeader, Section, SelectRow, Toggle, Workbench, type SelectOption, type SpaceTheme } from "../controls";
import { CodexSettings } from "./CodexSettings";
import type { PluginUiAction } from "./types";
import { VisionSettings } from "./VisionSettings";
import { UndercoverSettings } from "./UndercoverSettings";
import { createTranslator, type MessageKey, type Translator, type AppLocale, formatMessage } from "../../../shared/i18n/messages";
import { RADIUS } from "../../radius";

const SEARCH_ICON = "M7 2.5A4.5 4.5 0 1 0 7 11.5A4.5 4.5 0 1 0 7 2.5Z M10.5 10.5L14 14";

const categoryLabels: Record<PluginCategory, MessageKey> = {
  productivity: "pluginCategoryProductivity", vision_motion: "pluginCategoryVisionMotion", games_social: "pluginCategoryGamesSocial",
  persona_expression: "pluginCategoryPersonaExpression", smart_space: "pluginCategorySmartSpace", utilities: "pluginCategoryUtilities",
};

type CategoryFilter = PluginCategory | "all";

export function PluginsSpace({ token, labels, translate, plugins, pluginOutput, client, wide, visible, language, nestedBackRef, focusPlugin }: SpaceTheme & {
  plugins: PluginSnapshot[]; client: BusinessClient; wide: boolean; visible: boolean; language: AppLocale;
  pluginOutput: Record<string, PluginOutputBuffer>;
  nestedBackRef: React.RefObject<(() => void) | undefined>;
  focusPlugin?: { id: string };
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<CategoryFilter>("all");
  const [id, setId] = useState<string>();
  const t = createTranslator(translate);
  const match = query.trim().toLocaleLowerCase();
  const categories = useMemo(
    () => PLUGIN_CATEGORIES.filter(category => plugins.some(plugin => plugin.category === category)),
    [plugins],
  );
  const filterOptions: SelectOption<CategoryFilter>[] = [
    { id: "all", label: t("pluginCategoryAll"), testID: "plugin-filter-all" },
    ...categories.map(category => ({ id: category, label: t(categoryLabels[category]), testID: `plugin-filter-${category}` })),
  ];
  const cards = plugins.filter(plugin => (filter === "all" || filter === plugin.category) && [plugin.id, plugin.manifest.name[language],
    plugin.manifest.summary[language], t(categoryLabels[plugin.category])].some(value => value.toLocaleLowerCase().includes(match)));
  const selected = plugins.find(plugin => plugin.id === id) ?? (wide ? cards[0] : undefined);
  const back = () => setId(undefined);
  const narrowDetail = !wide && Boolean(selected);

  function inspectPlugin(nextId: string) {
    setFilter("all");
    setQuery("");
    setId(nextId);
  }

  useEffect(() => {
    if (filter !== "all" && !categories.includes(filter)) setFilter("all");
  }, [categories, filter]);

  useEffect(() => {
    if (!focusPlugin) return;
    setFilter("all");
    setQuery("");
    setId(focusPlugin.id);
  }, [focusPlugin]);

  useEffect(() => {
    if (!visible || wide || !selected) return;
    nestedBackRef.current = back;
    return () => { if (nestedBackRef.current === back) nestedBackRef.current = undefined; };
  }, [back, nestedBackRef, selected?.id, visible, wide]);

  const index = <>
    <View style={[styles.search, { borderColor: token("border") }]}>
      <Canvas style={styles.searchIcon} pointerEvents="none">
        <Path path={SEARCH_ICON} color={token("muted-foreground")} strokeWidth={1.8}
          style="stroke" strokeCap="round" strokeJoin="round" />
      </Canvas>
      <TextInput testID="plugin-search" accessibilityLabel={t("pluginSearchPlaceholder")}
        placeholder={t("pluginSearchPlaceholder")} placeholderTextColor={token("muted-foreground")}
        value={query} onChangeText={value => { setQuery(value); setId(undefined); }} autoCapitalize="none" autoCorrect={false} disableFullscreenUI maxLength={256}
        style={[styles.searchInput, { color: token("foreground") }]} />
      {query.trim() ? <Pressable testID="plugin-search-clear" accessibilityRole="button" accessibilityLabel={t("pluginClearSearch")}
        onPress={() => { setQuery(""); setId(undefined); }} hitSlop={6} style={({ pressed }) => [styles.clearSearch, { backgroundColor: token("muted"), opacity: pressed ? 0.72 : 1 }]}>
        <Text numberOfLines={1} style={{ color: token("muted-foreground"), fontSize: 12, fontWeight: "500" }}>{t("pluginClearSearch")}</Text>
      </Pressable> : null}
    </View>
    <SelectRow token={token} testID="plugin-filter" label={t("pluginCategoryFilter")}
      value={filter === "all" ? t("pluginCategoryAll") : t(categoryLabels[filter])}
      selectedId={filter} options={filterOptions} onSelect={next => { setFilter(next); setId(undefined); }} visible={visible && (wide || !selected)} />
    {cards.length ? <View style={styles.nav}>{cards.map(plugin => {
      const name = plugin.manifest.name[language];
      const status = t(pluginStatus(plugin));
      return <NavRow key={plugin.id} token={token} testID={`plugin-${plugin.id}`} title={name}
        meta={`${t(categoryLabels[plugin.category])} · ${status}`} accessibilityLabel={`${name} · ${status}`}
        selected={selected?.id === plugin.id} onPress={() => setId(plugin.id)} />;
    })}</View> : <Text style={{ color: token("muted-foreground"), fontSize: 13 }}>{t("pluginNoMatch")}</Text>}
  </>;

  return <View style={styles.page}>
    {narrowDetail ? null : <PageHeader title={translate(formatMessage("plugins"))} meta="Plugins" token={token} />}
    <Workbench wide={wide} token={token} active={narrowDetail} indexTestID="plugin-catalog"
      indexScrollKey={`plugins:${filter}:${query}`} detailScrollKey={selected?.id ?? "plugins-none"}
      onBack={() => { back(); }}
      backLabel={t("plugins")} drillTitle={selected?.manifest.name[language]}
      index={index}
      detail={selected ? <PluginDetail key={selected.id}
        {...{ token, labels, translate, client, wide, language, visible, onInspect: inspectPlugin }}
        plugin={selected} output={outputOf(pluginOutput, selected.id)} /> : null} />
  </View>;
}

function outputOf(outputs: Record<string, PluginOutputBuffer>, id: string): PluginOutput | undefined {
  const buffer = outputs[id];
  return buffer ? Object.values(buffer.inFlight).at(-1) ?? buffer.last : undefined;
}

function pluginStatus(plugin: PluginSnapshot): MessageKey {
  if (!plugin.enabled) return "pluginDisabled";
  if (plugin.lifecycle === "failed") return "pluginFailedState";
  if (plugin.lifecycle === "waiting_dependency") return "pluginWaitingDependency";
  if (plugin.auth?.state === "signed_in") return "pluginConnected";
  if (plugin.auth?.state === "authorizing") return "pluginAuthorizing";
  if (plugin.auth?.state === "unavailable") return "pluginAccountUnavailable";
  if (plugin.auth) return "pluginSignedOut";
  return plugin.lifecycle === "active" ? "pluginActive" : "pluginEnabled";
}

function dependencyLabel(dependency: PluginDependencyStatus, language: AppLocale, t: Translator): string {
  if (dependency.satisfied) return t("pluginDependencyReady");
  if (dependency.reason?.startsWith("version_mismatch")) return t("pluginDependencyVersionMismatch");
  if (dependency.optional) return t("pluginDependencyOptional");
  if (dependency.reason === "provider_inactive" && dependency.providerName) {
    return `${t("pluginDependencyProviderInactive")}${dependency.providerName[language]}`;
  }
  return t("pluginDependencyMissingProvider");
}

function PluginDetail({ token, labels, translate, client, plugin, output, wide, language, visible, onInspect }: SpaceTheme & {
  client: BusinessClient; plugin: PluginSnapshot; output?: PluginOutput; wide: boolean; language: AppLocale; visible: boolean;
  onInspect: (id: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [failureState, setFailureState] = useState<FailurePresentation>();
  const [advanced, setAdvanced] = useState(false);
  const operation = useRef<symbol | undefined>(undefined);
  const id = plugin.id;
  const run = async (input: Parameters<PluginUiAction>[0]) => {
    if (operation.current && input.type !== "cancelLogin") return false;
    const token = Symbol();
    operation.current = token;
    setBusy(true);
    setFailureState(undefined);
    try {
      const result = await client.pluginControl({ ...input, id });
      if (operation.current === token) {
        operation.current = undefined;
        setBusy(false);
      }
      return result;
    } catch (error) {
      if (operation.current === token) {
        setFailureState(presentFailure(error, translate));
        operation.current = undefined;
        setBusy(false);
      }
      return false;
    }
  };
  const t = createTranslator(translate);
  const failureLabels = { show: t("showDiagnostics"), hide: t("hideDiagnostics") };
  const lastFailure = plugin.lastError ? presentFailure(plugin.lastError, translate) : undefined;
  const settings = { token, labels, translate, plugin, output, client, run, busy, wide, language, advanced };
  const renderDependency = (dependency: PluginDependencyStatus, keyPrefix: string) => {
    const label = `${dependency.providerName?.[language] ?? dependency.service} ${dependency.versionRange} · ${dependencyLabel(dependency, language, t)}`;
    const provider = dependency.providerPluginId;
    return provider ? <Action key={`${keyPrefix}-${dependency.service}`} token={token} label={label} onPress={() => onInspect(provider)} />
      : <Text key={`${keyPrefix}-${dependency.service}`} style={{ color: token("muted-foreground") }}>{label}</Text>;
  };

  return <>
    <View style={styles.detailHead}>
      <View style={styles.detailHeadText}>
        {wide ? <Text accessibilityRole="header" style={[styles.detailTitle, { color: token("foreground") }]}>
          {plugin.manifest.name[language]}
        </Text> : null}
        <Text style={{ color: token("muted-foreground"), fontSize: 13 }}>{t(pluginStatus(plugin))}</Text>
        <Text style={{ color: token("muted-foreground"), fontSize: 13, lineHeight: 18 }}>{plugin.manifest.summary[language]}</Text>
      </View>
      {plugin.manifest.builtinCore ? <Text style={{ color: token("muted-foreground"), fontSize: 12 }}>{t("pluginBuiltinCoreBadge")}</Text> :
        <View style={styles.enableRow}>
          <Text style={{ color: token("muted-foreground"), fontSize: 12 }}>{t("pluginEnableLabel")}</Text>
          <Toggle token={token} testID="plugin-toggle" accessibilityLabel={t("pluginEnableLabel")} value={plugin.enabled} disabled={busy}
            onValueChange={enabled => void run({ type: "enable", enabled })} />
        </View>}
    </View>
    {failureState || lastFailure ? <FeedbackLine token={token} tone="error"
      message={(failureState ?? lastFailure)!.message}
      diagnostic={(failureState ?? lastFailure)!.diagnostic}
      testID="plugin-error" labels={failureLabels} /> : null}
    {plugin.dependencies.filter(dependency => !dependency.satisfied).length > 0 ? <View style={styles.actions}>
      {plugin.dependencies.filter(dependency => !dependency.satisfied).map(dependency => renderDependency(dependency, "missing"))}
    </View> : null}
    <Action token={token} testID="plugin-advanced-toggle" label={advanced ? t("hideAdvanced") : t("advancedSettings")}
      selected={advanced} onPress={() => setAdvanced(value => !value)} />
    {advanced ? <Section token={token} divider title={t("pluginAdvanced")} description={t("pluginAdvancedDescription")}>
      <Text style={{ color: token("muted-foreground"), fontSize: 13 }}>{t("pluginVersion", { version: plugin.version })}</Text>
      {plugin.dependencies.filter(dependency => dependency.satisfied).length > 0 ? <>
        <Text style={{ color: token("muted-foreground"), fontSize: 13 }}>{t("pluginDependencies")}</Text>
        <View style={styles.actions}>
          {plugin.dependencies.filter(dependency => dependency.satisfied).map(dependency => renderDependency(dependency, "ready"))}
        </View>
      </> : null}
    </Section> : null}
    {visible ? <PluginErrorBoundary token={token} label={t("pluginViewCrashedTitle")} retry={t("pluginViewRetry")}>
      {id === "codex" ? <CodexSettings {...settings} /> : id === "vision-person-tracker" ? <VisionSettings {...settings} />
        : id === "undercover" ? <UndercoverSettings {...settings} /> : null}
    </PluginErrorBoundary> : null}
  </>;
}

class PluginErrorBoundary extends Component<{ token: SpaceTheme["token"]; label: string; retry: string; children: ReactNode }, { failure: Error | null }> {
  state = { failure: null as Error | null };
  static getDerivedStateFromError(failure: Error) { return { failure }; }
  render() {
    const { token, label, retry, children } = this.props;
    const { failure } = this.state;
    return failure ? <View style={styles.crash}>
      <Text style={[styles.detailTitle, { color: token("foreground") }]}>{label}</Text>
      <Text selectable style={{ color: token("muted-foreground") }}>{String(failure)}</Text>
      <Action token={token} label={retry} onPress={() => this.setState({ failure: null })} />
    </View> : children;
  }
}

const styles = StyleSheet.create({
  page: { flex: 1, gap: 12 },
  nav: { gap: 2 },
  actions: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 },
  search: { minHeight: 44, borderBottomWidth: StyleSheet.hairlineWidth, paddingHorizontal: 0, flexDirection: "row", alignItems: "center", gap: 8 },
  searchIcon: { width: 16, height: 16, flexShrink: 0 },
  searchInput: { flex: 1, minWidth: 0, minHeight: 44, paddingVertical: 0, fontSize: 15 },
  clearSearch: { minHeight: 36, borderRadius: RADIUS.pill, paddingHorizontal: 10, alignItems: "center", justifyContent: "center", flexShrink: 0 },
  detailHead: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 12 },
  detailHeadText: { flex: 1, minWidth: 0, gap: 4 },
  detailTitle: { fontSize: 19, fontWeight: "500", letterSpacing: 0 },
  enableRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  crash: { gap: 12 },
});
