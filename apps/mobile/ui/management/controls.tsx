import { LANDSCAPE } from "../orientation";
import { useCallback, useEffect, useRef, useState, type ElementRef, type ReactNode } from "react";
import {
  Keyboard, Modal, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View, type TextInputProps,
} from "react-native";
import type { Labels } from "../../shared/i18n/catalog";
import type { TokenResolver } from "../face/face-drawing";
import { MONO_FONT, TABULAR_NUMBERS, TEXT } from "../font";
import { RADIUS } from "../radius";

export interface SpaceTheme {
  labels: Labels;
  token: TokenResolver;
  translate: (message: string) => string;
}

/**
 * 管理页页头。
 *
 * 方向 B 的管理页没有顶部导航条：页名直接在内容区起头，旁边用一条等宽的
 * 拉丁名当「章节号」。两段字号差足够大，读起来是标题 + 注脚，而不是两个标题。
 */
export function PageHeader({ title, meta, token, right }: {
  title: string; meta: string; token: TokenResolver; right?: ReactNode;
}) {
  // 英文界面下 title 本身已经是英文，再放一个同名的等宽大写标签只是重复；
  // 中文界面保留它作为「章节号」。
  const showMeta = meta.toUpperCase() !== title.toUpperCase();
  return (
    <View style={styles.pageHeader}>
      <View style={styles.pageHeaderTitle}>
        <Text accessibilityRole="header" numberOfLines={1} style={[styles.pageTitle, { color: token("foreground") }]}>{title}</Text>
        {showMeta ? <Text numberOfLines={1} style={[styles.pageMeta, { color: token("muted-foreground") }]}>{meta}</Text> : null}
      </View>
      {right ? <View style={styles.pageHeaderActions}>{right}</View> : null}
    </View>
  );
}

/**
 * 管理页的横向双栏。
 *
 * 栏与栏之间只有一道竖 hairline，不再包卡片：卡片边框会在每个页面上再套一层
 * 矩形，和 52px 竖轨、页头、记录行叠在一起，界面读起来像「卡片里装卡片」。
 * 窄屏改成纵向序列，用 hairline 分段。
 */
export function SpacePanels({ children, token, wide, scrollKey }: {
  children: [ReactNode, ReactNode]; token: TokenResolver; wide: boolean; scrollKey?: string;
}) {
  const content = { keyboardShouldPersistTaps: "handled" as const, automaticallyAdjustKeyboardInsets: true };
  const sections = children.map((child, index) => ({ child, index })).filter(item => item.child !== null);
  const single = sections.length === 1;
  const scroll = useRef<ElementRef<typeof ScrollView>>(null);
  const offsets = useRef(new Map<string, number>());
  useEffect(() => {
    if (wide) return;
    const frame = requestAnimationFrame(() => scroll.current?.scrollTo({ y: offsets.current.get(scrollKey ?? "") ?? 0, animated: false }));
    return () => cancelAnimationFrame(frame);
  }, [scrollKey, wide]);
  if (!wide) return (
    <ScrollView ref={scroll} style={styles.space} contentContainerStyle={styles.stack} {...content} scrollEventThrottle={16}
      onScroll={event => { if (scrollKey !== undefined) offsets.current.set(scrollKey, event.nativeEvent.contentOffset.y); }}>
      {sections.map((section, order) => <View key={section.index}
        style={[styles.section, order > 0 && [styles.sectionDivider, { borderColor: token("border") }]]}>{section.child}</View>)}
    </ScrollView>
  );
  return (
    <View style={styles.columns}>
      {sections.map(section => <ScrollView key={section.index}
        style={[styles.space, !single && section.index > 0 && [styles.paneDivider, { borderColor: token("border") }]]}
        contentContainerStyle={[styles.panelContent, !single && (section.index === 0 ? styles.leftContent : styles.rightContent)]} {...content}>{section.child}</ScrollView>)}
    </View>
  );
}

