import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  ConnectionMode,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  applyNodeChanges,
  useEdgesState,
  useReactFlow,
  useStoreApi,
  type Connection,
  type FinalConnectionState,
  type NodeChange,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import './styles.css';
import iconUrl from './assets/conneko-face.png?inline';
import { checkDiagram, type CheckIssue, type Severity } from './check/checkDiagram';
import { logicReport } from './check/logic';
import { buildModel } from './check/model';
import { wirePatches } from './check/fixes';
import { DEFAULT_WIRE, WIRE_TYPES } from './data/wires';
import { linkShape, withLinkParam } from './devices/link';
import { deviceDefinitions, getDeviceDefinition } from './devices/registry';
import { connectorsMate, isLanPort, resolveDevice } from './devices/resolve';
import { deviceModel, deviceSize, fixUnavailableParams, type ParamValues } from './devices/types';
import { AboutDialog } from './editor/AboutDialog';
import { PrintDialog } from './editor/PrintDialog';
import { LangDialog } from './editor/LangDialog';
import { CurrentDialog } from './editor/CurrentDialog';
import { BulkConnectDialog } from './editor/BulkConnectDialog';
import { BulkAddDialog } from './editor/BulkAddDialog';
import { PrintView, type PrintOptions } from './editor/PrintView';
import { bomCsv, ioCsv, wireCsv } from './export/reports';
import { renderSheetSvg } from './export/sheetSvg';
import { ConnectPicker } from './editor/ConnectPicker';
import { ContextMenu, type MenuItem } from './editor/ContextMenu';
import { DeviceNode } from './editor/DeviceNode';
import { labelLefts as computeLabelLefts } from './editor/labelPlace';
import { linkSidesOf, wireLayout } from './editor/geometry';
import { EditorContext } from './editor/EditorContext';
import { diagramToFlow, flowToDiagram, type DeviceFlowNode, type WireEdgeData, type WireFlowEdge } from './editor/flow';
import { Inspector, type WireDefaults } from './editor/Inspector';
import { PlcEditor, type PlcTab } from './editor/PlcEditor';
import { attachBase, baseTypesFor, needsBase } from './model/plc';
import { ValveEditor } from './editor/ValveEditor';
import { DevicePicker } from './editor/DevicePicker';
import { deviceFamilies, familyOf } from './devices/families';
import { SchematicEditor } from './editor/SchematicEditor';
import { useHistory } from './editor/useHistory';
import { IssuePanel } from './editor/IssuePanel';
import { DEVICE_DRAG_PARAMS, DEVICE_DRAG_TYPE, Palette } from './editor/Palette';
import { QuickAdd } from './editor/QuickAddPopup';
import { contextDefaults, type QuickExtra } from './editor/quickAdd';
import { hiddenGuide } from './editor/paletteSearch';
import { usePlaceMemory } from './editor/placeMemory';
import { KeyHelp } from './editor/KeyHelp';
import { FindPopup } from './editor/FindPopup';
import type { FindHit } from './editor/findInDiagram';
import { fragmentSize, fragmentToText, pasteMessage, textToFragment } from './editor/clipboard';
import { besideLast, freeSpot, freeSpotOrBeside, type Box } from './editor/placement';
import { updateHandlePriority } from './editor/handlePriority';
import { ImportDialog, type ImportOrigin } from './editor/ImportDialog';
import { AiDialog } from './editor/AiDialog';
import { TemplateDialog, TEMPLATE_CATEGORY } from './editor/TemplateDialog';
import { looksLikeDiagram } from './editor/importText';
import { readSource, type SourceResult } from './io/source';
import { normalizeDiagram } from './model/normalize';
import { circuitTemplates, getCircuitTemplate } from './templates';
import { insertTemplate } from './templates/insert';
import { compile } from './lang/compile';
import { printDiagram } from './lang/print';
import { extractFragment, insertFragment, type Fragment } from './model/fragment';
import { numberWires, type NumberingResult } from './model/wireNumbers';
import { applyProposals, proposeConnections } from './model/bulkConnect';
import { SheetTabs } from './editor/SheetTabs';
import { WireEdge } from './editor/WireEdge';
import { buildAiPromptCnk } from './io/aiPrompt';
import { alignableLinkCount, alignLinks, alignLinksAs, setLinkOrientation, verticalLinkCounts } from './model/alignLinks';
import { airCandidates, isAirPort, tubeAttrs } from './model/air';
import { isTubeType } from './data/tubes';
import { computeBus, effectiveParams, mountedPositions } from './model/bus';
import { ioHosts } from './model/io';
import { isManifold, manifoldDevices } from './model/manifold';
import { applyIoCandidate, applyNetwork, applyPowerCandidate, suggestConnections, type Suggestions } from './model/suggest';
import { applyMateCandidate, hasMateCandidates, mateCandidates, type MateCandidate } from './model/mates';
import { isLanCable, LINK_TYPE, NET_LINK_TYPE, linkKey, mountFamily, moveToSheet, nextSheetId, placeLinkAt, promoteLinkNames, removeSheet, replaceDeviceType, splitWireWithLinks, terminalPoint } from './model/ops';
import {
  CABLE_WIRE_TYPE,
  nextDeviceId,
  nextWireId,
  parseDiagram,
  renameExpectDevice,
  renameOperationDevice,
  sheetsOf,
  toDiagramFile,
  type Diagram,
  type DiagramSettings,
  type Sheet,
  type TerminalRef,
} from './model/diagram';
import { sampleDiagram } from './model/sample';
import { buildSchematic, defaultRails } from './schematic/layout';
import { sheetSvg as schematicSheetSvg } from './schematic/svg';
import { newSchematicSheet, pruneSchematic, renameSchematicDevice, type Schematic } from './schematic/model';

const nodeTypes = { device: DeviceNode };
const edgeTypes = { wire: WireEdge };
const SEVERITY_RANK: Record<Severity, number> = { error: 3, warning: 2, info: 1 };

function worst(map: Map<string, Severity>, id: string, s: Severity) {
  const cur = map.get(id);
  if (!cur || SEVERITY_RANK[s] > SEVERITY_RANK[cur]) map.set(id, s);
}

/** 位置を除いた図面の内容（チェック結果の再計算を、機器の移動中に行わないためのキー） */
function topologyKey(d: Diagram) {
  return JSON.stringify([
    d.devices.map((x) => [x.id, x.type, x.params, x.mount, x.sheet, x.comments, x.note]),
    d.wires.map((w) => ({ ...w, bend: undefined, route: undefined, fromSide: undefined, toSide: undefined })),
    d.settings,
    d.sheets,
  ]);
}

/**
 * 装着したユニットを親の位置に合わせて並べる。装着先がなくなったユニットは装着を解除する。
 * 変更がなければ同じ配列を返す。
 */
function arrangeMounted(ns: DeviceFlowNode[]): DeviceFlowNode[] {
  if (!ns.some((n) => n.data.mount)) return ns;
  const ids = new Set(ns.map((n) => n.id));
  let changed = false;
  let out = ns.map((n) => {
    if (!n.data.mount || ids.has(n.data.mount.device)) return n;
    changed = true;
    const { mount: _, ...data } = n.data;
    return { ...n, data, draggable: true, zIndex: undefined };
  });
  const pos = mountedPositions(flowToDiagram(out, []).devices, getDeviceDefinition);
  out = out.map((n) => {
    const p = pos.get(n.id);
    if (!p || (p.x === n.position.x && p.y === n.position.y && n.zIndex === 1)) return n;
    changed = true;
    return { ...n, position: p, zIndex: 1 };
  });
  return changed ? out : ns;
}

/** 表示の切り替え（閲覧者ごとの便利機能としてブラウザに保存。保存できなくても動く） */
function loadToggle(key: string): boolean {
  try {
    return localStorage.getItem(key) !== 'off';
  } catch {
    return true;
  }
}

function saveToggle(key: string, on: boolean) {
  try {
    localStorage.setItem(key, on ? 'on' : 'off');
  } catch {
    // 保存できない環境では何もしない
  }
}

/** シートの機器の範囲（置く位置の重なりを避けるのに使う。測った大きさがあればそれを使う） */
/** 機器を入れたとき、シート全体を見せるのは、全体を入れてもこの拡大率以上で見えるときだけ */
const WHOLE_SHEET_ZOOM = 0.5;

function deviceBoxes(ns: DeviceFlowNode[], sheetId: string): Box[] {
  return ns
    .filter((n) => n.data.sheet === sheetId)
    .map((n) => {
      const d = getDeviceDefinition(n.data.deviceType);
      const size = d ? deviceSize(d, n.data.params) : { width: 100, height: 100 };
      return { x: n.position.x, y: n.position.y, w: n.measured?.width ?? size.width, h: n.measured?.height ?? size.height };
    });
}

/** 回路テンプレートを置くとき、まわりの機器との間にあける余白[px] */
const TEMPLATE_MARGIN = 70;

/** 機器の大きさ（断片の大きさを求めるのに使う） */
const sizeOfType = (type: string, params: Diagram['devices'][number]['params']) => {
  const d = getDeviceDefinition(type);
  return d ? deviceSize(d, params) : { width: 100, height: 100 };
};

/** 画面の機器を、電線の計算に使う形（位置つき）にする */
function layoutDevices(ns: DeviceFlowNode[]) {
  return ns.map((n) => ({ id: n.id, type: n.data.deviceType, x: n.position.x, y: n.position.y }));
}

