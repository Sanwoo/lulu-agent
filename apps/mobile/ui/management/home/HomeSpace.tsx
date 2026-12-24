import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { JsonObject } from "@lulu/contracts";
import type { AppLocale } from "../../../shared/i18n/messages";
import { formatTileSpanDimensions, packBentoTiles, parseTileSpanDimensions, resolveApplianceCardView, type TileSpan } from "@lulu/home-devices";
import type { HomeControl, HomeView } from "../../../shared/protocol";
import { presentFailure, type BusinessClient, type FailurePresentation } from "../../client";
import { CameraMonitor } from "./CameraMonitor";
import { Action, FeedbackLine, IndexCaption, NavRow, PageHeader, Toggle, Workbench, type SpaceTheme } from "../controls";
import { DeviceControls, HomeCardControls } from "./HomeDeviceControls";
import { HomeServices, type HomeServiceSection } from "./HomeServices";
import { VideoLogin } from "./VideoLogin";
import { RADIUS } from "../../radius";
import { TABULAR_NUMBERS, TEXT } from "../../font";
import { createTranslator, formatMessage } from "../../../shared/i18n/messages";

const spans: TileSpan[] = ["1x1", "2x1", "1x2", "2x2"];
const gap = 10;
const cellHeight = 122;
const reorderThreshold = 56;
const resizeSides = ["right", "bottom", "corner"] as const;