/**
 * 管理页统一工作台：横屏为「索引栏 264pt + 内容栏 ≤560pt」，窄屏折叠为单栏钻取。
 *
 * 索引栏放集合、分区导航或状态；内容栏只放当前选中项的表单与详情。
 * 两栏各自独立滚动，总宽上限 860pt 并居中；所有选择行与表单单据都收在 560pt 上限内。
 */
export function Workbench({ wide, token, index, detail, active = false, onBack, backLabel, backTestID, drillTitle,
  hideDrillHeader = false, scrollKey, indexTestID, detailTestID, detailRef, onDetailLayout, onDetailScroll }: {
  wide: boolean; token: TokenResolver; index: ReactNode; detail: ReactNode | null;
  active?: boolean; onBack?: () => void; backLabel?: string; backTestID?: string; drillTitle?: string;
  hideDrillHeader?: boolean; scrollKey?: string; indexTestID?: string; detailTestID?: string;
  detailRef?: { current: ElementRef<typeof ScrollView> | null };
  onDetailLayout?: (height: number) => void;
  onDetailScroll?: (y: number) => void;
}) {
  const indexScroll = useRef<ElementRef<typeof ScrollView>>(null);
  const detailScroll = useRef<ElementRef<typeof ScrollView>>(null);
  const indexOffsets = useRef(new Map<string, number>());
  const detailOffsets = useRef(new Map<string, number>());
  const key = scrollKey ?? "";
  const contentProps = { keyboardShouldPersistTaps: "handled" as const, automaticallyAdjustKeyboardInsets: true };

  useEffect(() => {
    if (wide || !scrollKey) return;
    const frame = requestAnimationFrame(() => {
      indexScroll.current?.scrollTo({ y: indexOffsets.current.get(key) ?? 0, animated: false });
      detailScroll.current?.scrollTo({ y: detailOffsets.current.get(key) ?? 0, animated: false });
    });
    return () => cancelAnimationFrame(frame);
  }, [key, scrollKey, wide]);

  const assignDetail = useCallback((node: ElementRef<typeof ScrollView> | null) => {
    detailScroll.current = node;
    if (detailRef) detailRef.current = node;
  }, [detailRef]);

  const detailHandlers = {
    onLayout: (event: { nativeEvent: { layout: { height: number } } }) => onDetailLayout?.(event.nativeEvent.layout.height),
    onScroll: (event: { nativeEvent: { contentOffset: { y: number } } }) => {
      const y = event.nativeEvent.contentOffset.y;
      if (!wide && scrollKey) detailOffsets.current.set(key, y);
      onDetailScroll?.(y);
    },
    scrollEventThrottle: 16,
  };
  const indexScrollHandler = {
    onScroll: (event: { nativeEvent: { contentOffset: { y: number } } }) => {
      if (!wide && scrollKey) indexOffsets.current.set(key, event.nativeEvent.contentOffset.y);
    },
    scrollEventThrottle: 16,
  };

  if (wide) return (
    <View style={styles.workbench}>
      <View style={styles.workbenchFrame}>
        <ScrollView ref={indexScroll} testID={indexTestID} style={styles.indexPane}
          contentContainerStyle={styles.indexContent} {...contentProps} {...indexScrollHandler}>
          {index}
        </ScrollView>
        <ScrollView ref={assignDetail} testID={detailTestID} style={[styles.detailPane, { borderColor: token("border") }]}
          contentContainerStyle={styles.detailContent} {...contentProps} {...detailHandlers}>
          <View style={styles.measure}>{detail}</View>
        </ScrollView>
      </View>
    </View>
  );

  return (
    <View style={styles.workbench}>
      <View style={[styles.fill, active && styles.hidden]}>
        <ScrollView ref={indexScroll} testID={indexTestID} style={styles.fill}
          contentContainerStyle={styles.narrowContent} {...contentProps} {...indexScrollHandler}>
          <View style={styles.measure}>{index}</View>
        </ScrollView>
      </View>
      <View style={[styles.fill, !active && styles.hidden]}>
        {!hideDrillHeader && (drillTitle || (onBack && backLabel)) ? (
          <View style={[styles.drillHeaderRow, { borderColor: token("border") }]}>
            <View style={[styles.measure, styles.drillHeader]}>
              {onBack && backLabel ? <Action token={token} testID={backTestID} label={`← ${backLabel}`} onPress={onBack} /> : null}
              {drillTitle ? <Text numberOfLines={1} accessibilityRole="header"
                style={[styles.drillTitle, { color: token("foreground") }]}>{drillTitle}</Text> : null}
            </View>
          </View>
        ) : null}
        <ScrollView ref={assignDetail} testID={detailTestID} style={styles.fill}
          contentContainerStyle={styles.narrowContent} {...contentProps} {...detailHandlers}>
          <View style={styles.measure}>{detail}</View>
        </ScrollView>
      </View>
    </View>
  );
}