function Editor() {
  const initial = useMemo(() => diagramToFlow(sampleDiagram), []);
  const [nodes, setNodesRaw] = useState<DeviceFlowNode[]>(() => arrangeMounted(initial.nodes));
  const [edges, setEdges, onEdgesChange] = useEdgesState<WireFlowEdge>(initial.edges);
  const [settings, setSettings] = useState<DiagramSettings>(sampleDiagram.settings ?? {});
  const [sheets, setSheets] = useState<Sheet[]>(() => sheetsOf(sampleDiagram));
  const [sheet, setSheet] = useState<string>(() => sheetsOf(sampleDiagram)[0].id);
  // 展開図（配置）と、表示中のモード・展開図のシート
  const [schematic, setSchematic] = useState<Schematic | undefined>(sampleDiagram.schematic);
  const [mode, setMode] = useState<'diagram' | 'schematic'>('diagram');
  const [schematicSheet, setSchematicSheet] = useState<string>(() => sampleDiagram.schematic?.sheets[0]?.id ?? '');
  /** 右クリックメニュー・上のバーのドロップダウン（anchor は開いた上のバーのボタン。もう一度押したら閉じるのに使う） */
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[]; anchor?: string } | null>(null);
  /** クイック追加の窓（画面上の位置と、置くキャンバスの座標） */
  /** connectFrom: 端子から引いた電線の先で開いたとき、置いた機器とつなぐ端子 */
  const [quickAdd, setQuickAdd] = useState<{ x: number; y: number; at: { x: number; y: number }; connectFrom?: TerminalRef } | null>(null);
  const [keyHelp, setKeyHelp] = useState(false);
  /** 図面の中を探す窓（画面上の位置） */
  const [find, setFind] = useState<{ x: number; y: number } | null>(null);
  /** 線番を自動で付けたときの、同じ線に違う線番が付いている組 */
  const [numberConflicts, setNumberConflicts] = useState<NumberingResult['conflicts'] | null>(null);
  /** 置いたときの記憶（最近使った機器・前に選んだ機種）。パレットとクイック追加で共有する */
  const placeMemory = usePlaceMemory();
  const [plcEditor, setPlcEditor] = useState<{ id: string; tab: PlcTab } | null>(null);
  const [valveEditor, setValveEditor] = useState<string | null>(null);
  const [about, setAbout] = useState(false);
  /** 「機種を選ぶ」ダイアログ（置くとき、または置いた機器の機種を変えるとき） */
  const [devicePicker, setDevicePicker] = useState<
    { mode: 'add'; familyId: string; initial: string; onChosen: (type: string) => void } | { mode: 'replace'; deviceId: string } | null
  >(null);
  const [printDialog, setPrintDialog] = useState(false);
  const [langDialog, setLangDialog] = useState(false);
  const [currentDialog, setCurrentDialog] = useState(false);
  /**
   * まとめてつなぐ: クリックを待っているとき、1 台目の機器（'' なら 1 台目のクリックを待っている。null なら待っていない）と、
   * 確認ダイアログを開いている 2 台
   */
  const [bulkFrom, setBulkFrom] = useState<string | null>(null);
  const [bulk, setBulk] = useState<{ a: string; b: string } | null>(null);
  /** 展開図のまとめて追加のダイアログ */
  const [bulkAdd, setBulkAdd] = useState(false);
  /** 前に印刷したときの設定（次に印刷ダイアログを開いたときの既定） */
  const [lastPrint, setLastPrint] = useState<PrintOptions | null>(null);
  const [printing, setPrinting] = useState<PrintOptions | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [showMarkers, setShowMarkers] = useState(() => loadToggle('conneko.markers'));
  const [showNotes, setShowNotes] = useState(() => loadToggle('conneko.notes'));
  // 「動きの確認」で動かしているときに、電圧がかかっている機器（図面の上で光らせる）
  const [energized, setEnergized] = useState<Set<string>>(() => new Set());
  const [picker, setPicker] = useState<null | {
    x: number;
    y: number;
    at: { x: number; y: number };
    from: { device: string; terminal: string };
    suggestions: Suggestions;
    mates: MateCandidate[];
    /** 置いた機器が見えるよう表示を合わせる（インスペクタから開いた場合。ドラッグなら離した位置に置くので不要） */
    fit?: boolean;
    /** 「ほかの機器を探して置く…」を出す（電気の端子から引いたとき） */
    findable?: boolean;
  }>(null);
  // 機器の変更のたびに、装着したユニットを親に合わせて並べ直す
  const setNodes = useCallback((update: DeviceFlowNode[] | ((ns: DeviceFlowNode[]) => DeviceFlowNode[])) => {
    setNodesRaw((ns) => arrangeMounted(typeof update === 'function' ? update(ns) : update));
  }, []);
  const onNodesChange = useCallback(
    (changes: NodeChange<DeviceFlowNode>[]) => setNodes((ns) => applyNodeChanges(changes, ns)),
    [setNodes],
  );
  const [wireDefaults, setWireDefaults] = useState<WireDefaults>({ ...DEFAULT_WIRE });
  /** 引いた電線の色・太さを、回路に合わせて自動で直すか */
  const [wireAuto, setWireAuto] = useState(true);
  /** いま引いた電線（配線チェックの結果が出たら、色・太さを回路に合わせる） */
  const drawnWires = useRef<Set<string>>(new Set());
  /** クリップボードに書けなかったときの、AI 用の文面 */
  const [promptFallback, setPromptFallback] = useState<string | null>(null);
  /** 読み込みの窓（ファイルを開く・AI の返答・読めなかった貼り付け） */
  const [importDialog, setImportDialog] = useState<{ text: string; origin: ImportOrigin; fileName?: string } | null>(null);
  const [aiDialog, setAiDialog] = useState(false);
  const [templateDialog, setTemplateDialog] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const { screenToFlowPosition, fitView, deleteElements, getViewport } = useReactFlow<DeviceFlowNode, WireFlowEdge>();
  /** 入れた機器を画面に見せる（revealDevices。定義より前の処理から呼ぶための参照） */
  const revealRef = useRef<(ids: string[]) => void>(() => {});
  const flowStore = useStoreApi<DeviceFlowNode, WireFlowEdge>();

  /** サンプル図面を開いている（起動した直後もサンプル）ことの案内を出す */
  const [sampleNote, setSampleNote] = useState(true);
  const notify = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((t) => (t === msg ? null : t)), 3000);
  }, []);

  // --- チェック ---
  const diagram = useMemo<Diagram>(
    () => ({ ...flowToDiagram(nodes, edges, sheets), settings, ...(schematic ? { schematic } : {}) }),
    [nodes, edges, settings, sheets, schematic],
  );
  const topo = topologyKey(diagram);
  // 「動きの確認」用: 動きの期待（settings.expect）を除いたキー（期待を足しても、動かしている途中の状態をやり直さない）
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const simTopo = useMemo(() => (settings.expect ? topologyKey({ ...diagram, settings: { ...settings, expect: undefined } }) : topo), [topo]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const issues = useMemo(() => checkDiagram(diagram, getDeviceDefinition), [topo]);
  // 装着で決まる入出力の先頭番号などを加えたパラメータ
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const bus = useMemo(() => computeBus(diagram.devices, getDeviceDefinition), [topo]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const params = useMemo(() => new Map(diagram.devices.map((d) => [d.id, effectiveParams(d, bus)])), [bus, topo]);
  // 向きが「自動」のリンクは、つないだ相手の端子のある側に電線をつなぐ（相手が右にあれば右につなぎ、矢印は左を向く）
  const linkSides = useMemo(
    () => linkSidesOf(layoutDevices(nodes), flowToDiagram([], edges).wires, (id) => params.get(id), getDeviceDefinition),
    [nodes, edges, params],
  );
  const shownParams = useMemo(() => {
    if (!linkSides.size) return params;
    const out = new Map(params);
    for (const [id, side] of linkSides) out.set(id, { ...params.get(id), side });
    return out;
  }, [params, linkSides]);

  const resolvedOf = useCallback(
    (nodeId: string, type?: string) => {
      const def = type ? getDeviceDefinition(type) : undefined;
      return def ? resolveDevice(def, shownParams.get(nodeId)) : undefined;
    },
    [shownParams],
  );

  // --- 配線のスタブ長とレーン（重なり回避）。表示中のシートの電線だけで重なりを避ける ---
  const { lanes, geometry } = useMemo(
    () =>
      wireLayout(
        layoutDevices(nodes.filter((n) => n.data.sheet === sheet)),
        flowToDiagram([], edges).wires,
        (id) => shownParams.get(id),
        getDeviceDefinition,
      ),
    [nodes, edges, shownParams, sheet],
  );

  // 機器名のラベルの位置（上から来る線を避ける）。表示中のシートの機器と電線で決める
  const labelLefts = useMemo(
    () =>
      computeLabelLefts(
        nodes.filter((n) => n.data.sheet === sheet).map((n) => ({ id: n.id, type: n.data.deviceType, x: n.position.x, y: n.position.y, ...(n.data.mount ? { mount: n.data.mount } : {}) })),
        flowToDiagram([], edges).wires,
        geometry,
        lanes,
        getDeviceDefinition,
        (id) => shownParams.get(id),
      ),
    [nodes, edges, geometry, lanes, shownParams, sheet],
  );

  // --- シートと移動 ---
  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;
  const edgesRef = useRef(edges);
  edgesRef.current = edges;

  /** シートを切り替え、そのシートの機器（ids を指定すればそれ）が見えるように表示する */
  const showSheet = useCallback(
    (id: string, ids?: string[]) => {
      setSheet(id);
      // 表示が切り替わって機器の大きさが測られてから合わせる（ids がなければ表示中の機器すべて）
      window.setTimeout(() => {
        if (ids?.length) fitView({ nodes: ids.map((x) => ({ id: x })), padding: 0.5, duration: 350, maxZoom: 1.3 });
        else fitView({ padding: 0.15, duration: 350, maxZoom: 1.5 });
      }, 80);
    },
    [fitView],
  );

  const switchSheet = useCallback(
    (id: string) => {
      setNodes((ns) => ns.map((n) => (n.selected ? { ...n, selected: false } : n)));
      setEdges((es) => es.map((e) => (e.selected ? { ...e, selected: false } : e)));
      showSheet(id);
    },
    [setNodes, setEdges, showSheet],
  );

  /** 機器へ移動する（シートを切り替えて選択する） */
  const focusDevice = useCallback(
    (id: string) => {
      const n = nodesRef.current.find((x) => x.id === id);
      if (!n) return;
      setNodes((ns) => ns.map((x) => (x.selected !== (x.id === id) ? { ...x, selected: x.id === id } : x)));
      setEdges((es) => es.map((e) => (e.selected ? { ...e, selected: false } : e)));
      showSheet(n.data.sheet, [id]);
    },
    [setNodes, setEdges, showSheet],
  );

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const linkPeers = useMemo(() => {
    const out = new Map<string, { id: string; sheet: string; sheetName: string }[]>();
    for (const d of diagram.devices) {
      if (!getDeviceDefinition(d.type)?.netLabel) continue;
      const k = linkKey(d.type, String(d.params?.name ?? '').trim());
      const sheetId = d.sheet ?? sheets[0].id;
      out.set(k, [...(out.get(k) ?? []), { id: d.id, sheet: sheetId, sheetName: sheets.find((s) => s.id === sheetId)?.name ?? '' }]);
    }
    return out;
  }, [topo]);

  // I/O を持つ PLC（親と装着したユニット）
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const ioDevices = useMemo(() => new Set(ioHosts(diagram, getDeviceDefinition).flatMap((h) => mountFamily(diagram, h))), [topo]);
  // ユニットを装着できる PLC（親と装着したユニット）
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const plcDevices = useMemo(
    () =>
      new Set(
        diagram.devices
          .filter(
            (d) =>
              (getDeviceDefinition(d.type)?.bus?.host && !isManifold(getDeviceDefinition(d.type))) ||
              needsBase(diagram, d.id, getDeviceDefinition, deviceDefinitions),
          )
          .flatMap((d) => mountFamily(diagram, d.id)),
      ),
    [topo],
  );


  // マニホールド（親と装着した連）
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const valveDevices = useMemo(() => manifoldDevices(diagram, getDeviceDefinition), [topo]);

  const context = useMemo(() => {
    const deviceSeverity = new Map<string, Severity>();
    const wireSeverity = new Map<string, Severity>();
    for (const i of issues) {
      i.devices.forEach((d) => worst(deviceSeverity, d, i.severity));
      i.wires.forEach((w) => worst(wireSeverity, w, i.severity));
    }
    return { deviceSeverity, wireSeverity, lanes, geometry, issues, params: shownParams, hosts: new Set(bus.groups.keys()), labelLefts, linkPeers, onJump: focusDevice, showMarkers, showNotes, energized };
  }, [issues, lanes, geometry, shownParams, bus, labelLefts, linkPeers, focusDevice, showMarkers, showNotes, energized]);

  // シートごとの最も重い指摘（タブに印を付ける）
  const sheetSeverity = useMemo(() => {
    const bySheet = new Map<string, Severity>();
    const sheetOfDevice = new Map(nodes.map((n) => [n.id, n.data.sheet]));
    const sheetOfWire = new Map(edges.map((e) => [e.id, sheetOfDevice.get(e.source)]));
    for (const i of issues) {
      for (const s of new Set([...i.devices.map((d) => sheetOfDevice.get(d)), ...i.wires.map((w) => sheetOfWire.get(w))])) {
        if (s) worst(bySheet, s, i.severity);
      }
    }
    return bySheet;
  }, [issues, nodes, edges]);

  const sheetCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const n of nodes) counts.set(n.data.sheet, (counts.get(n.data.sheet) ?? 0) + 1);
    return counts;
  }, [nodes]);

  // 表示中のシートの機器・電線だけを描く（ほかは hidden）
  const shownNodes = useMemo(() => nodes.map((n) => (n.data.sheet === sheet ? n : { ...n, hidden: true })), [nodes, sheet]);
  const shownEdges = useMemo(() => {
    const visible = new Set(nodes.filter((n) => n.data.sheet === sheet).map((n) => n.id));
    return edges.map((e) => (visible.has(e.source) && visible.has(e.target) ? e : { ...e, hidden: true }));
  }, [nodes, edges, sheet]);

  /** 編集操作の結果（Diagram）を、選択状態などを保ったまま反映する */
  const applyDiagram = useCallback(
    (next: Diagram, message?: string) => {
      const flow = diagramToFlow(next);
      setNodes((ns) => {
        const old = new Map(ns.map((n) => [n.id, n]));
        return flow.nodes.map((n) => {
          const o = old.get(n.id);
          return o ? { ...o, position: n.position, data: n.data, draggable: n.draggable ?? true } : n;
        });
      });
      setEdges((es) => {
        const old = new Map(es.map((e) => [e.id, e]));
        return flow.edges.map((e) => {
          const o = old.get(e.id);
          return o ? { ...o, source: e.source, sourceHandle: e.sourceHandle, target: e.target, targetHandle: e.targetHandle, data: e.data } : e;
        });
      });
      setSheets(sheetsOf(next));
      if (message) notify(message);
    },
    [setNodes, setEdges, notify],
  );

  /**
   * PLC エディタを開く。ベースユニットに装着して使う CPU（三菱 iQ-R）がまだ単独なら、ベースユニットと電源ユニットを付けてから開く
   */
  const openPlc = useCallback(
    (id: string, tab: PlcTab) => {
      if (tab === 'rack' && needsBase(diagram, id, getDeviceDefinition, deviceDefinitions)) {
        const r = attachBase(diagram, id, getDeviceDefinition, deviceDefinitions);
        if (r.baseId) {
          applyDiagram(r.diagram, `${id} を装着する ${r.added.join('・')}（ベースユニット・電源ユニット）を付けました`);
          setPlcEditor({ id: r.baseId, tab });
          return;
        }
      }
      setPlcEditor({ id, tab });
    },
    [diagram, applyDiagram],
  );

  // リンクの名前がなくなったら（リンクの削除・名前の変更・I/O の切断など）、「名前-2」などを元の名前に戻す
  const linkNameKey = [...linkPeers.keys()]
    .filter((k) => k.startsWith(`${LINK_TYPE}|`))
    .map((k) => k.slice(LINK_TYPE.length + 1))
    .filter(Boolean)
    .sort()
    .join('\n');
  const prevLinkNames = useRef(linkNameKey);
  const skipPromote = useRef(false);
  useEffect(() => {
    const before = prevLinkNames.current.split('\n').filter(Boolean);
    prevLinkNames.current = linkNameKey;
    // 別の図面を読み込んだときは対象外
    if (skipPromote.current) {
      skipPromote.current = false;
      return;
    }
    const now = new Set(linkNameKey.split('\n'));
    const gone = before.filter((n) => !now.has(n));
    if (!gone.length) return;
    const next = promoteLinkNames(diagram, gone);
    if (next !== diagram) applyDiagram(next, `リンク「${gone.join('・')}」がなくなったため、番号付きのリンクを元の名前に戻しました`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkNameKey]);

  // --- 元に戻す・やり直す ---
  // 図面全体（位置・曲がり・シート・設定を含む）を文字列にしたものを記録する
  const snapshot = useMemo(() => JSON.stringify(toDiagramFile(diagram)), [diagram]);
  const restore = useCallback(
    (json: string) => {
      const d = parseDiagram(json);
      // 戻した結果リンクの名前がなくなっても、番号付きのリンクの名前は変えない
      skipPromote.current = true;
      applyDiagram(d);
      setSettings(d.settings ?? {});
      setSchematic(d.schematic);
      const ss = sheetsOf(d);
      setSheet((cur) => (ss.some((x) => x.id === cur) ? cur : ss[0].id));
      setSchematicSheet((cur) => (d.schematic?.sheets.some((x) => x.id === cur) ? cur : (d.schematic?.sheets[0]?.id ?? '')));
    },
    [applyDiagram],
  );
  const history = useHistory(snapshot, restore);
  const { checkpoint } = history;
  const undo = useCallback(() => history.undo() && notify('元に戻しました'), [history, notify]);
  const redo = useCallback(() => history.redo() && notify('やり直しました'), [history, notify]);

  // --- 保存していない変更 ---
  // 最後に保存した（または読み込んだ・新規にした）ときの図面と、いまの図面を比べる。
  // 読み込みの直後は機器の並べ直しなどで図面が少し変わるため、しばらくの間の変化は「保存済み」に含める
  const [savedSnapshot, setSavedSnapshot] = useState(snapshot);
  const settleClean = useRef(Date.now() + 1500);
  useEffect(() => {
    if (Date.now() < settleClean.current) setSavedSnapshot(snapshot);
  }, [snapshot]);
  /** 読み込み・新規の直後に呼ぶ（その結果の図面を保存済みとみなす） */
  const markLoaded = useCallback(() => {
    settleClean.current = Date.now() + 800;
  }, []);
  const dirty = snapshot !== savedSnapshot;
  // 保存していない変更があれば、タブを閉じる・再読み込みの前にブラウザの確認を出す（ブラウザへの自動保存はしない方針）
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  // --- 展開図 ---
  // 機器を消したら、その要素の配置も消す
  const deviceIdsKey = nodes.map((n) => n.id).join('\n');
  useEffect(() => {
    const ids = new Set(deviceIdsKey.split('\n').filter(Boolean));
    setSchematic((s) => pruneSchematic(s, ids));
  }, [deviceIdsKey]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const schematicBuild = useMemo(() => (mode === 'schematic' && schematic ? buildSchematic(diagram, getDeviceDefinition) : null), [topo, schematic, mode]);

  /** 展開図のモードにする（展開図がなければ 1 枚作り、母線を電源の出力から選んでおく） */
  const openSchematic = useCallback(() => {
    if (!schematic?.sheets.length) {
      const rails = defaultRails(buildSchematic({ ...diagram, schematic: undefined }, getDeviceDefinition).railCandidates);
      const first = { ...newSchematicSheet(undefined), rails };
      setSchematic({ sheets: [first] });
      setSchematicSheet(first.id);
    } else if (!schematic.sheets.some((x) => x.id === schematicSheet)) {
      setSchematicSheet(schematic.sheets[0].id);
    }
    setMode('schematic');
  }, [schematic, schematicSheet, diagram]);

  const exportSchematic = useCallback(() => {
    if (!schematic?.sheets.length) return;
    const doc = (schematicBuild ?? buildSchematic(diagram, getDeviceDefinition)).doc;
    download(JSON.stringify(doc, null, 1), 'schematic', 'json', 'application/json');
    notify('展開図 JSON を書き出しました。tools/dxf の Python スクリプトで DXF に変換できます');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schematic, schematicBuild, diagram, notify]);

  /** 表示中の展開図のシートを SVG で保存する（複数ページのシートはページごとに 1 ファイル） */
  const exportSchematicSvg = useCallback(() => {
    if (!schematic?.sheets.length) return;
    const id = schematic.sheets.some((x) => x.id === schematicSheet) ? schematicSheet : schematic.sheets[0].id;
    const doc = (schematicBuild ?? buildSchematic(diagram, getDeviceDefinition)).doc;
    const pages = doc.sheets.filter((p) => (p.source ?? p.id) === id);
    pages.forEach((p) => download(schematicSheetSvg(doc, p), `schematic-${p.id}`, 'svg', 'image/svg+xml'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schematic, schematicSheet, schematicBuild, diagram]);

  // --- シートの編集 ---
  const addSheet = useCallback(() => {
    const id = nextSheetId({ devices: [], wires: [], sheets });
    setSheets((ss) => [...ss, { id, name: `シート${ss.length + 1}` }]);
    switchSheet(id);
  }, [sheets, switchSheet]);

  const deleteSheet = useCallback(
    (id: string) => {
      const count = nodes.filter((n) => n.data.sheet === id).length;
      const name = sheets.find((s) => s.id === id)?.name;
      if (count && !window.confirm(`シート「${name}」と、そこにある ${count} 台の機器を削除しますか？`)) return;
      const next = removeSheet(diagram, id);
      applyDiagram(next);
      if (sheet === id) switchSheet(sheetsOf(next)[0].id);
    },
    [nodes, sheets, diagram, applyDiagram, sheet, switchSheet],
  );

  const moveSheetTab = useCallback((id: string, delta: -1 | 1) => {
    setSheets((ss) => {
      const i = ss.findIndex((s) => s.id === id);
      const j = i + delta;
      if (i < 0 || j < 0 || j >= ss.length) return ss;
      const out = [...ss];
      [out[i], out[j]] = [out[j], out[i]];
      return out;
    });
  }, []);

  const moveDevicesToSheet = useCallback(
    (ids: string[], sheetId: string) => {
      const name = sheets.find((s) => s.id === sheetId)?.name ?? sheetId;
      applyDiagram(moveToSheet(diagram, ids, sheetId, getDeviceDefinition), `${ids.join(', ')} をシート「${name}」へ移しました（またがる電線はリンクにしました）`);
    },
    [sheets, diagram, applyDiagram],
  );

  const moveToNewSheet = useCallback(
    (ids: string[]) => {
      const id = nextSheetId({ devices: [], wires: [], sheets });
      const withSheet = { ...diagram, sheets: [...sheets, { id, name: `シート${sheets.length + 1}` }] };
      applyDiagram(moveToSheet(withSheet, ids, id, getDeviceDefinition), `${ids.join(', ')} を新しいシートへ移しました`);
    },
    [sheets, diagram, applyDiagram],
  );

  // --- 機器の追加 ---
  /** 置いたばかりで、ベースユニットを付ける CPU の機器 ID */
  const pendingBase = useRef<string | null>(null);
  useEffect(() => {
    const id = pendingBase.current;
    if (!id || !diagram.devices.some((x) => x.id === id)) return;
    pendingBase.current = null;
    if (!needsBase(diagram, id, getDeviceDefinition, deviceDefinitions)) return;
    const r = attachBase(diagram, id, getDeviceDefinition, deviceDefinitions);
    if (r.baseId) applyDiagram(r.diagram, `${id} を装着する ${r.added.join('・')}（ベースユニット・電源ユニット）を付けました。増設ユニットは「ユニット構成…」で足します`);
  }, [diagram, applyDiagram]);

  /**
   * 機器を置く。at（機器の中心）を省くと表示の中央に置き、ほかの機器に重ならない位置まで右・下へずらす。
   * avoid を指定すると、at がほかの機器に重なるとき重ならない近くの位置へずらす（クイック追加）。
   * 置く機器の名前（予定）を返す
   */
  const addDevice = useCallback(
    (type: string, at?: { x: number; y: number }, options?: { avoid?: boolean; params?: ParamValues }): string | undefined => {
      const def = getDeviceDefinition(type);
      if (!def) return undefined;
      const center = !at;
      let pos = at;
      if (!pos) {
        const r = canvasRef.current?.getBoundingClientRect();
        pos = screenToFlowPosition({ x: (r?.left ?? 0) + (r?.width ?? 800) / 2, y: (r?.top ?? 0) + (r?.height ?? 600) / 2 });
      }
      // ベースユニットに装着して使う CPU（三菱 iQ-R）は、置いたあとにベースユニットと電源ユニットを付ける（下の effect）
      if (def.bus?.role === 'cpu' && !def.bus.host && baseTypesFor(def, deviceDefinitions).length) {
        pendingBase.current = nextDeviceId(def.labelPrefix, nodesRef.current.map((n) => n.id));
      }
      setNodes((ns) => {
        const id = nextDeviceId(def.labelPrefix, ns.map((n) => n.id));
        // クリックで置くときは、最後に置いた機器の右隣（電線の通る余白をあけて。端まで行ったら下の段）へ並べる
        if (center && pos) {
          const p = besideLast({ x: pos.x - def.width / 2, y: pos.y - def.height / 2, w: def.width, h: def.height }, deviceBoxes(ns, sheet));
          pos = { x: p.x + def.width / 2, y: p.y + def.height / 2 };
        } else if (options?.avoid && pos) {
          const p = freeSpot({ x: pos.x - def.width / 2, y: pos.y - def.height / 2, w: def.width, h: def.height }, deviceBoxes(ns, sheet));
          pos = { x: p.x + def.width / 2, y: p.y + def.height / 2 };
        }
        const place = pos!;
        // 置いた機器が画面の外（重ならない位置へずらした結果など）なら、見えるところへ画面を移す
        revealRef.current([id]);
        return [
          ...ns.map((n) => ({ ...n, selected: false })),
          {
            id,
            type: 'device',
            position: { x: Math.round(place.x - def.width / 2), y: Math.round(place.y - def.height / 2) },
            // 検索で電流を打って選んだとき（「ブレーカー 50A」）は、その定格で置く
            data: { deviceType: type, sheet, ...(options?.params ? { params: options.params } : {}) },
            selected: true,
          },
        ];
      });
      return nextDeviceId(def.labelPrefix, nodesRef.current.map((n) => n.id));
    },
    [screenToFlowPosition, setNodes, sheet],
  );

  /** パレット・クイック追加から機器を置く（置いた機種を「最近使った機器」とファミリーの既定に覚える） */
  const { remember } = placeMemory;
  const placeType = useCallback(
    (type: string, at?: { x: number; y: number }, options?: { avoid?: boolean; params?: ParamValues }) => {
      remember(type);
      return addDevice(type, at, options);
    },
    [remember, addDevice],
  );

  /** クイック追加を開く（画面上の位置。そこを置く位置にする） */
  const openQuickAdd = useCallback(
    (clientX: number, clientY: number) => {
      setMenu(null);
      setQuickAdd({ x: clientX, y: clientY, at: screenToFlowPosition({ x: clientX, y: clientY }) });
    },
    [screenToFlowPosition],
  );
  /** マウスがキャンバスの上にあればその位置、なければ表示中の中央でクイック追加を開く */
  const pointerOnCanvas = useRef<{ x: number; y: number } | null>(null);
  const openQuickAddHere = useCallback(() => {
    const p = pointerOnCanvas.current;
    if (p) return openQuickAdd(p.x, p.y);
    const r = canvasRef.current?.getBoundingClientRect();
    if (r) openQuickAdd(r.left + r.width / 2, r.top + r.height / 2);
  }, [openQuickAdd]);

  const closeQuickAdd = useCallback(() => setQuickAdd(null), []);

  const onDrop = useCallback(
    (e: React.DragEvent) => {
      const type = e.dataTransfer.getData(DEVICE_DRAG_TYPE);
      if (!type) return;
      e.preventDefault();
      // パレットの検索で電流を打って選んだ機器（「ブレーカー 50A」）は、その定格で置く
      let params: ParamValues | undefined;
      try {
        const raw = e.dataTransfer.getData(DEVICE_DRAG_PARAMS);
        params = raw ? (JSON.parse(raw) as ParamValues) : undefined;
      } catch {
        params = undefined;
      }
      addDevice(type, screenToFlowPosition({ x: e.clientX, y: e.clientY }), { params });
    },
    [addDevice, screenToFlowPosition],
  );

  // --- 断片の挿入（貼り付け・複製）とクリップボード ---
  const diagramRef = useRef(diagram);
  diagramRef.current = diagram;

  /** 入れた機器（ids）だけを選んだ状態にする */
  const selectAdded = useCallback(
    (ids: string[]) => {
      const added = new Set(ids);
      // 範囲選択の枠が残っていると、入れた機器の端子の上にかぶるので消す
      flowStore.setState({ nodesSelectionActive: false });
      setNodes((ns) => ns.map((n) => (!!n.selected !== added.has(n.id) ? { ...n, selected: added.has(n.id) } : n)));
      setEdges((es) => es.map((e) => (e.selected ? { ...e, selected: false } : e)));
    },
    [flowStore, setNodes, setEdges],
  );

  /**
   * 断片を、いま表示しているシートの topLeft（断片の左上）に入れる。avoid なら既存の機器に重ならない近くへずらす。
   * 入れた機器を選択状態にし、トーストで知らせる（verb は「貼り付けました」など）。1 回の操作として元に戻せる。
   * 読み込み・AI・テンプレートから断片を入れるときもこれを使う
   */
  const insertFragmentAt = useCallback(
    (f: Fragment, topLeft: { x: number; y: number }, verb: string, options?: { avoid?: boolean }) => {
      if (!f.devices.length) return null;
      let at = { x: Math.round(topLeft.x / 10) * 10, y: Math.round(topLeft.y / 10) * 10 };
      if (options?.avoid) {
        const size = fragmentSize(f, sizeOfType);
        at = freeSpotOrBeside({ ...at, w: size.width, h: size.height }, deviceBoxes(nodesRef.current, sheet));
      }
      // 直前の操作とくっつかず、1 回の「元に戻す」で戻せるよう、入れる前の図面を記録しておく
      checkpoint();
      const r = insertFragment(diagramRef.current, f, { at, sheet, lookup: getDeviceDefinition });
      applyDiagram(r.diagram, pasteMessage(verb, r, f.wires.length));
      selectAdded(r.added);
      return r;
    },
    [sheet, applyDiagram, checkpoint, selectAdded],
  );

  /**
   * 入れた機器が画面の外にはみ出すなら、拡大率は上げずに見えるところへ移す。
   * 図面が小さいうちはシート全体を見せる（前に置いた機器が画面の外へ押し出されないように）。
   * 全体を入れると小さくなりすぎる図面では、入れた機器だけを見せる
   */
  const revealDevices = useCallback(
    (ids: string[]) => {
      window.setTimeout(() => {
        const r = canvasRef.current?.getBoundingClientRect();
        const ns = nodesRef.current.filter((n) => ids.includes(n.id));
        if (!r || !ns.length) return;
        const vp = getViewport();
        const size = (n: DeviceFlowNode) => ({ w: n.measured?.width ?? 100, h: n.measured?.height ?? 100 });
        const inView = ns.every((n) => {
          const { w, h } = size(n);
          const x = n.position.x * vp.zoom + vp.x;
          const y = n.position.y * vp.zoom + vp.y;
          return x >= 0 && y >= 0 && x + w * vp.zoom <= r.width && y + h * vp.zoom <= r.height;
        });
        if (inView) return;
        const all = nodesRef.current.filter((n) => n.data.sheet === ns[0].data.sheet);
        const bw = Math.max(...all.map((n) => n.position.x + size(n).w)) - Math.min(...all.map((n) => n.position.x));
        const bh = Math.max(...all.map((n) => n.position.y + size(n).h)) - Math.min(...all.map((n) => n.position.y));
        const zoomAll = Math.min(r.width / (bw * 1.3), r.height / (bh * 1.3));
        if (zoomAll >= WHOLE_SHEET_ZOOM) fitView({ nodes: all.map((n) => ({ id: n.id })), padding: 0.15, duration: 300, maxZoom: vp.zoom });
        else fitView({ nodes: ids.map((id) => ({ id })), padding: 0.25, duration: 300, maxZoom: vp.zoom });
      }, 80);
    },
    [getViewport, fitView],
  );
  revealRef.current = revealDevices;

  // --- 回路テンプレート ---
  /** テンプレートの大きさ（重ならない位置を探すのに使う。コンパイルは 1 回だけ） */
  const templateSizes = useRef(new Map<string, { width: number; height: number }>());
  const templateSize = useCallback((id: string) => {
    const known = templateSizes.current.get(id);
    if (known) return known;
    const t = getCircuitTemplate(id);
    const r = t ? compile(t.source, { lookup: getDeviceDefinition, defs: deviceDefinitions }) : null;
    const size = r ? fragmentSize(extractFragment(r.diagram, r.diagram.devices.map((d) => d.id), getDeviceDefinition), sizeOfType) : { width: 400, height: 300 };
    templateSizes.current.set(id, size);
    return size;
  }, []);

  /**
   * 回路テンプレートを、表示中のシートに入れる。center（キャンバスの座標）を中心に、なければ表示の中央に置き、
   * 既存の機器に重ならない近くへずらす。入れた機器を選び、案内をトーストに出す。1 回の「元に戻す」で戻せる
   */
  const insertTemplateAt = useCallback(
    (id: string, center?: { x: number; y: number }) => {
      const t = getCircuitTemplate(id);
      if (!t) return undefined;
      const size = templateSize(id);
      let c = center;
      if (!c) {
        const r = canvasRef.current?.getBoundingClientRect();
        c = screenToFlowPosition({ x: (r?.left ?? 0) + (r?.width ?? 800) / 2, y: (r?.top ?? 0) + (r?.height ?? 600) / 2 });
      }
      // 回路どうしの間は、機器名・リンク・電線が重ならないよう、機器 1 台を置くときより広くあける
      const m = TEMPLATE_MARGIN;
      const want = { x: Math.round((c.x - size.width / 2) / 10) * 10 - m, y: Math.round((c.y - size.height / 2) / 10) * 10 - m, w: size.width + m * 2, h: size.height + m * 2 };
      const spot = freeSpotOrBeside(want, deviceBoxes(nodesRef.current, sheet));
      const at = { x: spot.x + m, y: spot.y + m };
      checkpoint();
      let r: ReturnType<typeof insertTemplate>;
      try {
        r = insertTemplate(diagramRef.current, t, { at, sheet, lookup: getDeviceDefinition, defs: deviceDefinitions });
      } catch (e) {
        notify(`「${t.name}」を入れられませんでした（${(e as Error).message}）`);
        return undefined;
      }
      applyDiagram(r.diagram, r.message);
      selectAdded(r.added);
      revealDevices(r.added);
      return r.message;
    },
    [templateSize, screenToFlowPosition, sheet, checkpoint, applyDiagram, notify, selectAdded, revealDevices],
  );

  /** クイック追加に機器のほかに出す候補（回路テンプレート）。「正逆」「非常停止」「PLC」などと打つと出る */
  const quickExtras = useMemo<QuickExtra[]>(
    () =>
      circuitTemplates.map((t) => ({
        id: `tpl:${t.id}`,
        name: t.name,
        detail: t.description,
        keywords: [...t.keywords, TEMPLATE_CATEGORY[t.category], 'テンプレート', '回路'],
        group: '回路テンプレート',
      })),
    [],
  );
  const pickQuickExtra = useCallback(
    (id: string, at: { x: number; y: number }) => {
      if (id.startsWith('tpl:')) insertTemplateAt(id.slice(4), at);
    },
    [insertTemplateAt],
  );

  /** 最後に自分がコピーした文字と断片（同じ文字を貼り付けるときは断片をそのまま使い、電線の曲がりを保つ） */
  const clipMemory = useRef<{ text: string; fragment: Fragment } | null>(null);
  /** 最後に貼り付けた位置（同じ位置に続けて貼るときは +40,+40 ずつずらす） */
  const lastPaste = useRef<{ x: number; y: number; n: number } | null>(null);

  /** コピー・切り取りの対象: 表示中のシートで選んでいる機器（ids を指定すればそれ） */
  const copyTargets = useCallback(() => nodesRef.current.filter((n) => n.selected && n.data.sheet === sheet).map((n) => n.id), [sheet]);

  /** 機器 ids を断片にして覚え、配線言語の文字を返す */
  const copyDevices = useCallback((ids: string[]) => {
    const fragment = extractFragment(diagramRef.current, ids, getDeviceDefinition);
    const text = fragmentToText(fragment, getDeviceDefinition);
    clipMemory.current = { text, fragment };
    return { text, fragment };
  }, []);

  /** 機器 ids を消す（切り取り）。装着したユニットと、その機器だけにつないだリンクも消す */
  const removeDevices = useCallback(
    (ids: string[], fragment: Fragment) => {
      const d = diagramRef.current;
      const gone = new Set(ids);
      for (const x of d.devices) if (x.mount && gone.has(x.mount.device)) gone.add(x.id);
      for (const x of fragment.devices) {
        if (gone.has(x.id) || !getDeviceDefinition(x.type)?.netLabel) continue;
        const ws = d.wires.filter((w) => w.from.device === x.id || w.to.device === x.id);
        if (ws.every((w) => gone.has(w.from.device === x.id ? w.to.device : w.from.device))) gone.add(x.id);
      }
      deleteElements({ nodes: [...gone].map((id) => ({ id })) });
    },
    [deleteElements],
  );

  /** 貼り付ける左上: client（画面上の位置）、なければマウスの位置、なければ表示の中央に断片の中心を合わせる */
  const pasteTopLeft = useCallback(
    (f: Fragment, client?: { x: number; y: number }) => {
      const size = fragmentSize(f, sizeOfType);
      let p = client ?? pointerOnCanvas.current;
      if (!p) {
        const r = canvasRef.current?.getBoundingClientRect();
        p = { x: (r?.left ?? 0) + (r?.width ?? 800) / 2, y: (r?.top ?? 0) + (r?.height ?? 600) / 2 };
      }
      const c = screenToFlowPosition(p);
      const base = { x: c.x - size.width / 2, y: c.y - size.height / 2 };
      const last = lastPaste.current;
      if (last && Math.abs(last.x - base.x) < 8 && Math.abs(last.y - base.y) < 8) last.n++;
      else lastPaste.current = { ...base, n: 0 };
      const n = lastPaste.current!.n;
      return { x: base.x + n * 40, y: base.y + n * 40 };
    },
    [screenToFlowPosition],
  );

  /** 文字を貼り付ける（自分がコピーした文字なら覚えた断片、ほかは配線言語・図面 JSON として読む） */
  const pasteClipboardText = useCallback(
    (raw: string, client?: { x: number; y: number }) => {
      const text = raw.replace(/\r\n/g, '\n');
      const mem = clipMemory.current;
      let f: Fragment;
      if (mem && text === mem.text) f = mem.fragment;
      else {
        const r = textToFragment(text, getDeviceDefinition, deviceDefinitions);
        if (!r.ok) {
          // 図面のつもりの文字（JSON・配線言語らしい）なら、読み込みの窓で誤りを見せる。そうでなければ知らせるだけ
          if (looksLikeDiagram(text)) setImportDialog({ text, origin: 'paste' });
          else notify(r.message);
          return;
        }
        f = r.fragment;
      }
      insertFragmentAt(f, pasteTopLeft(f, client), '貼り付けました', { avoid: true });
    },
    [notify, insertFragmentAt, pasteTopLeft],
  );

  /** 選んだ機器（ids）を複製する（選んだものの右隣の空いている場所に置く） */
  const duplicateDevices = useCallback(
    (ids: string[]) => {
      if (!ids.length) return;
      const f = extractFragment(diagramRef.current, ids, getDeviceDefinition);
      // 断片の範囲（装着したユニットは親から位置が決まるので数えない）
      const inFragment = new Set(f.devices.map((x) => x.id));
      const free = nodesRef.current.filter((n) => inFragment.has(n.id) && !(n.data.mount && inFragment.has(n.data.mount.device)));
      if (!free.length) return;
      const boxes = deviceBoxes(free, sheet);
      const right = Math.max(...boxes.map((b) => b.x + b.w));
      const y = Math.min(...boxes.map((b) => b.y));
      const size = fragmentSize(f, sizeOfType);
      const at = freeSpotOrBeside({ x: Math.round((right + 60) / 10) * 10, y, w: size.width, h: size.height }, deviceBoxes(nodesRef.current, sheet));
      const r = insertFragmentAt(f, at, '複製しました');
      if (r) revealDevices(r.added);
    },
    [insertFragmentAt, sheet, revealDevices],
  );

  /** メニューからコピー（クリップボードに書けなくても、覚えた断片は貼り付けに使える） */
  const copyFromMenu = useCallback(
    (ids: string[]) => {
      const { text } = copyDevices(ids);
      const done = () => notify(`機器 ${ids.length} 台をコピーしました（配線言語の文字として、ほかのタブやメモ帳・AI にも貼り付けられます）`);
      navigator.clipboard?.writeText(text).then(done, () => notify(`機器 ${ids.length} 台をコピーしました（この画面の中で貼り付けられます）`)) ?? done();
    },
    [copyDevices, notify],
  );

  /** メニューから貼り付け（クリップボードを読めなければ、覚えている断片を使う） */
  const pasteFromMenu = useCallback(
    (client: { x: number; y: number }) => {
      const fallback = () => {
        const mem = clipMemory.current;
        if (mem) insertFragmentAt(mem.fragment, pasteTopLeft(mem.fragment, client), '貼り付けました', { avoid: true });
        else notify('貼り付けるものがありません（機器を選んで Ctrl+C でコピーするか、配線言語・図面 JSON の文字を Ctrl+V で貼り付けます）');
      };
      if (!navigator.clipboard?.readText) return fallback();
      navigator.clipboard.readText().then((t) => (t.trim() ? pasteClipboardText(t, client) : fallback()), fallback);
    },
    [insertFragmentAt, pasteTopLeft, pasteClipboardText, notify],
  );

  // document の copy / cut / paste で clipboardData を読み書きする（キーの処理ではないので、権限の確認が出ない）。
  // 入力欄・配線言語のエディタ・ダイアログにフォーカスがあるときは何もしない
  const clipActions = useRef({ mode, copyTargets, copyDevices, removeDevices, pasteClipboardText, notify });
  clipActions.current = { mode, copyTargets, copyDevices, removeDevices, pasteClipboardText, notify };
  useEffect(() => {
    const blocked = () => {
      if (document.querySelector('.modal-backdrop, .quick-add')) return true;
      const a = document.activeElement as HTMLElement | null;
      return !!a && (!!a.closest('input, textarea, select, .cm-editor, .connect-picker, .context-menu') || a.isContentEditable);
    };
    const onCopy = (e: ClipboardEvent) => {
      const h = clipActions.current;
      if (h.mode !== 'diagram' || blocked() || !e.clipboardData) return;
      // 画面の文字を選んでいるときは、ふつうの文字のコピーにする
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && sel.toString().trim()) return;
      const ids = h.copyTargets();
      if (!ids.length) return;
      const { text, fragment } = h.copyDevices(ids);
      e.clipboardData.setData('text/plain', text);
      e.preventDefault();
      if (e.type === 'cut') {
        h.removeDevices(ids, fragment);
        h.notify(`機器 ${ids.length} 台を切り取りました（Ctrl+V で貼り付け）`);
      } else h.notify(`機器 ${ids.length} 台をコピーしました（配線言語の文字として、ほかのタブやメモ帳・AI にも貼り付けられます）`);
    };
    const onPaste = (e: ClipboardEvent) => {
      const h = clipActions.current;
      if (h.mode !== 'diagram' || blocked() || !e.clipboardData) return;
      e.preventDefault();
      h.pasteClipboardText(e.clipboardData.getData('text/plain'));
    };
    document.addEventListener('copy', onCopy);
    document.addEventListener('cut', onCopy);
    document.addEventListener('paste', onPaste);
    return () => {
      document.removeEventListener('copy', onCopy);
      document.removeEventListener('cut', onCopy);
      document.removeEventListener('paste', onPaste);
    };
  }, []);

  // --- 配線 ---
  const terminalOf = useCallback(
    (nodeId: string, handle?: string | null) => {
      const n = nodes.find((x) => x.id === nodeId);
      return n && handle ? resolvedOf(n.id, n.data.deviceType)?.terminal(handle) : undefined;
    },
    [nodes, resolvedOf],
  );

  const onConnect = useCallback(
    (c: Connection) => {
      // 同じ 2 つの端子の間には、2 本目を引かない（気づかずに重ねて引くと、線番表・部品表に余分な電線が出る）
      const same = (e: WireFlowEdge, a: string, ah: string | null | undefined, b: string, bh: string | null | undefined) => e.source === a && e.sourceHandle === ah && e.target === b && e.targetHandle === bh;
      if (edgesRef.current.some((e) => same(e, c.source, c.sourceHandle, c.target, c.targetHandle) || same(e, c.target, c.targetHandle, c.source, c.sourceHandle))) {
        notify('この 2 つの端子の間には、もう電線があります（2 本目は引きません）');
        return false;
      }
      const isCable = !!terminalOf(c.source, c.sourceHandle)?.connector;
      // エアのポートどうしはチューブ（種類・色は前回引いたチューブに合わせる）
      const air = isAirPort(terminalOf(c.source, c.sourceHandle)) && isAirPort(terminalOf(c.target, c.targetHandle));
      const lastTube = air ? [...edges].reverse().find((e) => e.data && isTubeType(e.data.wireType))?.data : undefined;
      const tube = air ? tubeAttrs(diagram, { device: c.source, terminal: c.sourceHandle ?? '' }, { device: c.target, terminal: c.targetHandle ?? '' }, getDeviceDefinition, lastTube) : undefined;
      const id = nextWireId(edgesRef.current.map((e) => e.id));
      // 電線は、配線チェックの結果を見て色・太さを回路に合わせる（下の effect）
      if (wireAuto && !tube && !isCable) drawnWires.current.add(id);
      setEdges((es) => [
        ...es,
        {
          id: es.some((e) => e.id === id) ? nextWireId(es.map((e) => e.id)) : id,
          type: 'wire',
          source: c.source,
          sourceHandle: c.sourceHandle,
          target: c.target,
          targetHandle: c.targetHandle,
          data: tube ? { ...tube } : isCable ? { color: 'black', sizeSq: 0, wireType: CABLE_WIRE_TYPE } : { ...wireDefaults },
        },
      ]);
      return true;
    },
    [setEdges, wireDefaults, wireAuto, terminalOf, edges, diagram, notify],
  );

  /** 指摘の電線を、指摘に付いた直し方（色・太さ）で直す。only を渡すと、その電線だけ */
  const applyWireFixes = useCallback(
    (list: CheckIssue[], only?: Set<string>) => {
      const patches = wirePatches(list, only);
      if (patches.size) setEdges((es) => es.map((e) => (patches.has(e.id) && e.data ? { ...e, data: { ...e.data, ...patches.get(e.id) } } : e)));
      return patches.size;
    },
    [setEdges],
  );

  // いま引いた電線の色・太さを回路に合わせる（接地は緑/黄、直流の制御回路は青、保護機器の定格に足りない太さは太く）。
  // 引いた直後の変更なので、「元に戻す」では電線を引く操作と一緒に戻る
  useEffect(() => {
    if (!drawnWires.current.size) return;
    const ids = drawnWires.current;
    if (![...ids].some((id) => edges.some((e) => e.id === id))) return;
    drawnWires.current = new Set();
    applyWireFixes(issues, ids);
  }, [issues, edges, applyWireFixes]);

  // コネクタは同じ種類（または変換ケーブルのある種類）のコネクタとだけ（ケーブルで）つなげる
  const isValidConnection = useCallback(
    (c: Connection | WireFlowEdge) => {
      if (c.source === c.target && c.sourceHandle === c.targetHandle) return false;
      // エアのポートはエアのポートとだけ（チューブで）つなぐ
      if (isAirPort(terminalOf(c.source, c.sourceHandle)) !== isAirPort(terminalOf(c.target, c.targetHandle))) return false;
      const a = terminalOf(c.source, c.sourceHandle)?.connector;
      const b = terminalOf(c.target, c.targetHandle)?.connector;
      return a || b ? !!a && !!b && connectorsMate(a, b) : true;
    },
    [terminalOf],
  );

  // 端子から引いた電線を何もないところで離したら、接続先の候補（電源・PLC の空き入出力・リンク）を出す
  const onConnectEnd = useCallback(
    (event: MouseEvent | TouchEvent, state: FinalConnectionState) => {
      setConnecting(false);
      if (state.isValid || state.toHandle || !state.fromNode || !state.fromHandle?.id) return;
      const target = event.target as Element | null;
      const from = { device: state.fromNode.id, terminal: state.fromHandle.id };
      // 端子が 1 つだけの機器（リンクなど）は、箱の上で離してもその端子につなぐ（小さな端子を狙わなくてよい）
      const over = target?.closest('.react-flow__node')?.getAttribute('data-id');
      const node = over && over !== from.device ? nodes.find((n) => n.id === over) : undefined;
      const only = node ? resolvedOf(node.id, node.data.deviceType)?.terminals : undefined;
      if (node && only?.length === 1) {
        const c: Connection = { source: from.device, sourceHandle: from.terminal, target: node.id, targetHandle: only[0].id };
        // すでに電線がある 2 つの端子なら、onConnect が知らせて引かない
        if (isValidConnection(c) && onConnect(c)) {
          // 箱の上で離してつないだときは、つながったことを知らせる（電線が短く、見て分かりにくい）
          const name = String(node.data.params?.name ?? '').trim();
          notify(name ? `リンク〈${name}〉につなぎました` : `${node.id} につなぎました`);
        }
        return;
      }
      if (!target?.closest('.react-flow__pane')) {
        // 端子がいくつもある機器の本体の上で離した: どの端子か決められないので、つながらなかったことを知らせる
        if (node) notify(`${node.id} の端子の上で離すと、つながります（機器の本体の上では、どの端子か決められません）`);
        return;
      }
      // エアのポートは、流れの向きが合うエア機器の候補を出す（電気の接続先は出さない）
      if (isAirPort(terminalOf(from.device, from.terminal))) {
        const cands = airCandidates(diagram, from, deviceDefinitions, getDeviceDefinition);
        if (!cands.length) return;
        const pt = 'changedTouches' in event ? event.changedTouches[0] : event;
        setPicker({
          x: pt.clientX,
          y: pt.clientY,
          at: screenToFlowPosition({ x: pt.clientX, y: pt.clientY }),
          from,
          suggestions: { power: [], io: [], defaultName: '' },
          mates: cands,
        });
        return;
      }
      // コネクタは、LAN ポートならネットワーク、ほかはつなげる機器の候補を出す（候補がなければ出さない）
      const conn = terminalOf(from.device, from.terminal)?.connector;
      const mates = hasMateCandidates(conn) ? mateCandidates(diagram, from, deviceDefinitions, getDeviceDefinition) : [];
      if (conn && !isLanPort(conn) && !mates.length) return;
      const point = 'changedTouches' in event ? event.changedTouches[0] : event;
      setPicker({
        x: point.clientX,
        y: point.clientY,
        at: screenToFlowPosition({ x: point.clientX, y: point.clientY }),
        from,
        suggestions: suggestConnections(diagram, from, getDeviceDefinition),
        mates,
        findable: !conn,
      });
    },
    [terminalOf, screenToFlowPosition, diagram, nodes, resolvedOf, isValidConnection, onConnect, notify],
  );

  // インスペクタの「つなぐ機器を選ぶ」: 候補はコネクタの外側（電線が出る向きへ少し離した位置）に置く
  const pickMate = useCallback(
    (device: string, terminal: string, anchor: DOMRect) => {
      const from = { device, terminal };
      const p = terminalPoint(diagram, from, getDeviceDefinition);
      const mates = mateCandidates(diagram, from, deviceDefinitions, getDeviceDefinition);
      if (!p || !mates.length) {
        notify(`${device}.${terminal} につなげる機器が見つかりません`);
        return;
      }
      const away = 160;
      const dir = { top: [0, -1], bottom: [0, 1], left: [-1, 0], right: [1, 0] }[p.side];
      setPicker({
        // インスペクタに重ならないよう、ボタンの左に出す（はみ出す分は ConnectPicker が画面内に収める）
        x: anchor.left - 310,
        y: anchor.top,
        at: { x: p.x + dir[0] * away, y: p.y + dir[1] * away },
        from,
        suggestions: suggestConnections(diagram, from, getDeviceDefinition),
        mates,
        fit: true,
      });
    },
    [diagram, notify],
  );

  // --- 編集 ---
  // 電線を 2 本以上選んでいて、機器を選んでいない（または範囲選択で機器も 2 台以上選んだ）ときは、電線をまとめて編集する
  const selectedNodes = nodes.filter((n) => n.selected);
  const selectedEdges = edges.filter((e) => e.selected);
  const multiWire = selectedEdges.length > 1 && selectedNodes.length !== 1;
  const selectedNode = multiWire ? undefined : selectedNodes[0];
  // 図面に合わせた既定の機種（AC の電源だけの図面なら、表示灯は AC のもの）。置いてある機種の組み合わせが変わったときだけ求める
  const placedTypes = [...new Set(diagram.devices.map((d) => d.type))].sort().join('\n');
  const placeHint = useMemo(() => contextDefaults(placedTypes.split('\n').flatMap((t) => getDeviceDefinition(t) ?? [])), [placedTypes]);

  // 選んだ機器の「電圧がかかる条件」（動きの読み返し。機器を選んでいる間だけ求める）
  const selectedId = selectedNode?.id;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const selectedLogic = useMemo(() => {
    if (!selectedId) return undefined;
    const report = logicReport(buildModel(diagram, getDeviceDefinition, () => {}));
    return { loads: report.loads.filter((l) => l.device === selectedId), inputs: report.inputs.filter((x) => x.device === selectedId) };
  }, [topo, selectedId]);
  const selectedEdge = selectedNode ? undefined : selectedEdges[0];

  const renameDevice = useCallback(
    (oldId: string, newId: string): string | null => {
      if (!newId) return '機器名を入力してください';
      if (/[\s.]/.test(newId)) return '空白と「.」は使えません';
      if (nodes.some((n) => n.id === newId)) return `「${newId}」はすでに使われています`;
      setNodes((ns) =>
        ns.map((n) => {
          const renamed = n.id === oldId ? { ...n, id: newId } : n;
          return renamed.data.mount?.device === oldId ? { ...renamed, data: { ...renamed.data, mount: { ...renamed.data.mount, device: newId } } } : renamed;
        }),
      );
      setEdges((es) =>
        es.map((e) => ({ ...e, source: e.source === oldId ? newId : e.source, target: e.target === oldId ? newId : e.target })),
      );
      setSchematic((s) => renameSchematicDevice(s, oldId, newId));
      setSettings((s) => renameExpectDevice(renameOperationDevice(s, oldId, newId), oldId, newId));
      return null;
    },
    [nodes, setNodes, setEdges],
  );

  const changeParam = useCallback(
    (id: string, key: string, value: number | string) => {
      setNodes((ns) =>
        ns.map((n) => {
          if (n.id !== id) return n;
          // リンクは向きとつなぐ側が食い違わないよう、もう一方も合わせる。ほかの機器は、選べなくなったパラメータを選べる値に直す
          const def = getDeviceDefinition(n.data.deviceType);
          const params = def?.netLabel ? withLinkParam(n.data.params, key, value) : def ? fixUnavailableParams(def, { ...n.data.params, [key]: value }) : { ...n.data.params, [key]: value };
          return { ...n, data: { ...n.data, params } };
        }),
      );
    },
    [setNodes],
  );

  /** リンク ids の向きを切り替える（横のものが 1 つでもあれば全部を縦に、なければ全部を横にする） */
  const toggleLinkOrientation = useCallback(
    (ids: string[]) => {
      const links = diagram.devices.filter((x) => ids.includes(x.id) && getDeviceDefinition(x.type)?.netLabel);
      if (!links.length) return;
      const vertical = links.some((x) => !linkShape(x.params).vertical);
      applyDiagram(
        setLinkOrientation(diagram, links.map((x) => x.id), vertical, getDeviceDefinition),
        `${links.length === 1 ? links[0].id : `リンク ${links.length} 個`}を${vertical ? '縦' : '横'}向きにしました`,
      );
    },
    [diagram, applyDiagram],
  );
  // V キー: 選んだリンクの縦・横を切り替える（展開図の「縦にする」と同じキー）
  useEffect(() => {
    if (mode !== 'diagram') return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.closest('input, textarea, select') || t.isContentEditable)) return;
      if (e.ctrlKey || e.metaKey || e.altKey || (e.key !== 'v' && e.key !== 'V')) return;
      const ids = nodes.filter((n) => n.selected).map((n) => n.id);
      if (!ids.length) return;
      e.preventDefault();
      toggleLinkOrientation(ids);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mode, nodes, toggleLinkOrientation]);

  const changeNote = useCallback(
    (id: string, note: string) => {
      setNodes((ns) =>
        ns.map((n) => {
          if (n.id !== id) return n;
          const { note: _, ...data } = n.data;
          return { ...n, data: note ? { ...data, note } : data };
        }),
      );
    },
    [setNodes],
  );

  const changeWire = useCallback(
    (id: string, patch: Partial<WireEdgeData>) => {
      setEdges((es) => es.map((e) => (e.id === id && e.data ? { ...e, data: { ...e.data, ...patch } } : e)));
    },
    [setEdges],
  );

  const deleteSelected = useCallback(() => {
    deleteElements({ nodes: nodes.filter((n) => n.selected), edges: edges.filter((e) => e.selected) });
  }, [deleteElements, nodes, edges]);

  const selectIssue = useCallback(
    (issue: CheckIssue) => {
      const wireSet = new Set(issue.wires);
      const nodeIds = new Set(issue.devices);
      for (const e of edges) {
        if (wireSet.has(e.id)) {
          nodeIds.add(e.source);
          nodeIds.add(e.target);
        }
      }
      setNodes((ns) => ns.map((n) => ({ ...n, selected: issue.devices.includes(n.id) && issue.wires.length === 0 })));
      setEdges((es) => es.map((e) => ({ ...e, selected: wireSet.has(e.id) && e.id === issue.wires[0] })));
      // 指摘のある機器のシートへ切り替える（複数のシートにまたがる場合は最初の機器のシート）
      const first = nodes.find((n) => nodeIds.has(n.id));
      if (first) {
        const ids = [...nodeIds].filter((id) => nodes.find((n) => n.id === id)?.data.sheet === first.data.sheet);
        showSheet(first.data.sheet, ids);
      }
    },
    [edges, nodes, setNodes, setEdges, showSheet],
  );

  const selectWire = useCallback(
    (id: string) => {
      const e = edges.find((x) => x.id === id);
      const src = e && nodes.find((n) => n.id === e.source);
      if (!e || !src) return;
      setNodes((ns) => ns.map((n) => (n.selected ? { ...n, selected: false } : n)));
      setEdges((es) => es.map((x) => (x.selected !== (x.id === id) ? { ...x, selected: x.id === id } : x)));
      showSheet(src.data.sheet, [e.source, e.target]);
    },
    [edges, nodes, setNodes, setEdges, showSheet],
  );

  /** 電線をまとめて変える（種類を変えて、その種類にない太さの電線は中ほどの太さにする） */
  const changeWires = useCallback(
    (ids: string[], patch: Partial<WireEdgeData>) => {
      const set = new Set(ids);
      const type = patch.wireType ? WIRE_TYPES.find((t) => t.id === patch.wireType) : undefined;
      setEdges((es) =>
        es.map((e) => {
          if (!set.has(e.id) || !e.data) return e;
          const data = { ...e.data, ...patch };
          if (type && patch.sizeSq === undefined && !type.sizes.includes(data.sizeSq)) data.sizeSq = type.sizes[Math.floor(type.sizes.length / 2)];
          return { ...e, data };
        }),
      );
    },
    [setEdges],
  );

  // --- 線番を自動で付ける ---
  const autoNumber = useCallback(() => {
    const r = numberWires(diagram, getDeviceDefinition);
    if (r.diagram !== diagram) applyDiagram(r.diagram, `線番を付けました: 新しく ${r.assigned} 本、同じ線から写した ${r.propagated} 本`);
    else notify(r.conflicts.length ? `付ける線番はありませんでした（同じ線に違う線番が ${r.conflicts.length} 組あります）` : '付ける線番はありませんでした');
    setNumberConflicts(r.conflicts.length ? r.conflicts : null);
  }, [diagram, applyDiagram, notify]);
  // 一覧を出している間に図面が変わったら（元に戻す・線番の書き換えなど）、いまの図面で出し直す（なくなれば閉じる）
  useEffect(() => {
    setNumberConflicts((cur) => {
      if (!cur) return cur;
      const c = numberWires(diagram, getDeviceDefinition).conflicts;
      return c.length ? c : null;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topo]);

  // --- 図面の中を探す ---
  const openFind = useCallback(() => {
    setMenu(null);
    setQuickAdd(null);
    const r = canvasRef.current?.getBoundingClientRect();
    setFind({ x: r ? Math.max(8, r.left + r.width / 2 - 180) : 200, y: (r?.top ?? 100) + 12 });
  }, []);
  const closeFind = useCallback(() => setFind(null), []);
  const pickFind = useCallback(
    (h: FindHit) => {
      setFind(null);
      if (h.kind === 'device') focusDevice(h.id);
      else selectWire(h.id);
    },
    [focusDevice, selectWire],
  );

  // --- 電線を引いた先に機器を置いてつなぐ ---
  /** クイック追加で置いた機器（id）と、引いてきた端子（from）。機器が図面に入ったらつなぐ */
  const pendingConnect = useRef<{ from: TerminalRef; id: string } | null>(null);
  useEffect(() => {
    const p = pendingConnect.current;
    if (!p || !diagram.devices.some((x) => x.id === p.id)) return;
    pendingConnect.current = null;
    // まとめてつなぐの提案に、引いてきた端子を含む組があればその 1 本を引く。なければ 2 台でまとめてつなぐのダイアログを開く
    const plan = proposeConnections(diagram, p.from.device, p.id, getDeviceDefinition);
    const same = (r: TerminalRef) => r.device === p.from.device && r.terminal === p.from.terminal;
    const hit = plan.proposals.find((q) => same(q.from) || same(q.to));
    if (!hit) {
      notify(`${p.from.device}.${p.from.terminal} につなぐ端子を決められませんでした。つなぐ組を選んでください`);
      setBulk({ a: p.from.device, b: p.id });
      return;
    }
    const other = same(hit.from) ? hit.to : hit.from;
    const label = (r: TerminalRef) => {
      const d = diagram.devices.find((x) => x.id === r.device);
      const t = d ? resolvedOf(d.id, d.type)?.terminal(r.terminal) : undefined;
      return t?.label && t.label !== r.terminal ? `${r.device}.${r.terminal}（${t.label}）` : `${r.device}.${r.terminal}`;
    };
    applyDiagram(applyProposals(diagram, [hit], wireDefaults), `${label(p.from)} を ${label(other)} につなぎました`);
  }, [diagram, applyDiagram, notify, wireDefaults, resolvedOf]);

  // 展開図へ切り替えたら、まとめてつなぐのクリック待ちをやめる
  useEffect(() => {
    if (mode === 'schematic') setBulkFrom(null);
  }, [mode]);

  // まとめてつなぐの相手を待っているときは、Esc でやめる
  useEffect(() => {
    if (bulkFrom === null) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setBulkFrom(null);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [bulkFrom]);

  // --- 右クリックメニュー ---
  const onNodeContextMenu = useCallback(
    (e: React.MouseEvent, node: DeviceFlowNode) => {
      e.preventDefault();
      const def = getDeviceDefinition(node.data.deviceType);
      const others = sheets.filter((s) => s.id !== node.data.sheet);
      const name = def?.netLabel ? String(node.data.params?.[def.netLabel.param] ?? '').trim() : '';
      const peers = (linkPeers.get(linkKey(node.data.deviceType, name)) ?? []).filter((p) => p.id !== node.id);
      // 選択中のリンクを右クリックしたら、選択中のリンクをまとめて切り替える
      const linkIds = def?.netLabel ? (node.selected ? nodes.filter((n) => n.selected).map((n) => n.id) : [node.id]) : [];
      const vertical = linkIds.every((id) => linkShape(nodes.find((n) => n.id === id)?.data.params).vertical);
      const counts = verticalLinkCounts(diagram, node.id, getDeviceDefinition);
      // 2 台を選んでいれば、その 2 台をまとめてつなぐ
      const picked = nodes.filter((n) => n.selected && !getDeviceDefinition(n.data.deviceType)?.netLabel).map((n) => n.id);
      const selectedPair = picked.length === 2 ? picked : undefined;
      // 複製・コピーの対象: 選んでいる機器を右クリックしたら選んでいる機器すべて、ほかはその機器だけ
      const targets = node.selected ? nodes.filter((n) => n.selected && n.data.sheet === node.data.sheet).map((n) => n.id) : [node.id];
      const items: MenuItem[] = [
        ...(plcDevices.has(node.id) ? [{ label: 'PLC エディタ（ユニット構成）…', onClick: () => openPlc(node.id, 'rack') }] : []),
        ...(ioDevices.has(node.id) ? [{ label: 'I/O 割付・接続を編集…', onClick: () => openPlc(node.id, 'io') }] : []),
        ...(valveDevices.has(node.id) ? [{ label: 'バルブエディタ（連の構成・つなぎ先）…', onClick: () => setValveEditor(node.id) }] : []),
        ...(peers.length ? [{ label: '相手のリンクへ移動', children: peers.map((p) => ({ label: `${p.sheetName}（${p.id}）`, onClick: () => focusDevice(p.id) })) }] : []),
        ...(alignableLinkCount(diagram, node.id, getDeviceDefinition)
          ? [
              {
                label: 'リンクを端子の横にそろえる',
                onClick: () => applyDiagram(alignLinks(diagram, node.id, getDeviceDefinition), `${node.id} のリンクを端子の横にそろえました`),
              },
            ]
          : []),
        ...(counts.horizontal
          ? [
              {
                label: '上下の端子のリンクを縦にしてそろえる',
                onClick: () => applyDiagram(alignLinksAs(diagram, node.id, true, getDeviceDefinition), `${node.id} の上下の端子のリンクを縦にして並べました`),
              },
            ]
          : []),
        ...(counts.vertical
          ? [
              {
                label: '上下の端子のリンクを横にしてそろえる',
                onClick: () => applyDiagram(alignLinksAs(diagram, node.id, false, getDeviceDefinition), `${node.id} の上下の端子のリンクを横にして並べました`),
              },
            ]
          : []),
        ...(linkIds.length
          ? [{ label: vertical ? '↔ 横向きにする' : '↕ 縦向きにする', hint: 'V', onClick: () => toggleLinkOrientation(linkIds) }]
          : []),
        ...(def?.netLabel
          ? []
          : selectedPair && selectedPair.includes(node.id)
            ? [{ label: '選んだ 2 台をまとめてつなぐ…', separator: true, onClick: () => setBulk({ a: selectedPair[0], b: selectedPair[1] }) }]
            : [{ label: 'ほかの機器とまとめてつなぐ…', separator: true, hint: '相手をクリック', onClick: () => setBulkFrom(node.id) }]),
        { label: '複製', hint: 'Ctrl+D', separator: true, onClick: () => duplicateDevices(targets) },
        { label: 'コピー', hint: 'Ctrl+C', onClick: () => copyFromMenu(targets) },
        {
          label: node.data.mount ? '別のシートへ移動（親と一緒に）' : '別のシートへ移動',
          children: [
            ...others.map((s) => ({ label: s.name, onClick: () => moveDevicesToSheet([node.id], s.id) })),
            { label: '新しいシート', onClick: () => moveToNewSheet([node.id]) },
          ],
        },
        { label: '削除', danger: true, separator: true, hint: 'Delete', onClick: () => deleteElements({ nodes: [{ id: node.id }] }) },
      ];
      setMenu({ x: e.clientX, y: e.clientY, items });
    },
    [sheets, linkPeers, ioDevices, plcDevices, valveDevices, openPlc, focusDevice, moveDevicesToSheet, moveToNewSheet, deleteElements, diagram, applyDiagram, nodes, toggleLinkOrientation, duplicateDevices, copyFromMenu],
  );

  const onEdgeContextMenu = useCallback(
    (e: React.MouseEvent, edge: WireFlowEdge) => {
      e.preventDefault();
      const isCable = edge.data?.wireType === CABLE_WIRE_TYPE;
      setMenu({
        x: e.clientX,
        y: e.clientY,
        items: [
          {
            label: '曲がりを自動に戻す',
            disabled: !edge.data?.bend && !edge.data?.route,
            onClick: () => changeWire(edge.id, { bend: undefined, route: undefined }),
          },
          {
            label: isCable ? 'ネットワークリンクで分ける（LAN ケーブルを図から消す）' : 'リンクで分ける（電線を図から消す）',
            disabled: isCable && !isLanCable(diagram, flowToDiagram([], [edge]).wires[0], getDeviceDefinition),
            onClick: () => applyDiagram(splitWireWithLinks(diagram, edge.id, getDeviceDefinition), '電線を両端のリンクに置き換えました'),
          },
          { label: '削除', danger: true, separator: true, hint: 'Delete', onClick: () => deleteElements({ edges: [{ id: edge.id }] }) },
        ],
      });
    },
    [diagram, applyDiagram, deleteElements, changeWire],
  );

  const onPaneContextMenu = useCallback(
    (e: React.MouseEvent | MouseEvent) => {
      e.preventDefault();
      const at = screenToFlowPosition({ x: e.clientX, y: e.clientY });
      setMenu({
        x: e.clientX,
        y: e.clientY,
        items: [
          { label: 'ここに機器を置く…', hint: '/', onClick: () => openQuickAdd(e.clientX, e.clientY) },
          { label: '貼り付け', hint: 'Ctrl+V', onClick: () => pasteFromMenu({ x: e.clientX, y: e.clientY }) },
          { label: 'ここにリンクを置く', separator: true, onClick: () => addDevice(LINK_TYPE, at) },
          { label: 'ここにネットワークリンク（LAN）を置く', onClick: () => addDevice(NET_LINK_TYPE, at) },
          { label: 'シートを追加', separator: true, onClick: addSheet },
        ],
      });
    },
    [screenToFlowPosition, addDevice, addSheet, openQuickAdd, pasteFromMenu],
  );

  // --- ファイル入出力 ---
  const loadDiagram = useCallback(
    (raw: Diagram) => {
      // コマンド（npm run cnk -- check）・読み込みの窓と同じ正規化（電線の種類を端子から決め、シートをまたぐ電線をリンクに置き換える）。
      // readSource で読んだ図面はもう正規化してあるが、二重に掛けても変わらない
      const d = normalizeDiagram(raw, getDeviceDefinition);
      // サンプルを開いている間は、そのことを画面に出す（気づかずにサンプルの上に描き足さないように）
      setSampleNote(raw === sampleDiagram);
      // 直前の操作とくっつかず、1 回の「元に戻す」で読み込む前に戻せるようにする
      checkpoint();
      skipPromote.current = true;
      const flow = diagramToFlow(d);
      setNodes(flow.nodes);
      setEdges(flow.edges);
      setSettings(d.settings ?? {});
      setSheets(sheetsOf(d));
      setSchematic(d.schematic);
      setSchematicSheet(d.schematic?.sheets[0]?.id ?? '');
      setPlcEditor(null);
      setValveEditor(null);
      setMode('diagram');
      showSheet(sheetsOf(d)[0].id);
    },
    [setNodes, setEdges, showSheet, checkpoint],
  );

  const newDiagram = () => {
    if (nodes.length && dirty && !window.confirm('保存していない変更があります。現在の図面を破棄して新規作成しますか？（Ctrl+Z で元に戻せます）')) return;
    loadDiagram({ devices: [], wires: [] });
    markLoaded();
  };

  const openSample = () => {
    loadDiagram(sampleDiagram);
    markLoaded();
  };

  /** 「開く」: ファイルを選ぶ画面を出す（選んだら openFile） */
  const chooseFile = () => fileInput.current?.click();

  const saveFile = () => {
    setSavedSnapshot(snapshot);
    const json = JSON.stringify(toDiagramFile(diagram), null, 2);
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    const a = document.createElement('a');
    const now = new Date();
    const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
    a.href = url;
    a.download = `conneko-${stamp}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    // すぐに無効にするとファイル名が付かないことがあるため、少し待ってから無効にする
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    // 保存先はブラウザが決めるので、ファイル名と、どこに入るかを知らせる
    notify(`図面を保存しました（${a.download}。ブラウザのダウンロード先に入ります）`);
  };

  /** 配線言語で保存（.cnk）: 機器と電線だけ（配置は含まない） */
  const saveCnk = () => {
    const name = download(printDiagram(diagram, { lookup: getDeviceDefinition }), '', 'cnk', 'text/plain');
    notify(`配線言語で保存しました（${name}。配置は含みません。ブラウザのダウンロード先に入ります）`);
  };

  /**
   * 「開く」（ファイル選択・ドラッグ＆ドロップ）: 図面 JSON・配線言語を読む。
   * ファイルは別の図面なので、いま開いている図面の配置は引き継がない（引き継ぐのは、貼り付けと「配線言語」の窓）。
   * 読めたファイルはそのまま読み込む（配線チェックの指摘は、読み込んだあと「配線チェック」に出るので、件数だけ知らせる）。
   * 構文・名前の誤りや、読み飛ばした所があるときだけ、読み込みの窓で見せる
   */
  const openFile = async (file: File) => {
    let text: string;
    try {
      text = await file.text();
    } catch (e) {
      notify(`${file.name} を読めませんでした（${(e as Error).message}）`);
      return;
    }
    let r: SourceResult | null = null;
    try {
      // ファイルは別の図面として開く（いま開いている図面から配置を引き継がない。配線言語のファイルの機器は並べて置く）
      r = readSource(text, { lookup: getDeviceDefinition, defs: deviceDefinitions });
    } catch {
      r = null;
    }
    if (r?.ok && r.diagram.devices.length > 0 && !r.diagnostics.some((d) => d.phase === 'compile' && d.severity !== 'info')) {
      replaceWith(r, 'file', file.name);
      return;
    }
    setImportDialog({ text, origin: 'file', fileName: file.name });
  };

  /** 読み込みの窓などで読んだ結果で、図面を置き換える */
  const replaceWith = (r: SourceResult, origin: ImportOrigin, fileName?: string) => {
    loadDiagram(r.diagram);
    // 図面 JSON のファイルは保存済みとみなす（配線言語は配置を含まないので、保存していない変更として扱う）
    if (origin === 'file' && r.format === 'json') markLoaded();
    // 配線言語のファイルは配置を含まないので、機器を並べて置いたことを知らせる
    const what = r.format === 'cnk' ? (origin === 'file' ? '配線言語。機器は並べて置きました' : '配線言語') : '図面 JSON';
    // 配線チェックの指摘（エラー・警告）は、下の「配線チェック」に出る。ファイルを開いたときは件数だけ添える
    const found = r.issues.filter((i) => i.severity !== 'info').length;
    const note = found ? `。配線チェックの指摘 ${found} 件` : '';
    notify(fileName ? `${fileName} を読み込みました（${what}${note}）` : `${what}を読み込みました（Ctrl+Z で元に戻せます）`);
  };

  /** 読み込みの窓の「いまの図面に追加する」: 断片として空いている場所に入れる。読めなければ窓に出す文を返す */
  const appendText = (text: string): string | null => {
    const r = textToFragment(text, getDeviceDefinition, deviceDefinitions);
    if (!r.ok) return r.message;
    if (mode !== 'diagram') setMode('diagram');
    const done = insertFragmentAt(r.fragment, pasteTopLeft(r.fragment), '追加しました', { avoid: true });
    if (done) revealDevices(done.added);
    setImportDialog(null);
    return null;
  };

  // ファイルをウィンドウへドラッグ＆ドロップしても開く
  const openFileRef = useRef(openFile);
  openFileRef.current = openFile;
  useEffect(() => {
    const hasFiles = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
    const over = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      const f = e.dataTransfer?.files[0];
      if (f) void openFileRef.current(f);
    };
    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('drop', drop);
    };
  }, []);

  /** ファイルとしてダウンロードさせる（名前は「conneko-種類-日付.拡張子」、種類が空なら「conneko-日付.拡張子」。日本語の名前は付かないブラウザがあるため英数字だけ） */
  const download = (text: string, kind: string, ext: string, type: string) => {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const a = document.createElement('a');
    const now = new Date();
    const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
    a.href = url;
    a.download = `conneko-${kind ? `${kind}-` : ''}${stamp}.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    // すぐに無効にするとファイル名が付かないことがあるため、少し待ってから無効にする
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    return a.download;
  };

  // --- 上のバーのドロップダウン ---
  /** 最後に閉じたドロップダウン（開いているときにボタンを押したら、閉じるだけにする） */
  const lastMenuClose = useRef<{ anchor?: string; t: number }>({ t: 0 });
  const closeMenu = useCallback(() => {
    setMenu((m) => {
      if (m) lastMenuClose.current = { anchor: m.anchor, t: Date.now() };
      return null;
    });
  }, []);
  /** ボタンの下にドロップダウンを開く */
  const openMenu = (anchor: string, e: React.MouseEvent, items: MenuItem[]) => {
    if (lastMenuClose.current.anchor === anchor && Date.now() - lastMenuClose.current.t < 300) return;
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setMenu({ x: r.left, y: r.bottom + 4, items, anchor });
  };
  const menuButton = (anchor: string) => (menu?.anchor === anchor ? ' is-open' : '');

  const fileMenuItems = (): MenuItem[] => [
    { label: '新規', onClick: newDiagram },
    { label: '開く…', hint: 'Ctrl+O', onClick: chooseFile },
    { label: dirty ? '保存（変更あり）' : '保存', hint: 'Ctrl+S・配置も含む', onClick: saveFile },
    { label: '配線言語で保存（.cnk）', hint: '配置は含みません', onClick: saveCnk },
    { label: 'サンプルを開く', separator: true, onClick: openSample },
  ];

  const toolMenuItems = (): MenuItem[] => [
    { label: '図面の中を探す…', hint: 'Ctrl+F', disabled: mode !== 'diagram', onClick: openFind },
    { label: '回路テンプレートを入れる…', hint: '受電・始動・PLC など', disabled: mode !== 'diagram', onClick: () => setTemplateDialog(true) },
    { label: '線番を自動で付ける', hint: '同じ線に同じ線番', onClick: autoNumber },
    { label: '電流の余裕…', hint: '遮断器ごとの電流', separator: true, onClick: () => setCurrentDialog(true) },
    {
      label: '要求 PL（安全機能）',
      hint: settings.requiredPL ? `PL ${settings.requiredPL}` : '指定なし',
      children: [
        { label: '指定なし', checked: !settings.requiredPL, onClick: () => setSettings((s) => ({ ...s, requiredPL: undefined })) },
        ...(['a', 'b', 'c', 'd', 'e'] as const).map((pl) => ({
          label: `PL ${pl}`,
          checked: settings.requiredPL === pl,
          onClick: () => setSettings((s) => ({ ...s, requiredPL: pl })),
        })),
      ],
    },
    { label: 'キー操作の一覧', hint: '?', separator: true, onClick: () => setKeyHelp(true) },
    { label: 'Conneko について', onClick: () => setAbout(true) },
  ];

  const viewMenuItems = (): MenuItem[] => [
    {
      label: '線番表示',
      hint: '端子の近くのマークチューブ',
      checked: showMarkers,
      onClick: () => {
        setShowMarkers(!showMarkers);
        saveToggle('conneko.markers', !showMarkers);
      },
    },
    {
      label: 'コメント表示',
      hint: '機器の下のコメント',
      checked: showNotes,
      onClick: () => {
        setShowNotes(!showNotes);
        saveToggle('conneko.notes', !showNotes);
      },
    },
  ];

  const exportMenuItems = (): MenuItem[] => {
    const sheetName = sheets.find((s) => s.id === sheet)?.name ?? '';
    return [
        { label: '印刷・PDF…', onClick: () => setPrintDialog(true) },
        { label: '部品表（CSV）', separator: true, onClick: () => download(bomCsv(diagram, getDeviceDefinition), 'bom', 'csv', 'text/csv') },
        { label: '線番表（CSV）', onClick: () => download(wireCsv(diagram, getDeviceDefinition), 'wires', 'csv', 'text/csv') },
        { label: 'I/O 表（CSV）', onClick: () => download(ioCsv(diagram, getDeviceDefinition), 'io', 'csv', 'text/csv') },
        {
          label: `表示中のシートの画像（SVG）`,
          hint: sheetName,
          separator: true,
          onClick: () => download(renderSheetSvg(diagram, sheet, getDeviceDefinition, { markers: showMarkers, notes: showNotes }).svg, `sheet${sheets.findIndex((s) => s.id === sheet) + 1}`, 'svg', 'image/svg+xml'),
        },
        {
          label: '展開図の表示中のシートの画像（SVG）',
          hint: schematic?.sheets.length ? (schematic.sheets.find((x) => x.id === schematicSheet) ?? schematic.sheets[0]).name : '展開図なし',
          separator: true,
          disabled: !schematic?.sheets.length,
          onClick: exportSchematicSvg,
        },
        {
          label: '展開図 JSON（DXF 用）',
          hint: schematic?.sheets.length ? `${schematic.sheets.length} 枚` : '展開図なし',
          disabled: !schematic?.sheets.length,
          onClick: exportSchematic,
        },
    ];
  };

  // --- AI とのやりとり（上のバーの「AI ▾」） ---
  /** AI 用にすぐコピー: 配線言語・既定の依頼で、図面と指示文をクリップボードへ（できなければ文章を出す） */
  const copyAiPrompt = async () => {
    const text = buildAiPromptCnk(diagram, issues);
    try {
      await navigator.clipboard.writeText(text);
      notify('AI 用の文をコピーしました。ChatGPT や Claude に貼り付け、返答は「AI の返答を貼り付け…」で読み込みます');
    } catch {
      setPromptFallback(text);
    }
  };

  /** AI の返答を貼り付け…: 読み込みの窓を空で開く */
  const openPasteDialog = () => {
    setAiDialog(false);
    setImportDialog({ text: '', origin: 'ai' });
  };

  const aiMenuItems = (): MenuItem[] => [
    { label: 'AI に頼む…', hint: '① 頼むことを選んでコピー', onClick: () => setAiDialog(true) },
    { label: 'AI 用にすぐコピー', hint: '選ばずに「未配線を配線」でコピー', onClick: () => void copyAiPrompt() },
    { label: 'AI の返答を貼り付け…', hint: '② AI の答えを読み込む', separator: true, onClick: openPasteDialog },
  ];

  // --- キー操作（入力欄・配線言語のエディタで文字を打っている間は効かせない） ---
  const duplicateSelected = () => duplicateDevices(copyTargets());
  const keyActions = useRef({ undo, redo, saveFile, chooseFile, openQuickAddHere, setKeyHelp, mode, quickOpen: !!quickAdd || !!find, duplicateSelected, openFind });
  keyActions.current = { undo, redo, saveFile, chooseFile, openQuickAddHere, setKeyHelp, mode, quickOpen: !!quickAdd || !!find, duplicateSelected, openFind };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.closest('input, textarea, select') || t.isContentEditable)) return;
      const a = keyActions.current;
      // ダイアログ（モーダル）を開いている間は、ダイアログの操作を優先する
      const modalOpen = !!document.querySelector('.modal-backdrop');
      if (e.ctrlKey || e.metaKey) {
        const k = e.key.toLowerCase();
        if (k === 'z' && !e.shiftKey) {
          e.preventDefault();
          a.undo();
        } else if ((k === 'z' && e.shiftKey) || k === 'y') {
          e.preventDefault();
          a.redo();
        } else if (k === 's' && !e.shiftKey && !e.altKey) {
          // ブラウザの「ページを保存」を止めて、図面を保存する
          e.preventDefault();
          if (!modalOpen) a.saveFile();
        } else if (k === 'o' && !e.shiftKey && !e.altKey) {
          e.preventDefault();
          if (!modalOpen) a.chooseFile();
        } else if (k === 'd' && !e.shiftKey && !e.altKey && a.mode === 'diagram' && !modalOpen) {
          // ブラウザのブックマークを止めて、選んだ機器を複製する
          e.preventDefault();
          a.duplicateSelected();
        } else if (k === 'f' && !e.shiftKey && !e.altKey && a.mode === 'diagram' && !modalOpen) {
          // ブラウザのページ内検索の代わりに、図面の中を探す
          e.preventDefault();
          a.openFind();
        }
        return;
      }
      if (e.altKey || modalOpen || a.quickOpen) return;
      if (e.key === '/' && a.mode === 'diagram') {
        e.preventDefault();
        a.openQuickAddHere();
      } else if (e.key === '?') {
        e.preventDefault();
        a.setKeyHelp(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  /** 表示中のシートに機器がないとき、最初の一歩の案内を出す */
  const sheetEmpty = !nodes.some((n) => n.data.sheet === sheet);

  return (
    <EditorContext.Provider value={context}>
      <div className="app">
        <header className="toolbar">
          <div className="brand">
            <img src={iconUrl} alt="" />
            <span>Conneko</span>
            <button type="button" className="brand__version" onClick={() => setAbout(true)} title="バージョン・ライセンス">
              v{__APP_VERSION__}
            </button>
          </div>
          <div className="mode-switch" role="tablist" aria-label="表示">
            <button type="button" role="tab" aria-selected={mode === 'diagram'} className={mode === 'diagram' ? 'is-active' : ''} onClick={() => setMode('diagram')}>
              概念図
            </button>
            <button type="button" role="tab" aria-selected={mode === 'schematic'} className={mode === 'schematic' ? 'is-active' : ''} onClick={openSchematic} title="接続から展開接続図を起こし、記号を並べて DXF 用に書き出します">
              展開図
            </button>
          </div>
          <div className="toolbar__group is-tight">
            <button type="button" className="icon-button" onClick={undo} disabled={!history.canUndo} title="元に戻す（Ctrl+Z）" aria-label="元に戻す">
              ↶
            </button>
            <button type="button" className="icon-button" onClick={redo} disabled={!history.canRedo} title="やり直す（Ctrl+Shift+Z / Ctrl+Y）" aria-label="やり直す">
              ↷
            </button>
          </div>
          <div className="toolbar__group">
            <button
              type="button"
              className={`toolbar__menu${menuButton('file')}`}
              onClick={(e) => openMenu('file', e, fileMenuItems())}
              title={dirty ? '新規・開く・保存・サンプル（保存していない変更があります。Ctrl+S で保存）' : '新規・開く・保存・サンプル'}
              aria-haspopup="menu"
            >
              ファイル
              {dirty && <span className="dirty-mark" aria-label="保存していない変更があります" />}
              <span className="toolbar__caret">▾</span>
            </button>
            <button
              type="button"
              className={`toolbar__menu${menuButton('export')}`}
              onClick={(e) => openMenu('export', e, exportMenuItems())}
              title="印刷・PDF、部品表・線番表・I/O 表（CSV）、シートの画像"
              aria-haspopup="menu"
            >
              出力<span className="toolbar__caret">▾</span>
            </button>
          </div>
          <div className="toolbar__group">
            {mode === 'schematic' ? (
              <button type="button" onClick={() => setBulkAdd(true)} title="母線につながる、まだ置いていない段（主回路のシートは系統）の一覧から選んで、まとめて展開図に置きます">
                まとめて追加
              </button>
            ) : (
              <>
              <button
                type="button"
                className="toolbar__add"
                onClick={openQuickAddHere}
                title="機器・回路テンプレートを、名前や型式の一部を打って置きます（/ キー、または図面の空いたところをダブルクリックでも開きます）"
              >
                ＋ 置く
              </button>
              <button
                type="button"
                className={bulkFrom !== null ? 'is-active' : ''}
                onClick={() => {
                  // 2 台を選んでいればすぐに接続案を出し、1 台なら相手のクリックを、なければ 1 台目のクリックを待つ
                  const picked = nodes.filter((n) => n.selected && !getDeviceDefinition(n.data.deviceType)?.netLabel).map((n) => n.id);
                  if (picked.length === 2) setBulk({ a: picked[0], b: picked[1] });
                  else setBulkFrom(picked.length === 1 ? picked[0] : '');
                }}
                title="2 台の機器をクリックすると、相・極・電圧を合わせた接続案を出し、確かめてからまとめて電線を引きます"
              >
                まとめてつなぐ
              </button>
              </>
            )}
            <button type="button" onClick={() => setLangDialog(true)} title="図面を、機器と電線を文字で書いた「配線言語」で見る・書き換える（コンパイルして誤りを行番号つきで示します）">
              配線言語
            </button>
            <button
              type="button"
              className={`toolbar__menu${menuButton('ai')}`}
              onClick={(e) => openMenu('ai', e, aiMenuItems())}
              title="図面を AI（ChatGPT・Claude など）に渡す・AI の返答を読み込む"
              aria-haspopup="menu"
            >
              AI<span className="toolbar__caret">▾</span>
            </button>
          </div>
          <div className="toolbar__group">
            <button
              type="button"
              className={`toolbar__menu${menuButton('tools')}`}
              onClick={(e) => openMenu('tools', e, toolMenuItems())}
              title="電流の余裕・要求 PL（安全）・キー操作など"
              aria-haspopup="menu"
            >
              ツール<span className="toolbar__caret">▾</span>
            </button>
            <button
              type="button"
              className={`toolbar__menu${menuButton('view')}`}
              onClick={(e) => openMenu('view', e, viewMenuItems())}
              title="線番・コメントの表示の切り替え"
              aria-haspopup="menu"
            >
              表示<span className="toolbar__caret">▾</span>
            </button>
          </div>
          <div className="toolbar__end">
            {settings.requiredPL && (
              <button type="button" className="toolbar__badge" onClick={(e) => openMenu('tools', e, toolMenuItems())} title="安全機能に要求するパフォーマンスレベル（ISO 13849-1）。ツールの「要求 PL」で変えられます">
                要求 PL {settings.requiredPL}
              </button>
            )}
            <button type="button" className="icon-button" onClick={() => setKeyHelp(true)} title="キー操作の一覧（?）" aria-label="キー操作の一覧">
              ?
            </button>
          </div>
          <input
            ref={fileInput}
            type="file"
            accept=".json,.cnk,.txt,application/json,text/plain"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void openFile(f);
              e.target.value = '';
            }}
          />
        </header>
        {mode === 'schematic' && schematic && schematicBuild ? (
          <SchematicEditor
            build={schematicBuild}
            schematic={schematic}
            onChange={(update) => setSchematic((s) => (s ? update(s) : s))}
            sheet={schematicSheet}
            onSheet={setSchematicSheet}
            onShowDevice={(id) => {
              setMode('diagram');
              focusDevice(id);
            }}
            onExport={exportSchematic}
            settings={settings}
            onSettings={(patch) => setSettings((x) => ({ ...x, ...patch }))}
          />
        ) : (
        <>
        <Palette
          memory={placeMemory.mem}
          hint={placeHint}
          onMemory={placeMemory.update}
          onAdd={(type, params) => placeType(type, undefined, { params })}
          onDragType={placeMemory.remember}
          onPick={(familyId, initial, onChosen) => setDevicePicker({ mode: 'add', familyId, initial, onChosen })}
        />
        <main className={`canvas${connecting ? ' is-connecting' : ''}`} onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
          <SheetTabs
            sheets={sheets}
            current={sheet}
            counts={sheetCounts}
            severity={sheetSeverity}
            onSelect={switchSheet}
            onAdd={addSheet}
            onRename={(id, name) => setSheets((ss) => ss.map((s) => (s.id === id ? { ...s, name } : s)))}
            onDelete={deleteSheet}
            onMove={moveSheetTab}
          />
          <div
            className="canvas__flow"
            ref={canvasRef}
            onMouseMove={(e) => {
              pointerOnCanvas.current = { x: e.clientX, y: e.clientY };
              // 電線のつながった端子・電線が上を通る端子からも、電線を引き出せるようにする
              if (e.buttons === 0) updateHandlePriority(e.currentTarget, e.clientX, e.clientY);
            }}
            onMouseLeave={(e) => {
              pointerOnCanvas.current = null;
              e.currentTarget.classList.remove('handles-first');
            }}
            onDoubleClick={(e) => {
              // 何もないところのダブルクリックでクイック追加（機器・電線・電線のつまみ・画面の部品の上は除く）
              const t = e.target as Element;
              if (!t.closest('.react-flow__pane')) return;
              if (t.closest('.react-flow__node, .react-flow__edge, .react-flow__edgelabel-renderer, .react-flow__nodesselection, .react-flow__panel, .empty-guide__card')) return;
              openQuickAdd(e.clientX, e.clientY);
            }}
          >
          <ReactFlow
            nodes={shownNodes}
            edges={shownEdges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            onConnectStart={() => setConnecting(true)}
            onConnectEnd={onConnectEnd}
            isValidConnection={isValidConnection}
            onNodeContextMenu={onNodeContextMenu}
            onNodeClick={(ev, node) => {
              // まとめて選んだ中の 1 台を（Ctrl・Shift なしで）クリックしたら、その 1 台だけを選ぶ。
              // テンプレートを入れた直後は入れた機器がまとめて選ばれているので、クリックした機器を右のパネルに出すため
              if (bulkFrom === null && node.selected && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey && nodes.filter((n) => n.selected).length > 1) {
                setNodes((ns) => ns.map((n) => (n.selected !== (n.id === node.id) ? { ...n, selected: n.id === node.id } : n)));
                setEdges((es) => es.map((e) => (e.selected ? { ...e, selected: false } : e)));
                return;
              }
              if (bulkFrom === null || node.id === bulkFrom) return;
              if (bulkFrom === '') {
                setBulkFrom(node.id);
                return;
              }
              setBulk({ a: bulkFrom, b: node.id });
              setBulkFrom(null);
            }}
            onEdgeContextMenu={onEdgeContextMenu}
            onPaneContextMenu={onPaneContextMenu}
            connectionMode={ConnectionMode.Loose}
            // 小さな端子を狙いやすいよう、端子の近くで離せばつながる範囲を広めにする（既定は 20）
            connectionRadius={30}
            defaultEdgeOptions={{ zIndex: 1001 }}
            // 装着したユニットをベースユニットの上に描くため、選択しても重なり順を変えない
            elevateNodesOnSelect={false}
            connectionLineStyle={{ stroke: '#2563eb', strokeWidth: 2, strokeDasharray: '6 4' }}
            deleteKeyCode={['Delete', 'Backspace']}
            // Ctrl（Mac は ⌘）か Shift を押しながらクリックで、機器・電線を足して選ぶ（Shift+ドラッグは範囲選択）
            multiSelectionKeyCode={['Meta', 'Control', 'Shift']}
            snapToGrid
            snapGrid={[10, 10]}
            minZoom={0.2}
            maxZoom={3}
            fitView
            fitViewOptions={{ padding: 0.15, maxZoom: 1 }}
            // ダブルクリックはクイック追加に使う（拡大はホイール・左下のボタン）
            zoomOnDoubleClick={false}
            proOptions={{ hideAttribution: true }}
          >
            <Background variant={BackgroundVariant.Dots} gap={20} size={1.2} color="#c5ccd6" />
            <Controls showInteractive={false} />
            <MiniMap pannable zoomable style={{ width: 150, height: 100 }} nodeColor={(n) => (context.deviceSeverity.get(n.id) === 'error' ? '#ef4444' : '#94a3b8')} />
          </ReactFlow>
          {sheetEmpty && !quickAdd && (
            <div className="empty-guide">
              <div className="empty-guide__card">
                <h2>{nodes.length ? 'このシートには機器がありません' : '機器を置いて始めましょう'}</h2>
                <ul>
                  <li>
                    キャンバスを<b>ダブルクリック</b>するか <kbd>/</kbd> キー: 名前・略号・型式（例: MC、漏電、NV32）で探して、その場所に置く
                  </li>
                  <li>
                    左の一覧から<b>ドラッグ</b>（クリックで中央に置く）
                  </li>
                  <li>
                    <kbd>Ctrl+V</kbd>: コピーした機器や、配線言語・図面 JSON の文字を貼り付ける（ファイルはドラッグで開ける）
                  </li>
                </ul>
                <div className="empty-guide__actions">
                  <button type="button" className="primary" onClick={openQuickAddHere}>
                    機器を検索して置く
                  </button>
                  <button type="button" onClick={() => setTemplateDialog(true)} title="受電・DC24V 電源・モーターの始動・PLC など、よく使う回路をまとめて入れます">
                    回路テンプレートから始める
                  </button>
                  {!nodes.length && (
                    <>
                      <button type="button" onClick={openSample}>
                        サンプルを開く
                      </button>
                      <button type="button" onClick={chooseFile}>
                        ファイルを開く…
                      </button>
                    </>
                  )}
                </div>
              </div>
            </div>
          )}
          {toast && <div className="toast">{toast}</div>}
          {sampleNote && nodes.length > 0 && (
            <div className="sample-note" role="status">
              <span title="見本の図面です。そのまま描き足すこともできます">サンプルの図面を開いています</span>
              <button type="button" onClick={newDiagram} title="サンプルを閉じて、何もない図面から始めます（Ctrl+Z で戻せます）">
                空の図面から始める
              </button>
              <button type="button" className="sample-note__close" onClick={() => setSampleNote(false)} aria-label="この案内を閉じる">
                ✕
              </button>
            </div>
          )}
          {numberConflicts && (
            <div className="number-conflicts" role="region" aria-label="同じ線に違う線番">
              <div className="number-conflicts__head">
                <strong>同じ線に違う線番 {numberConflicts.length} 組</strong>
                <button type="button" className="io-dialog__close" onClick={() => setNumberConflicts(null)} aria-label="閉じる">
                  ✕
                </button>
              </div>
              <p className="muted small">線番を 1 つにそろえてから、もう一度「線番を自動で付ける」を使うと残りの電線にも写します。</p>
              <ul>
                {numberConflicts.map((c, i) => (
                  <li key={i}>
                    <button type="button" className="number-conflicts__row" onClick={() => selectWire(c.wires[0])} title="この線の電線を選んで見せる">
                      同じ線に違う線番:{' '}
                      {c.numbers.map((no, j) => (
                        <span key={no}>
                          {j > 0 && '・'}
                          <span
                            className="number-conflicts__no"
                            onClick={(e) => {
                              e.stopPropagation();
                              const w = c.wires.find((id) => edges.find((x) => x.id === id)?.data?.wireNo?.trim() === no);
                              if (w) selectWire(w);
                            }}
                            title={`線番 ${no} の電線を選ぶ`}
                          >
                            {no}
                          </span>
                        </span>
                      ))}
                      （電線 {c.wires.length} 本）
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {bulkFrom !== null && (
            <div className="toast is-sticky">
              {bulkFrom ? `${bulkFrom} とまとめてつなぐ相手の機器をクリックしてください` : 'まとめてつなぐ 1 台目の機器をクリックしてください'}
              <button type="button" onClick={() => setBulkFrom(null)}>
                やめる（Esc）
              </button>
            </div>
          )}
          </div>
        </main>
        <Inspector
          node={selectedNode}
          edge={selectedEdge}
          edges={edges}
          nodes={nodes}
          params={params}
          bus={bus}
          issues={issues}
          logic={selectedLogic}
          wireDefaults={wireDefaults}
          onWireDefaultsChange={setWireDefaults}
          wireAuto={wireAuto}
          onWireAutoChange={setWireAuto}
          onRenameDevice={renameDevice}
          onParamChange={changeParam}
          onNoteChange={changeNote}
          sheets={sheets}
          onSheetChange={(id, s) => moveDevicesToSheet([id], s)}
          ioDevices={ioDevices}
          plcDevices={plcDevices}
          onOpenPlc={(id, tab) => (valveDevices.has(id) ? setValveEditor(id) : openPlc(id, tab))}
          valveDevices={valveDevices}
          onPickMate={pickMate}
          onChangeType={(id) => setDevicePicker({ mode: 'replace', deviceId: id })}
          onWireChange={changeWire}
          selectedEdges={multiWire ? selectedEdges : undefined}
          onWiresChange={changeWires}
          onDelete={deleteSelected}
        />
        </>
        )}
        <IssuePanel
          issues={issues}
          diagram={diagram}
          topoKey={simTopo}
          onEnergized={setEnergized}
          onExpect={(next) => {
            checkpoint();
            setSettings((s) => ({ ...s, expect: next }));
          }}
          onSelect={selectIssue}
          onSelectWire={selectWire}
          onJump={focusDevice}
          onFix={(list) => {
            checkpoint();
            const n = applyWireFixes(list);
            if (n) notify(`電線 ${n} 本を直しました（${list.length === 1 ? list[0].fix?.label : '色・太さ'}。Ctrl+Z で元に戻せます）`);
          }}
        />
      </div>
      {about && <AboutDialog onClose={() => setAbout(false)} onKeys={() => (setAbout(false), setKeyHelp(true))} />}
      {devicePicker?.mode === 'add' && deviceFamilies.some((f) => f.id === devicePicker.familyId) && (
        <DevicePicker
          family={deviceFamilies.find((f) => f.id === devicePicker.familyId)!}
          initial={devicePicker.initial}
          mode="add"
          onPick={(type) => {
            setDevicePicker(null);
            devicePicker.onChosen(type);
          }}
          onClose={() => setDevicePicker(null)}
        />
      )}
      {devicePicker?.mode === 'replace' &&
        (() => {
          const dev = diagram.devices.find((x) => x.id === devicePicker.deviceId);
          const family = dev && familyOf(dev.type);
          if (!dev || !family) return null;
          return (
            <DevicePicker
              family={family}
              initial={dev.type}
              mode="replace"
              impact={(type) => {
                const r = replaceDeviceType(diagram, dev.id, type, getDeviceDefinition);
                return { wires: r.droppedWires.length, mounts: r.unmounted.length };
              }}
              onPick={(type) => {
                setDevicePicker(null);
                // 選んだ機種は、次にそのファミリーを置くときの既定にもする
                placeMemory.remember(type);
                const r = replaceDeviceType(diagram, dev.id, type, getDeviceDefinition);
                const def = getDeviceDefinition(type);
                const notes = [
                  r.droppedWires.length ? `同じ端子がない電線 ${r.droppedWires.length} 本を外しました` : '',
                  r.unmounted.length ? `${r.unmounted.join('、')} の装着を外しました` : '',
                ].filter(Boolean);
                applyDiagram(r.diagram, `${dev.id} を ${def ? deviceModel(def, r.diagram.devices.find((x) => x.id === dev.id)?.params) : type} に変えました${notes.length ? `（${notes.join('。')}）` : ''}`);
              }}
              onClose={() => setDevicePicker(null)}
            />
          );
        })()}
      {langDialog && (
        <LangDialog
          diagram={diagram}
          onClose={() => setLangDialog(false)}
          onApply={(d) => {
            setLangDialog(false);
            loadDiagram(d);
            notify('配線言語のソースを図面に反映しました（Ctrl+Z で元に戻せます）');
          }}
        />
      )}
      {printDialog && (
        <PrintDialog
          sheets={sheets}
          schematicSheets={(schematic?.sheets ?? []).map((s) => ({ id: s.id, name: s.name, paper: s.paper ?? schematic?.settings?.paper ?? 'A3' }))}
          last={lastPrint ?? undefined}
          settings={settings}
          onSettings={(patch) => setSettings((s) => ({ ...s, ...patch }))}
          onClose={() => setPrintDialog(false)}
          onPrint={(o) => {
            setPrintDialog(false);
            setLastPrint(o);
            setPrinting(o);
          }}
        />
      )}
      {mode === 'schematic' && toast && <div className="toast is-global">{toast}</div>}
      {bulkAdd && schematic && schematicBuild && (
        <BulkAddDialog
          build={schematicBuild}
          schematic={schematic}
          sheetId={schematic.sheets.some((x) => x.id === schematicSheet) ? schematicSheet! : (schematic.sheets[0]?.id ?? '')}
          onAdd={(next, message) => {
            setSchematic(next);
            notify(message);
            setBulkAdd(false);
          }}
          onClose={() => setBulkAdd(false)}
        />
      )}
      {bulk && (
        <BulkConnectDialog
          diagram={diagram}
          a={bulk.a}
          b={bulk.b}
          wireDefaults={wireDefaults}
          onApply={(next, message) => {
            applyDiagram(next, message);
            setBulk(null);
          }}
          onClose={() => setBulk(null)}
        />
      )}
      {currentDialog && <CurrentDialog diagram={diagram} settings={settings} onSettings={(patch) => setSettings((s) => ({ ...s, ...patch }))} onClose={() => setCurrentDialog(false)} />}
      {printing && <PrintView diagram={diagram} issues={issues} options={printing} onDone={() => setPrinting(null)} />}
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={closeMenu} focus={!!menu.anchor} />}
      {quickAdd && mode === 'diagram' && (
        <QuickAdd
          x={quickAdd.x}
          y={quickAdd.y}
          at={quickAdd.at}
          last={placeMemory.mem.last}
          hint={placeHint}
          recent={placeMemory.mem.recent}
          extras={quickExtras}
          heading={quickAdd.connectFrom ? `${quickAdd.connectFrom.device}.${quickAdd.connectFrom.terminal} につなぐ機器を置く` : undefined}
          onClose={closeQuickAdd}
          onPlace={(type, at, params) => {
            setQuickAdd(null);
            const id = placeType(type, at, { avoid: true, params });
            if (id && quickAdd.connectFrom) pendingConnect.current = { from: quickAdd.connectFrom, id };
            // 親の機器のエディタから足すほうがよい部品（PLC の増設ユニットなど）は、置いたうえで案内する
            const family = familyOf(type);
            const guide = family && hiddenGuide(family);
            if (guide) notify(guide);
          }}
          onPickExtra={(id, at) => {
            setQuickAdd(null);
            pickQuickExtra(id, at);
          }}
        />
      )}
      {keyHelp && <KeyHelp onClose={() => setKeyHelp(false)} />}
      {find && mode === 'diagram' && <FindPopup x={find.x} y={find.y} diagram={diagram} sheet={sheet} onPick={pickFind} onClose={closeFind} />}
      {picker && (
        <ConnectPicker
          x={picker.x}
          y={picker.y}
          from={`${picker.from.device}.${picker.from.terminal}`}
          suggestions={picker.suggestions}
          mates={picker.mates}
          onFindDevice={
            picker.findable
              ? () => {
                  setPicker(null);
                  setQuickAdd({ x: picker.x, y: picker.y, at: picker.at, connectFrom: picker.from });
                }
              : undefined
          }
          onClose={() => setPicker(null)}
          onMate={(c) => {
            setPicker(null);
            const { diagram: next, device } = applyMateCandidate(diagram, picker.from, c, picker.at, getDeviceDefinition);
            const from = `${picker.from.device}.${picker.from.terminal}`;
            const what = c.device ? `${from} を ${device} につなぎました` : `${getDeviceDefinition(c.type)?.model ?? c.type}（${device}）を置いて ${from} につなぎました`;
            applyDiagram(next, `${what}${c.sourceChange ? `（${picker.from.device} の${c.sourceChange.label}）` : ''}`);
            // つないだ相手を選んで、端子の呼び名を出す
            setNodes((ns) => ns.map((x) => (x.selected !== (x.id === device) ? { ...x, selected: x.id === device } : x)));
            setEdges((es) => es.map((e) => (e.selected ? { ...e, selected: false } : e)));
            if (picker.fit) showSheet(sheet, [picker.from.device, device]);
          }}
          onPower={(c) => {
            setPicker(null);
            applyDiagram(applyPowerCandidate(diagram, picker.from, c, picker.at, wireDefaults, getDeviceDefinition), `${picker.from.device}.${picker.from.terminal} を ${c.name} につなぎました${c.attach ? `（${c.attach.device} 側にもリンクを置きました）` : ''}`);
          }}
          onIo={(c) => {
            setPicker(null);
            applyDiagram(applyIoCandidate(diagram, picker.from, c, wireDefaults, getDeviceDefinition), `${picker.from.device}.${picker.from.terminal} を ${c.point.address}（${c.point.device}）につなぎました`);
          }}
          onNetwork={(name) => {
            setPicker(null);
            applyDiagram(applyNetwork(diagram, picker.from, name, picker.at, getDeviceDefinition), `ネットワークリンク「${name}」を置いてつなぎました`);
          }}
          onLink={(name) => {
            setPicker(null);
            applyDiagram(placeLinkAt(diagram, picker.from, name, picker.at, wireDefaults, getDeviceDefinition), `リンク「${name}」を置きました`);
          }}
        />
      )}
      {plcEditor && (
        <PlcEditor
          diagram={diagram}
          deviceId={plcEditor.id}
          tab={plcEditor.tab}
          onTab={(tab) => setPlcEditor({ ...plcEditor, tab })}
          onApply={applyDiagram}
          onJump={(id) => {
            setPlcEditor(null);
            focusDevice(id);
          }}
          onClose={() => setPlcEditor(null)}
        />
      )}
      {valveEditor && (
        <ValveEditor
          diagram={diagram}
          deviceId={valveEditor}
          onApply={applyDiagram}
          onJump={(id) => {
            setValveEditor(null);
            focusDevice(id);
          }}
          onClose={() => setValveEditor(null)}
        />
      )}
      {promptFallback !== null && (
        <div className="modal-backdrop" onClick={() => setPromptFallback(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h2>AI 用の文</h2>
            <p className="muted">クリップボードにコピーできなかったため、下の文章を選択してコピーしてください。</p>
            <textarea readOnly value={promptFallback} onFocus={(e) => e.target.select()} />
            <div className="modal__actions">
              <button type="button" className="primary" onClick={() => setPromptFallback(null)}>
                閉じる
              </button>
            </div>
          </div>
        </div>
      )}
      {aiDialog && <AiDialog diagram={diagram} issues={issues} onPasteReply={openPasteDialog} onClose={() => setAiDialog(false)} />}
      {templateDialog && (
        <TemplateDialog
          onClose={() => setTemplateDialog(false)}
          onPick={(id) => insertTemplateAt(id)}
        />
      )}
      {importDialog && (
        <ImportDialog
          initialText={importDialog.text}
          origin={importDialog.origin}
          fileName={importDialog.fileName}
          diagram={diagram}
          onClose={() => setImportDialog(null)}
          onReplace={(r) => {
            setImportDialog(null);
            replaceWith(r, importDialog.origin, importDialog.fileName);
          }}
          onAppend={appendText}
        />
      )}
    </EditorContext.Provider>
  );
}

export default function App() {
  return (
    <ReactFlowProvider>
      <Editor />
    </ReactFlowProvider>
  );
}