export function HomeSpace({ token, labels, translate, view, client, wide, visible, active, language, nestedBackRef, notice }: SpaceTheme & {
  view: HomeView; client: BusinessClient; wide: boolean; visible: boolean; active: boolean; language: AppLocale;
  nestedBackRef: React.RefObject<(() => void) | undefined>;
  notice: (message: string) => void;
}) {
  const [tab, setTab] = useState<"devices" | "services">("devices");
  const [section, setSection] = useState<HomeServiceSection>("account");
  const [drill, setDrill] = useState(false);
  const [roomId, setRoomId] = useState<string>();
  const [inspectId, setInspectId] = useState<string>();
  const [editingRoom, setEditingRoom] = useState<string>();
  const [movingId, setMovingId] = useState<string>();
  const [orderPreview, setOrderPreview] = useState<{ id: string; offset: number }>();
  const [spanPreview, setSpanPreview] = useState<{ id: string; span: TileSpan }>();
  const drag = useRef<{ id: string; x: number; y: number; offset: number; moved: boolean } | undefined>(undefined);
  const [gridWidth, setGridWidth] = useState(0);
  const [region, setRegion] = useState(view.configuration.region);
  const [failure, setFailure] = useState<FailurePresentation>();
  const [receipts, setReceipts] = useState<Record<string, { text: string; diagnostic?: string }>>({});
  const [busy, setBusy] = useState(false);
  const currentAction = useRef<symbol | undefined>(undefined);
  const deviceActions = useRef(new Set<symbol>());
  const showing = useRef(visible);
  useEffect(() => { showing.current = visible; }, [visible]);
  const foreground = token("foreground");
  const muted = token("muted-foreground");
  const t = createTranslator(translate);
  const feedbackLabels = { show: t("showDiagnostics"), hide: t("hideDiagnostics") };
  const rooms = view.dashboard?.rooms ?? [];
  const room = rooms.find(item => item.id === roomId);
  const editing = Boolean(room && room.id === editingRoom);
  const selected = view.dashboard?.allAppliances.find(item => item.id === inspectId);
  const appliances = room?.appliances ?? view.dashboard?.allAppliances ?? [];
  const displayed = useMemo(() => {
    const next = appliances.map(appliance =>
      spanPreview?.id === appliance.id ? { ...appliance, span: spanPreview.span } : appliance);
    if (room && orderPreview) {
      const from = next.findIndex(appliance => appliance.id === orderPreview.id);
      if (from >= 0) {
        const [moving] = next.splice(from, 1);
        next.splice(from + orderPreview.offset, 0, moving);
      }
    }
    return next;
  }, [appliances, orderPreview, room, spanPreview]);
  const columns = gridWidth >= 510 ? 3 : gridWidth >= 255 ? 2 : 1;
  const columnWidth = (gridWidth - gap * (columns - 1)) / columns;
  const placements = useMemo(() => packBentoTiles(displayed, columns), [columns, displayed]);
  const rows = useMemo(() => Math.max(0, ...placements.map(tile => tile.rowStart + tile.rowSpan - 1)), [placements]);
  const narrowDetail = !wide && drill;

  useEffect(() => {
    if (!visible) return;
    const timer = setInterval(() => {
      if (view.signingIn) return;
      void client.homeRefresh().catch(failure => setFailure(presentFailure(failure, translate)));
    }, 15_000);
    return () => clearInterval(timer);
  }, [client, view.signingIn, visible]);

  useEffect(() => {
    if (visible) return;
    currentAction.current = undefined;
    drag.current = undefined;
    setOrderPreview(undefined);
    setSpanPreview(undefined);
    setBusy(false);
  }, [visible]);

  useEffect(() => {
    const ownedActions = deviceActions.current;
    return () => ownedActions.clear();
  }, [client]);

  useEffect(() => {
    if (inspectId && !selected) setInspectId(undefined);
  }, [inspectId, selected]);

  useEffect(() => {
    if (!editingRoom || (room && room.id === editingRoom)) return;
    drag.current = undefined;
    setEditingRoom(undefined);
    setMovingId(undefined);
    setRoomId(undefined);
    setInspectId(undefined);
    setOrderPreview(undefined);
    setSpanPreview(undefined);
  }, [editingRoom, room]);

  useEffect(() => {
    if (!visible) return;
    const back = view.video.signingIn ? () => void perform({ type: "video.cancel", attempt: view.video.login.attempt })
      : editing ? () => { setEditingRoom(undefined); setMovingId(undefined); setInspectId(undefined); }
      : tab === "services" ? () => { if (!wide && drill) setDrill(false); else setTab("devices"); }
      : inspectId ? () => { setInspectId(undefined); if (!selected) { setDrill(false); setEditingRoom(undefined); setMovingId(undefined); } }
      : !wide && drill ? () => setDrill(false)
      : undefined;
    nestedBackRef.current = back;
    return () => { if (nestedBackRef.current === back) nestedBackRef.current = undefined; };
  }, [visible, wide, drill, editing, inspectId, selected?.id, tab, view.video.signingIn, view.video.login.attempt, nestedBackRef]);

  function showReceipt(id: string, receipt: string, diagnostic?: string) {
    setReceipts(items => ({ ...items, [id]: { text: receipt, diagnostic } }));
  }

  async function perform(input: HomeControl, receiptId?: string) {
    if (currentAction.current && input.type !== "miot.cancel" && input.type !== "video.cancel") return false;
    const action = Symbol();
    currentAction.current = action;
    setFailure(undefined);
    setBusy(true);
    let completed = false;
    const outcome = await client.home(input).then(
      value => ({ value }),
      (error: unknown) => ({ error }),
    );
    if (currentAction.current !== action) return false;
    if ("error" in outcome) {
      setFailure(presentFailure(outcome.error, translate));
    } else {
      const result = outcome.value;
      if (result && "results" in result && receiptId) {
        const results = result.results.map(item => `${item.entity_id} · ${"failure" in item
          ? presentFailure(item.failure, translate).message
          : [item.receipt.status, item.receipt.reason_code && translate(item.receipt.reason_code)].filter(Boolean).join(" · ")}`);
        showReceipt(receiptId, results.join("\n"), JSON.stringify(result.results));
      }
      completed = true;
    }
    if (currentAction.current === action) {
      currentAction.current = undefined;
      setBusy(false);
    }
    return completed;
  }

  async function device(applianceId: string, entity_id: string, domain: string, service: string, service_data?: Record<string, unknown>) {
    const operation = Symbol();
    deviceActions.current.add(operation);
    setFailure(undefined);
    // Page controls build JSON-compatible service data; the UI only narrows the
    // loosely typed builder output at the protocol boundary.
    const outcome = await client.home({ type: "device", command: {
      entity_id, domain, service, ...(service_data ? { service_data: service_data as JsonObject } : {}),
    } }).then(
      value => ({ value }),
      (error: unknown) => ({ error }),
    );
    if ("error" in outcome) {
      if (deviceActions.current.has(operation)) setFailure(presentFailure(outcome.error, translate));
    } else {
      const result = outcome.value;
      if (deviceActions.current.has(operation) && result && "receipt" in result) {
        const { status, reason_code, diagnostics } = result.receipt;
        const receipt = [result.simulation && labels.offlineDemo, status, reason_code && translate(reason_code)]
          .filter(Boolean).join(" · ");
        const diagnostic = diagnostics ? JSON.stringify(diagnostics) : undefined;
        showReceipt(applianceId, receipt, diagnostic);
        if (status === "unknown" || status === "failed" || status === "rejected") {
          setFailure({ message: receipt, diagnostic: diagnostic ?? receipt });
        }
        if (showing.current) {
          if (reason_code === "action_accepted_no_state_criterion") notice(local("动作已发送", "Action sent"));
          else if (reason_code === "action_accepted_state_unverified") notice(local("命令已发送，等待设备状态同步", "Command sent. Waiting for device status"));
        }
      }
    }
    deviceActions.current.delete(operation);
  }

  function selectTile(id: string) {
    if (!editing) { setInspectId(id); return; }
    if (busy) return;
    const targetRoom = rooms.find(item => item.appliances.some(appliance => appliance.id === id));
    if (!movingId || !targetRoom?.appliances.some(appliance => appliance.id === movingId)) {
      setMovingId(id);
      setInspectId(id);
      if (targetRoom) setRoomId(targetRoom.id);
      return;
    }
    if (movingId === id) { setMovingId(undefined); return; }
    void perform({ type: "layout.swap", roomId: targetRoom.id, sourceId: movingId, targetId: id }).then(saved => {
      if (saved) setMovingId(undefined);
    });
  }

  function selectRoom(id?: string) {
    drag.current = undefined;
    setOrderPreview(undefined);
    setSpanPreview(undefined);
    setRoomId(id);
    setInspectId(undefined);
    setMovingId(undefined);
    setEditingRoom(undefined);
  }

  function editTile(id: string) {
    const targetRoom = rooms.find(item => item.appliances.some(appliance => appliance.id === id));
    setRoomId(targetRoom?.id);
    setEditingRoom(targetRoom?.id);
    setMovingId(id);
    setInspectId(id);
  }

  function previewDrag(id: string, x: number, y: number) {
    const current = drag.current;
    if (!current || current.id !== id) return;
    const dx = x - current.x;
    const dy = y - current.y;
    if (Math.max(Math.abs(dx), Math.abs(dy)) <= reorderThreshold) return;
    const index = appliances.findIndex(appliance => appliance.id === id);
    const step = Math.abs(dy) > Math.abs(dx) ? Math.sign(dy) * columns : Math.sign(dx);
    const target = Math.max(0, Math.min(appliances.length - 1, index + current.offset + step));
    Object.assign(current, { x, y, offset: target - index, moved: true });
    setOrderPreview({ id, offset: current.offset });
  }

  function finishDrag(id: string) {
    const current = drag.current;
    drag.current = undefined;
    if (!current || current.id !== id) return;
    if (!current.moved) { selectTile(id); return; }
    setOrderPreview(undefined);
    if (current.offset) {
      setMovingId(id);
      setInspectId(id);
      void perform({ type: "layout.move", id, offset: current.offset });
    }
  }

  function note(text: string) { return <Text style={{ color: muted }} selectable>{text}</Text>; }
  const displayFailure = failure ?? (view.failure ? presentFailure(view.failure, translate) : undefined);
  const local = (zh: string, en: string) => language === "zh-CN" ? zh : en;

  function startVideo() {
    switchTab("services");
    setSection("account");
    if (!wide) setDrill(true);
    void perform({ type: "video.start", region });
  }
  function enableDemo() {
    void perform({ type: "source", source: "simulation", enabled: true }).then(done => {
      if (!done) return;
      switchTab("devices");
      if (!wide) setDrill(true);
    });
  }

  function switchTab(next: "devices" | "services") {
    setFailure(undefined);
    setTab(next);
    setDrill(false);
    setInspectId(undefined);
    setEditingRoom(undefined);
    setMovingId(undefined);
    setOrderPreview(undefined);
    setSpanPreview(undefined);
  }

  function openRoom(id?: string) {
    selectRoom(id);
    if (!wide) setDrill(true);
  }

  function openSection(next: HomeServiceSection) {
    setFailure(undefined);
    setSection(next);
    if (!wide) setDrill(true);
  }

  function closeDetail() {
    setFailure(undefined);
    if (editing) { setEditingRoom(undefined); setMovingId(undefined); setInspectId(undefined); return; }
    if (tab === "services") { setInspectId(undefined); setEditingRoom(undefined); setMovingId(undefined); setDrill(false); return; }
    if (inspectId) {
      setInspectId(undefined);
      if (!selected) { setDrill(false); setEditingRoom(undefined); setMovingId(undefined); }
      return;
    }
    setDrill(false);
  }

  const serviceSections: { id: HomeServiceSection; title: string; meta?: string }[] = [
    { id: "account", title: labels.xiaomiHomeAccount, meta: view.configuration.hasMiotAccount ? labels.signedIn : labels.notConnected },
    { id: "ha", title: labels.connectAHomeAssistantInstance, meta: view.configuration.haUrl || labels.notConnected },
    { id: "demo", title: labels.offlineDemo },
    { id: "sources", title: t("homeAdvancedConnections") },
  ];

  if (view.video.signingIn && visible) return <VideoLogin key={view.video.login.attempt} {...{ token, labels, translate, wide, language }}
    video={view.video} run={perform} />;

  const heading = (text: string) => <Text accessibilityRole="header" style={[styles.heading, { color: foreground }]}>{text}</Text>;
  const tabs = <View style={styles.tabs}>
    <Action testID="home-tab-devices" token={token} label={labels.myDevices} selected={tab === "devices"}
      onPress={() => { if (tab !== "devices") switchTab("devices"); }} />
    <Action testID="home-tab-services" token={token} label={labels.serviceBinding} selected={tab === "services"}
      onPress={() => { if (tab !== "services") switchTab("services"); }} />
  </View>;

  const index = tab === "devices" ? <>
    {tabs}
    <IndexCaption token={token}>{translate(formatMessage("homeRooms"))}</IndexCaption>
    <View style={styles.nav}>
      <NavRow token={token} testID="home-room-all" title={labels.allRoomsShort} selected={!room} onPress={() => openRoom(undefined)} />
      {rooms.map(candidate => <NavRow key={candidate.id} token={token} testID={`home-room-${candidate.id}`} title={candidate.name}
        selected={room?.id === candidate.id} onPress={() => openRoom(candidate.id)} />)}
    </View>
  </> : <>
    {tabs}
    <IndexCaption token={token}>{labels.serviceBinding}</IndexCaption>
    <View style={styles.nav}>
      {serviceSections.map(item => <NavRow key={item.id} token={token} testID={`home-service-${item.id}`} title={item.title} meta={item.meta}
        selected={section === item.id} onPress={() => openSection(item.id)} />)}
    </View>
  </>;

  const grid = <>
    <View style={styles.headingRow}>{narrowDetail ? null : heading(view.dashboard?.homeName || labels.myDevices)}
      <Action testID="home-edit-layout" token={token} label={editing ? labels.doneLayout : labels.editLayout} selected={editing} disabled={!appliances.length} onPress={() => {
        const targetRoom = room?.id ?? rooms[0]?.id;
        if (!editing && !room) selectRoom(targetRoom);
        setEditingRoom(editing ? undefined : targetRoom);
        setMovingId(undefined);
      }} />
    </View>
    {editing ? note(labels.layoutEditBanner) : null}
    {editing && selected ? <View style={styles.actions}>{spans.map(span => <Action key={span} token={token} label={span}
      disabled={busy} selected={selected.span === span}
      onPress={() => void perform({ type: "layout", id: selected.id, patch: { span } })} />)}</View> : null}
    {room ? <>
      <View style={styles.actions}>
        <Action token={token} label={local("本房间全部开启", "Turn on room devices")} disabled={busy || !room.roomPowerEntities.turnOnIds.length}
          onPress={() => void perform({ type: "room.power", roomId: room.id, on: true }, room.id)} />
        <Action token={token} label={local("本房间全部关闭", "Turn off room devices")} disabled={busy || !room.roomPowerEntities.turnOffIds.length}
          onPress={() => void perform({ type: "room.power", roomId: room.id, on: false }, room.id)} />
      </View>
      {receipts[room.id] ? <FeedbackLine token={token} tone="info" message={receipts[room.id].text}
        diagnostic={receipts[room.id].diagnostic} testID={`home-room-receipt-${room.id}`} labels={feedbackLabels} /> : null}
    </> : null}
    {room?.environment.length ? <View style={styles.actions}>{room.environment.map(item =>
      <Text key={item.key} style={[{ color: muted }, TABULAR_NUMBERS]}>{`${item.label} ${item.value}`}</Text>)}</View> : null}
    {!appliances.length ? view.loading ? note(labels.loadingHomeDevices) : <>
      {note(labels.noDevicesFoundConnectXiaomiHomeHome)}
      <Action testID="home-enable-demo-empty" token={token} label={labels.enableDemoDevices}
        disabled={busy || view.signingIn} onPress={enableDemo} />
    </> : null}
    <View onLayout={event => setGridWidth(event.nativeEvent.layout.width)} style={{ height: rows ? rows * (cellHeight + gap) - gap : 0 }}>
      {gridWidth > 0 && placements.map((tile, index) => {
        const appliance = displayed[index];
        const highlighted = (editing ? movingId : inspectId) === tile.id;
        const card = resolveApplianceCardView(appliance, appliance.span, language);
        const trailing = card.header.trailing;
        const summary = [appliance.sourceLabel, card.header.subtitle || appliance.statusBadge].filter(Boolean);
        const subtitle = [...new Set(summary)].join(" · ");
        return <View key={tile.id} testID={`home-device-${tile.id}`} accessibilityState={{ selected: highlighted }}
          style={[styles.tile, {
            left: (tile.colStart - 1) * (columnWidth + gap), top: (tile.rowStart - 1) * (cellHeight + gap),
            width: tile.colSpan * columnWidth + (tile.colSpan - 1) * gap, height: tile.rowSpan * cellHeight + (tile.rowSpan - 1) * gap,
            borderColor: token(highlighted ? "primary" : "border"), backgroundColor: token("secondary"),
          }]}>
          {editing && room ? <View testID={`home-move-${appliance.id}`}
            accessible accessibilityRole="button" accessibilityLabel={card.header.title} accessibilityState={{ selected: highlighted }}
            accessibilityActions={[{ name: "activate" }]} onAccessibilityAction={() => selectTile(tile.id)}
            onStartShouldSetResponder={() => !busy}
            onResponderTerminationRequest={() => false}
            onResponderGrant={event => {
              drag.current = { id: appliance.id, x: event.nativeEvent.pageX, y: event.nativeEvent.pageY, offset: 0, moved: false };
              return true;
            }}
            onResponderMove={event => previewDrag(appliance.id, event.nativeEvent.pageX, event.nativeEvent.pageY)}
            onResponderRelease={() => finishDrag(appliance.id)}
            onResponderTerminate={() => { drag.current = undefined; setOrderPreview(undefined); }}
            style={styles.moveHandle}>
            <Text numberOfLines={2} style={[styles.title, { color: foreground }]}>{card.header.title}</Text>
          </View> : <View style={styles.row}>
            <Pressable testID={`home-card-${tile.id}`} accessibilityRole="button" accessibilityState={{ selected: highlighted }}
              style={styles.tileHeader} onPress={() => selectTile(tile.id)} onLongPress={() => editTile(tile.id)}>
              <Text numberOfLines={1} style={[styles.title, { color: foreground }]}>{card.header.title}</Text>
              <Text numberOfLines={1} style={[{ color: muted }, TABULAR_NUMBERS]}>{subtitle}</Text>
            </Pressable>
            {trailing.kind === "power" ? <Toggle token={token} testID={`home-card-power-${tile.id}`}
              accessibilityLabel={card.header.title} disabled={busy} value={trailing.isOn}
              onValueChange={on => void device(appliance.id, trailing.entityId, trailing.domain, on ? "turn_on" : "turn_off")} />
             : trailing.kind === "badge" ? <Text style={{ color: muted }}>{trailing.label}</Text> : null}
          </View>}
          {editing ? <Text numberOfLines={1} style={[{ color: muted }, TABULAR_NUMBERS]}>{subtitle}</Text> : null}
          {!editing ? <HomeCardControls id={tile.id} card={card} token={token} labels={labels} disabled={busy || !appliance.online}
            open={() => selectTile(tile.id)} edit={() => editTile(tile.id)}
            send={(id, domain, service, data) => void device(appliance.id, id, domain, service, data)} /> : null}
          {editing && room && highlighted ? <TileResizeHandles token={token} busy={busy} columnWidth={columnWidth}
            id={appliance.id} name={appliance.displayName || appliance.name}
            savedSpan={appliances.find(item => item.id === appliance.id)!.span}
            labels={language === "zh-CN" ? ["调整宽度", "调整高度", "调整大小"] : ["Adjust width", "Adjust height", "Resize"]}
            preview={span => setSpanPreview(span && { id: appliance.id, span })}
            commit={span => {
              void perform({ type: "layout", id: appliance.id, patch: { span } }).then(() => setSpanPreview(undefined));
            }} /> : null}
        </View>;
      })}
    </View>
  </>;

  const deviceDetail = selected && !editing ? <>
    {wide ? <Action token={token} label={`← ${labels.myDevices}`} onPress={() => setInspectId(undefined)} /> : null}
    {wide ? heading(selected.displayName || selected.name) : null}
    {note([selected.room, selected.sourceLabel, selected.statusBadge].filter(Boolean).join(" · "))}
    {selected.icon === "camera" ? <CameraMonitor {...{ token, labels, translate, client }} appliance={selected}
      active={visible && active} authorized={view.video.auth.authorized} restoring={view.video.login.busy}
      connectionId={view.connection.connectionId} onLogin={startVideo} /> : null}
    <DeviceControls {...{ token, labels, translate }} appliance={selected} disabled={busy || !selected.online}
      send={(id, domain, service, data) => void device(selected.id, id, domain, service, data)} />
    {receipts[selected.id] ? <FeedbackLine token={token} tone="info" message={receipts[selected.id].text}
      diagnostic={receipts[selected.id].diagnostic} testID="home-receipt" labels={feedbackLabels} /> : null}
  </> : null;

  const drillTitle = tab === "services"
    ? serviceSections.find(item => item.id === section)?.title ?? labels.serviceBinding
    : selected && !editing ? (selected.displayName || selected.name)
    : editing ? labels.editLayout
    : room?.name ?? view.dashboard?.homeName ?? labels.myDevices;
  const drillBackLabel = tab === "services" ? labels.serviceBinding : editing || inspectId ? labels.myDevices : translate(formatMessage("home"));
  const detailKey = tab === "services" ? `service:${section}`
    : inspectId && !editing ? `device:${inspectId}` : editing ? `edit:${editingRoom}` : `grid:${roomId ?? "all"}`;

  return <View style={styles.page}>
    {narrowDetail ? null : <PageHeader title={translate(formatMessage("home"))} meta="Home" token={token} right={
      <Action token={token} label={labels.refresh} disabled={busy || view.loading || view.signingIn || view.configuration.mode === "disabled"}
        onPress={() => void perform({ type: "connect" })} />
    } />}
    {displayFailure ? <FeedbackLine token={token} tone="error" message={displayFailure.message} diagnostic={displayFailure.diagnostic}
      testID="home-error" labels={feedbackLabels} /> : null}
    <Workbench wide={wide} token={token} active={narrowDetail}
      indexScrollKey={`home-index:${tab}`} detailScrollKey={detailKey}
      onBack={closeDetail} backLabel={drillBackLabel} drillTitle={drillTitle}
      index={index}
      detail={tab === "services"
        ? <HomeServices {...{ token, labels, translate, view, language, busy, region, setRegion, perform }} section={section}
          narrowDetail={narrowDetail} visible={visible && (wide || drill)} onStartVideo={startVideo} onEnableDemo={enableDemo} />
        : selected && !editing ? deviceDetail : grid} />
  </View>;
}