/** 索引栏里的导航 / 集合行：标题 + 次要说明，选中态为 secondary 填充 + muted-foreground 描边。 */
export function NavRow({ token, title, meta, selected = false, disabled = false, onPress, testID, accessibilityLabel, nested = false }: {
  token: TokenResolver; title: string; meta?: string; selected?: boolean; disabled?: boolean; onPress: () => void;
  testID?: string; accessibilityLabel?: string; nested?: boolean;
}) {
  return <Pressable testID={testID} accessibilityRole="button" disabled={disabled}
    accessibilityState={{ selected, disabled }} accessibilityLabel={accessibilityLabel ?? (meta ? `${title} · ${meta}` : title)} onPress={onPress}
    style={({ pressed }) => [styles.navRow, nested && styles.navRowNested, selected && [styles.navRowSelected, { borderColor: token("muted-foreground") }],
      { borderColor: selected ? token("muted-foreground") : token("border"),
        backgroundColor: selected ? token("secondary") : "transparent", opacity: disabled ? 0.48 : pressed ? 0.74 : 1 }]}>
    <Text numberOfLines={1} style={[styles.navRowTitle, nested && styles.navRowTitleNested, { color: token("foreground") }]}>{title}</Text>
    {meta ? <Text numberOfLines={1} style={[styles.navRowMeta, { color: token("muted-foreground") }]}>{meta}</Text> : null}
  </Pressable>;
}

/** 内容栏内的设置区块：标题 / 说明 / 右侧动作；区块之间用 hairline 断开。 */
export function Section({ title, description, right, children, token, divider = false }: {
  title?: string; description?: string; right?: ReactNode; children?: ReactNode; token: TokenResolver; divider?: boolean;
}) {
  return <View style={[styles.sectionBlock, divider && [styles.sectionBlockDivider, { borderColor: token("border") }]]}>
    {title || right ? <View style={styles.sectionHeaderRow}>
      {title ? <Text accessibilityRole="header" style={[styles.sectionTitle, { color: token("foreground") }]}>{title}</Text> : null}
      {right ? <View style={styles.sectionRight}>{right}</View> : null}
    </View> : null}
    {description ? <Text style={[styles.sectionDescription, { color: token("muted-foreground") }]}>{description}</Text> : null}
    {children}
  </View>;
}

/** 索引栏顶部的小标题（如「服务商」「任务历史」「房间」）。 */
export function IndexCaption({ token, children }: { token: TokenResolver; children: ReactNode }) {
  return <Text style={[styles.indexCaption, { color: token("muted-foreground") }]}>{children}</Text>;
}

/**
 * 管理页的按钮 / 选项。
 *
 * 默认态只有一道 hairline 边框，不填背景；选中态用整块 `secondary` 填充。
 * 主按钮是 B 的陶土橙，文字取 `background`（浅色主题下是暖白，深色主题下是近黑），
 * 两端都过 4.5:1。
 */
