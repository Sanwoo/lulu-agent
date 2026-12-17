import { Component, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { Canvas, Path } from "@shopify/react-native-skia";
import { PLUGIN_CATEGORIES, type PluginCategory, type PluginDependencyStatus, type PluginSnapshot } from "../../../shared/plugin-api";
import type { PluginOutput, PluginOutputBuffer } from "../../../shared/plugin-output";
import { describeHostError, type BusinessClient } from "../../client";
import { Action, PageHeader, SelectRow, type SelectOption, type SpaceTheme } from "../controls";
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
  const selected = plugins.find(plugin => plugin.id === id);
  const back = () => setId(undefined);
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

  useEffect(() => {
    if (filter !== "all" && !categories.includes(filter)) setFilter("all");
  }, [categories, filter]);

  useEffect(() => { if (focusPlugin) setId(focusPlugin.id); }, [focusPlugin]);

  useEffect(() => {
    if (!visible || !selected) return;
    nestedBackRef.current = back;
    return () => { if (nestedBackRef.current === back) nestedBackRef.current = undefined; };
  }, [back, nestedBackRef, selected?.id, visible]);

  if (selected) {
    const buffer = pluginOutput[selected.id];
    const output = buffer ? Object.values(buffer.inFlight).at(-1) ?? buffer.last : undefined;
    return <PluginDetail key={selected.id} {...{ token, labels, translate, client, wide, language, back, visible, output }} plugin={selected} onInspect={setId} />;
  }

  return <View style={styles.page}>
    <PageHeader title={translate(formatMessage("plugins"))} meta="Plugins" token={token} />
    <ScrollView testID="plugin-catalog" style={styles.catalogScroll} contentContainerStyle={styles.catalog} keyboardShouldPersistTaps="handled">
    <View style={styles.searchStack}>
      <View style={[styles.search, wide && styles.searchWide, { borderColor: token("border") }]}>
        <Canvas style={styles.searchIcon} pointerEvents="none">
          <Path path={SEARCH_ICON} color={token("muted-foreground")} strokeWidth={1.8}
            style="stroke" strokeCap="round" strokeJoin="round" />
        </Canvas>
        <TextInput testID="plugin-search" accessibilityLabel={t("pluginSearchPlaceholder")}
          placeholder={t("pluginSearchPlaceholder")} placeholderTextColor={token("muted-foreground")}
          value={query} onChangeText={setQuery} autoCapitalize="none" autoCorrect={false} disableFullscreenUI maxLength={256}
          style={[styles.searchInput, { color: token("foreground") }]} />
        {query.trim() ? <Pressable testID="plugin-search-clear" accessibilityRole="button" accessibilityLabel={t("pluginClearSearch")}
          onPress={() => setQuery("")} hitSlop={6} style={({ pressed }) => [styles.clearSearch, { backgroundColor: token("muted"), opacity: pressed ? 0.72 : 1 }]}>
          <Text style={{ color: token("muted-foreground"), fontSize: 12, fontWeight: "500" }}>{t("pluginClearSearch")}</Text>
        </Pressable> : null}
      </View>
      <View style={wide && styles.searchWide}>
        <SelectRow token={token} testID="plugin-filter" label={t("pluginCategoryFilter")}
          value={filter === "all" ? t("pluginCategoryAll") : t(categoryLabels[filter])}
          selectedId={filter} options={filterOptions} onSelect={setFilter} visible={visible} />
      </View>
    </View>
    {!cards.length ? <Text style={{ color: token("muted-foreground") }}>{t("pluginNoMatch")}</Text> : null}
    <View style={styles.cards}>{cards.map(plugin => {
      const name = plugin.manifest.name[language];
      const status = t(pluginStatus(plugin));
      return <Pressable key={plugin.id} testID={`plugin-${plugin.id}`} accessibilityRole="button"
        accessibilityLabel={`${name} · ${status}`} accessibilityHint={labels.viewDetails} onPress={() => setId(plugin.id)}
        style={({ pressed }) => [styles.card, { borderColor: token("border"), backgroundColor: token(pressed ? "secondary" : "transparent") }]}>
        <View style={styles.cardText}>
          <Text style={[styles.title, { color: token("foreground") }]}>{name}</Text>
          <Text numberOfLines={2} style={{ color: token("muted-foreground") }}>{plugin.manifest.summary[language]}</Text>
        </View>
        <Text numberOfLines={1} style={[styles.status, { color: token("muted-foreground") }]}>{status}</Text>
      </Pressable>;
    })}</View>
    </ScrollView>
  </View>;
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

function PluginDetail({ token, labels, translate, client, plugin, output, back, wide, language, visible, onInspect }: SpaceTheme & {
  client: BusinessClient; plugin: PluginSnapshot; output?: PluginOutput; back: () => void; wide: boolean; language: AppLocale; visible: boolean;
  onInspect: (id: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const operation = useRef<symbol | undefined>(undefined);
  const id = plugin.id;
  const run = async (input: Parameters<PluginUiAction>[0]) => {
    if (operation.current && input.type !== "cancelLogin") return false;
    const token = Symbol();
    operation.current = token;
    setBusy(true);
    setError("");
    try {
      const result = await client.pluginControl({ ...input, id });
      if (operation.current === token) {
        operation.current = undefined;
        setBusy(false);
      }
      return result;
    } catch (failure) {
      if (operation.current === token) {
        setError(describeHostError(failure));
        operation.current = undefined;
        setBusy(false);
      }
      return false;
    }
  };
  const t = createTranslator(translate);
  const failure = plugin.lastError;
  const settings = { token, labels, translate, plugin, output, client, run, busy, wide, language };

  return <View style={styles.page}>
    <View style={styles.actions}>
      <Action token={token} label={t("pluginBackToList")} onPress={back} />
      <View style={styles.description}>
        <Text accessibilityRole="header" style={[styles.detailTitle, { color: token("foreground") }]}>{plugin.manifest.name[language]}</Text>
        <Text style={{ color: token("muted-foreground"), fontSize: 13 }}>{`${t(pluginStatus(plugin))} · ${plugin.version}`}</Text>
      </View>
      {plugin.manifest.builtinCore ? <Text style={{ color: token("muted-foreground") }}>{t("pluginBuiltinCoreBadge")}</Text> :
        <Action token={token} testID="plugin-toggle" role="switch" checked={plugin.enabled} label={t(plugin.enabled ? "pluginEnabled" : "pluginDisabled")}
          disabled={busy} onPress={() => void run({ type: "enable", enabled: !plugin.enabled })} />}
    </View>
    {error || failure ? <Text selectable accessibilityLiveRegion="polite" style={{ color: token("foreground") }}>
      {error || `${failure?.stage} · ${failure?.code ?? ""} · ${translate(failure?.reason ?? "")}`}
    </Text> : null}
    {plugin.dependencies.length > 0 ? <View style={styles.actions}>
      {plugin.dependencies.map(dependency => {
        const label = `${dependency.providerName?.[language] ?? dependency.service} ${dependency.versionRange} · ${dependencyLabel(dependency, language, t)}`;
        const provider = dependency.providerPluginId;
        return provider ? <Action key={dependency.service} token={token} label={label} onPress={() => onInspect(provider)} />
          : <Text key={dependency.service} style={{ color: token("muted-foreground") }}>{label}</Text>;
      })}
    </View> : null}
    {visible ? <PluginErrorBoundary token={token} label={t("pluginViewCrashedTitle")} retry={t("pluginViewRetry")}>
      {id === "codex" ? <CodexSettings {...settings} /> : id === "vision-person-tracker" ? <VisionSettings {...settings} />
        : id === "undercover" ? <UndercoverSettings {...settings} /> : null}
    </PluginErrorBoundary> : null}
  </View>;
}

class PluginErrorBoundary extends Component<{ token: SpaceTheme["token"]; label: string; retry: string; children: ReactNode }, { failure: Error | null }> {
  state = { failure: null as Error | null };
  static getDerivedStateFromError(failure: Error) { return { failure }; }
  render() {
    const { token, label, retry, children } = this.props;
    const { failure } = this.state;
    return failure ? <View style={styles.catalog}>
      <Text style={[styles.title, { color: token("foreground") }]}>{label}</Text>
      <Text selectable style={{ color: token("muted-foreground") }}>{String(failure)}</Text>
      <Action token={token} label={retry} onPress={() => this.setState({ failure: null })} />
    </View> : children;
  }
}

const styles = StyleSheet.create({
  page: { flex: 1, gap: 12 }, catalogScroll: { flex: 1 },
  catalog: { gap: 12, paddingBottom: 12 },
  actions: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 },
  searchWide: { maxWidth: 760 },
  searchStack: { gap: 12 },
  search: { minHeight: 44, borderBottomWidth: StyleSheet.hairlineWidth, paddingHorizontal: 0, flexDirection: "row", alignItems: "center", gap: 8 },
  searchIcon: { width: 16, height: 16 },
  searchInput: { flex: 1, minWidth: 0, minHeight: 44, paddingVertical: 0, fontSize: 15 },
  clearSearch: { minHeight: 44, borderRadius: RADIUS.pill, paddingHorizontal: 12, alignItems: "center", justifyContent: "center" },
  cards: { maxWidth: 760 },
  card: { minHeight: 56, flexDirection: "row", alignItems: "center", gap: 12, borderBottomWidth: StyleSheet.hairlineWidth, paddingHorizontal: 4, paddingVertical: 12 },
  cardText: { flex: 1, gap: 4 },
  title: { fontSize: 15, fontWeight: "500" },
  detailTitle: { fontSize: 28, fontWeight: "500", letterSpacing: 0 },
  status: { fontSize: 12, maxWidth: 140, textAlign: "right" }, description: { flex: 1, gap: 4 },
});