function TileResizeHandles({ token, busy, columnWidth, id, name, savedSpan, labels, preview, commit }: {
  token: SpaceTheme["token"]; busy: boolean; columnWidth: number; id: string; name: string; savedSpan: TileSpan;
  labels: [string, string, string]; preview: (span?: TileSpan) => void; commit: (span: TileSpan) => void;
}) {
  const gesture = useRef<{ x: number; y: number; span: TileSpan; dragged: boolean } | undefined>(undefined);
  const initial = parseTileSpanDimensions(savedSpan);
  const gripColor = token("primary");
  function resize(initial: 1 | 2, current: 1 | 2, distance: number, threshold: number): 1 | 2 {
    if (initial === 1) {
      if (distance >= threshold + 8) return 2;
      if (distance <= threshold - 8) return 1;
    } else {
      if (distance <= -(threshold + 8)) return 1;
      if (distance >= -(threshold - 8)) return 2;
    }
    return current;
  }
  return resizeSides.map((side, index) => {
    const tap = () => side === "right"
      ? formatTileSpanDimensions(initial.cols === 1 ? 2 : 1, initial.rows)
      : side === "bottom" ? formatTileSpanDimensions(initial.cols, initial.rows === 1 ? 2 : 1)
      : spans[(spans.indexOf(savedSpan) + 1) % spans.length];
    return <View key={side} testID={`home-resize-${side}-${id}`} accessible accessibilityRole="button"
      accessibilityLabel={`${name} · ${labels[index]}`} accessibilityState={{ disabled: busy }}
      accessibilityActions={[{ name: "activate" }]} onAccessibilityAction={() => { if (!busy) commit(tap()); }}
      onStartShouldSetResponder={() => !busy} onResponderTerminationRequest={() => false}
      onResponderGrant={event => {
        gesture.current = { x: event.nativeEvent.pageX, y: event.nativeEvent.pageY, span: savedSpan, dragged: false };
        return true;
      }}
      onResponderMove={event => {
        const active = gesture.current;
        if (!active) return;
        const dx = event.nativeEvent.pageX - active.x;
        const dy = event.nativeEvent.pageY - active.y;
        active.dragged = active.dragged || Math.max(Math.abs(dx), Math.abs(dy)) > 12;
        if (!active.dragged) return;
        const current = parseTileSpanDimensions(active.span);
        const cols = side === "bottom" ? initial.cols : resize(initial.cols, current.cols, dx, Math.min(96, Math.max(44, columnWidth / 2)));
        const rows = side === "right" ? initial.rows : resize(initial.rows, current.rows, dy, cellHeight / 2);
        const span = formatTileSpanDimensions(cols, rows);
        if (span === active.span) return;
        active.span = span;
        preview(span);
      }}
      onResponderRelease={() => {
        const active = gesture.current;
        gesture.current = undefined;
        if (!active) return;
        const span = active.dragged ? active.span : tap();
        if (span !== savedSpan) commit(span);
        else preview();
      }}
      onResponderTerminate={() => { gesture.current = undefined; preview(); }}
      style={[styles.resizeHandle, side === "right" ? styles.resizeRight : side === "bottom" ? styles.resizeBottom : styles.resizeCorner]}>
      <View pointerEvents="none" style={[styles.resizeGrip, { backgroundColor: gripColor },
        side === "right" ? { width: 4, height: 22 } : side === "bottom" ? { width: 22, height: 4 } : { width: 8, height: 8 }]} />
    </View>;
  });
}

const styles = StyleSheet.create({
  page: { flex: 1, gap: 12 }, actions: { flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  tabs: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  nav: { gap: 2 },
  // 章节标题与它的动作贴在一起，避免「调整布局」被 space-between 推到视口另一头。
  headingRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  heading: { ...TEXT.sectionTitle, flexShrink: 1 },
  title: { fontWeight: "500", fontSize: 15 },
  tile: { position: "absolute", borderWidth: 1, borderRadius: RADIUS.surface, padding: 12, gap: 8, overflow: "hidden" },
  tileHeader: { flex: 1, minHeight: 44, justifyContent: "center", gap: 2 },
  moveHandle: { minHeight: 44, justifyContent: "center" },
  resizeHandle: { position: "absolute", minWidth: 44, minHeight: 44 },
  resizeRight: { right: 0, top: 20, bottom: 44, alignItems: "flex-end", justifyContent: "center", paddingRight: 8 },
  resizeBottom: { bottom: 0, left: 16, right: 44, alignItems: "center", justifyContent: "flex-end", paddingBottom: 8 },
  resizeCorner: { right: 0, bottom: 0, alignItems: "flex-end", justifyContent: "flex-end", padding: 8 },
  resizeGrip: { borderRadius: RADIUS.marker },
});