export function Action({ label, token, onPress, disabled, selected, checked, role = "button", primary, compact, tabular, testID }: {
  label: string; token: TokenResolver; onPress: () => void; disabled?: boolean; selected?: boolean; checked?: boolean;
  role?: "button" | "switch"; primary?: boolean; compact?: boolean; tabular?: boolean; testID?: string;
}) {
  // 主按钮禁用时不要靠整体降透明度：陶土橙压到 48% 会在浅色底上变成一块
  // 粉白，文字几乎读不出来。改成中性填充 + 次要文字，仍然明确是「不可用」。
  const quiet = Boolean(disabled && primary);
  const active = checked ?? selected;
  const selectedNeutral = Boolean(active && !primary);
  const switchRole = role === "switch";
  return (
    <Pressable accessibilityRole={switchRole ? "switch" : "button"} testID={testID} disabled={disabled} onPress={onPress}
      accessibilityState={switchRole ? { disabled, checked: Boolean(active) } : { disabled, selected }}
      style={({ pressed }) => [styles.action, compact && styles.compactAction,
        { borderColor: quiet ? "transparent" : primary ? token("accent-warm") : selectedNeutral ? token("muted-foreground") : token("border"),
          opacity: disabled && !quiet ? 0.48 : pressed ? 0.74 : 1,
          backgroundColor: quiet ? token("muted") : primary ? token("accent-warm") : selectedNeutral ? token("secondary") : "transparent" }]}>
      <Text numberOfLines={compact ? 1 : undefined} adjustsFontSizeToFit={compact}
        style={[{ color: token(quiet ? "muted-foreground" : primary ? "background" : "foreground"),
          fontSize: compact ? 12 : 14, fontWeight: "500" }, tabular && TABULAR_NUMBERS]}>{label}</Text>
    </Pressable>
  );
}

/** 主题开关。原生 Switch 在深色页面上是 iOS 绿，和陶土橙并排会读成两种强调色。 */
export function Toggle({ token, ...props }: {
  token: TokenResolver; value: boolean; onValueChange: (value: boolean) => void;
  disabled?: boolean; testID?: string; accessibilityLabel?: string;
}) {
  // 关态轨道交给平台默认：浅色主题的 `muted` 与页面背景只差 1.07:1，
  // 覆写后轨道几乎消失；开启态才染成陶土橙。拇指也保留系统默认（带阴影）。
  return <Switch {...props} trackColor={{ true: token("accent-warm") }} />;
}

/** 下划线输入框：标签在上、输入值在下，没有圆角盒子。`mono` 用于端点与 ID。 */
export function Field({ label, token, mono, onFocus, onBlur, style, ...input }: TextInputProps & {
  label: string; token: TokenResolver; mono?: boolean;
}) {
  const [focused, setFocused] = useState(false);
  return (
    <View style={styles.field}>
      <Text style={[styles.fieldLabel, { color: token("muted-foreground") }]}>{label}</Text>
      <TextInput autoCapitalize="none" autoCorrect={false} disableFullscreenUI accessibilityLabel={label} {...input}
        placeholderTextColor={token("muted-foreground")}
        onFocus={event => { setFocused(true); onFocus?.(event); }}
        onBlur={event => { setFocused(false); onBlur?.(event); }}
        style={[styles.input, input.multiline && styles.multiline, mono && styles.mono,
          { color: token("foreground"), borderColor: token(focused ? "accent-warm" : "border") }, style]} />
    </View>
  );
}

/**
 * 单选行：标签在左、当前值在右，点开是一层 Select 浮层。
 *
 * 只有「用户只关心当前值是哪个」的字段才用它（外观、语言、服务商、云环境）。
 * 需要并排比较描述文案的单选（任务审批方式）继续用带说明的列表：收进浮层会把
 * 决策依据藏起来。
 *
 * 行本身是 44pt 下划线控件，和 `Field` 共用同一套输入表面语法；浮层是
 * `popover` 语义面，`DESIGN.md` §4.2 允许弹出面使用阴影，这里只靠 backdrop
 * 与 1px border 分层，保持平面色阶。
 */
export type SelectOption<T extends string = string> = { id: T; label: string; testID?: string };

export function SelectRow<T extends string>({ label, value, selectedId, options, onSelect, token, testID, visible = true, disabled }: {
  label: string; value: string; selectedId: T;
  options: readonly SelectOption<T>[]; onSelect: (id: T) => void;
  token: TokenResolver; testID?: string; visible?: boolean; disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  useEffect(() => { if (!visible) setOpen(false); }, [visible]);
  return (
    <>
      <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} disabled={disabled}
        accessibilityValue={{ text: value }} accessibilityState={{ expanded: open, disabled }}
        onPress={() => { Keyboard.dismiss(); setOpen(true); }}
        style={({ pressed }) => [styles.selectRow, { borderColor: token("border") },
          { opacity: disabled ? 0.48 : pressed ? 0.74 : 1 }]}>
        <Text numberOfLines={1} style={[styles.selectLabel, { color: token("foreground") }]}>{label}</Text>
        <Text numberOfLines={1} style={[styles.selectValue, { color: token("muted-foreground") }]}>{value}</Text>
        <View style={[styles.chevron, { borderColor: token("muted-foreground") }]} />
      </Pressable>
      <Modal transparent visible={open} animationType="fade" supportedOrientations={LANDSCAPE}
        onRequestClose={() => setOpen(false)}>
        <View style={styles.selectOverlay}>
          <Pressable accessible={false} onPress={() => setOpen(false)}
            style={[StyleSheet.absoluteFill, { backgroundColor: token("backdrop") }]} />
          <View accessibilityViewIsModal style={[styles.selectPanel,
            { backgroundColor: token("popover"), borderColor: token("border") }]}>
            <Text accessibilityRole="header" style={[styles.selectTitle, { color: token("foreground"), borderColor: token("border") }]}>{label}</Text>
            <ScrollView keyboardShouldPersistTaps="handled" style={styles.selectList} contentContainerStyle={styles.selectListContent}>
              {options.map(option => {
                const selected = option.id === selectedId;
                return <Pressable key={option.id} testID={option.testID} accessibilityRole="radio"
                  accessibilityState={{ checked: selected }} onPress={() => { setOpen(false); if (!selected) onSelect(option.id); }}
                  style={({ pressed }) => [styles.selectOption, selected && { backgroundColor: token("secondary") }, pressed && styles.pressed]}>
                  <Text style={[styles.selectOptionLabel, { color: token("foreground") }, selected && styles.selectOptionSelected]}>{option.label}</Text>
                  {selected ? <Text style={[styles.selectCheck, { color: token("foreground") }]}>✓</Text> : null}
                </Pressable>;
              })}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  pageHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, minHeight: 40 },
  pageHeaderTitle: { flexDirection: "row", alignItems: "baseline", gap: 12, flexShrink: 1, minWidth: 0 },
  pageTitle: { fontSize: 28, fontWeight: "500", letterSpacing: 0, flexShrink: 1 },
  pageMeta: { fontSize: 12, letterSpacing: 0.2, fontFamily: MONO_FONT },
  pageHeaderActions: { flexDirection: "row", alignItems: "center", justifyContent: "flex-end", flexWrap: "wrap", gap: 8 },

  space: { flex: 1, minWidth: 0 },
  columns: { flex: 1, flexDirection: "row" },
  stack: { paddingBottom: 12, gap: 12 },
  section: { paddingVertical: 2, gap: 12 },
  sectionDivider: { borderTopWidth: StyleSheet.hairlineWidth, marginTop: 16, paddingTop: 16 },
  panelContent: { paddingBottom: 20, gap: 12 },
  leftContent: { paddingRight: 20 },
  rightContent: { paddingLeft: 20 },
  paneDivider: { borderLeftWidth: StyleSheet.hairlineWidth },

  workbench: { flex: 1, minHeight: 0, minWidth: 0 },
  workbenchFrame: { flex: 1, minHeight: 0, flexDirection: "row", width: "100%", maxWidth: 860, alignSelf: "center" },
  indexPane: { width: 264, flexGrow: 0, flexShrink: 0 },
  indexContent: { paddingRight: 20, paddingBottom: 12, gap: 8 },
  detailPane: { flex: 1, minWidth: 0, borderLeftWidth: StyleSheet.hairlineWidth },
  detailContent: { paddingLeft: 20, paddingBottom: 12, alignItems: "flex-start" },
  measure: { width: "100%", maxWidth: 560, gap: 12 },
  fill: { flex: 1, minHeight: 0, minWidth: 0 },
  hidden: { display: "none" },
  narrowContent: { alignItems: "center", paddingBottom: 12 },
  drillHeaderRow: { alignItems: "center", borderBottomWidth: StyleSheet.hairlineWidth, marginBottom: 12, paddingBottom: 8 },
  drillHeader: { flexDirection: "row", alignItems: "center", gap: 12 },
  drillTitle: { flex: 1, minWidth: 0, fontSize: 19, fontWeight: "500" },
  indexCaption: { fontSize: 12, marginLeft: 2 },
  navRow: { minHeight: 48, paddingHorizontal: 10, paddingVertical: 6, gap: 2, justifyContent: "center", borderBottomWidth: StyleSheet.hairlineWidth },
  navRowSelected: { borderWidth: 1, borderRadius: RADIUS.control },
  navRowNested: { marginLeft: 12, minHeight: 40, paddingVertical: 4 },
  navRowTitle: { fontSize: 15, fontWeight: "500", lineHeight: 20 },
  navRowTitleNested: { fontSize: 14 },
  navRowMeta: { fontSize: 12, lineHeight: 16 },
  sectionBlock: { gap: 8 },
  sectionBlockDivider: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 12 },
  sectionHeaderRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  sectionRight: { flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 0 },
  sectionTitle: { ...TEXT.sectionTitle, flexShrink: 1 },
  sectionDescription: { fontSize: 13, lineHeight: 18 },

  action: { alignSelf: "flex-start", minHeight: 44, borderRadius: RADIUS.control, borderWidth: 1, paddingHorizontal: 12, alignItems: "center", justifyContent: "center" },
  compactAction: { paddingHorizontal: 4, minWidth: 44 },
  field: { gap: 2 },
  fieldLabel: { fontSize: 12, letterSpacing: 0 },
  input: { minHeight: 44, borderBottomWidth: StyleSheet.hairlineWidth, paddingHorizontal: 0, paddingVertical: 8, fontSize: 15 },
  multiline: { minHeight: 88, paddingTop: 8, textAlignVertical: "top" },
  mono: { fontFamily: MONO_FONT, fontSize: 13 },

  pressed: { opacity: 0.74 },
  selectRow: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  selectLabel: { fontSize: 15, fontWeight: "500" },
  selectValue: { flex: 1, fontSize: 15, textAlign: "right" },
  // 6×6 的方框只画右边和下边，逆时针转 45° 就是一条不依赖字体的细 chevron。
  chevron: { width: 6, height: 6, borderRightWidth: 1.4, borderBottomWidth: 1.4, transform: [{ rotate: "-45deg" }], marginRight: 4 },
  selectOverlay: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  // 这里不放阴影：弹层靠 backdrop 与 1px border 已经能读出层级，和全应用的平面色阶一致。
  selectPanel: { width: "100%", maxWidth: 360, maxHeight: "80%", borderRadius: RADIUS.panel, borderWidth: 1, paddingBottom: 8 },
  selectTitle: { fontSize: 15, fontWeight: "500", paddingHorizontal: 16, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  selectList: { flexGrow: 0, flexShrink: 1 },
  selectListContent: { paddingHorizontal: 8, paddingTop: 8 },
  selectOption: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 8, borderRadius: RADIUS.small },
  selectOptionLabel: { flex: 1, fontSize: 15 },
  selectOptionSelected: { fontWeight: "500" },
  selectCheck: { fontSize: 14, fontWeight: "500" },
});
