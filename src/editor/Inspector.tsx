import { useEffect, useState } from 'react';
import { isTubeType, TUBE_COLORS, TUBE_ODS, TUBE_TYPES, tubeModel } from '../data/tubes';
import { WIRE_COLORS, WIRE_TYPES } from '../data/wires';
import { cableSpecsFor } from '../data/cables';
import { TERMINATIONS } from '../data/terminations';
import { getDeviceDefinition } from '../devices/registry';
import { ioName, parseIoName, resolveDevice } from '../devices/resolve';
import { familyOf } from '../devices/families';
import { deviceModel, paramOptions, paramsWithDefaults, type DeviceDefinition, type ParamValues, type SafetyRating, type Termination } from '../devices/types';
import type { CheckIssue } from '../check/checkDiagram';
import type { InputLogic, LoadLogicRow } from '../check/logic';

/** 選んだ機器の動きの読み返し（負荷の条件と、安全機器の入力の条件） */
export interface SelectedLogic {
  loads: LoadLogicRow[];
  inputs: InputLogic[];
}
const NO_LOGIC: SelectedLogic = { loads: [], inputs: [] };
import { busAccepts, plugInPinOf, serialOutputOf, type BusLayout } from '../model/bus';
import { CABLE_WIRE_TYPE, type Sheet } from '../model/diagram';
import { hasEstimates } from '../devices/estimates';
import { terminalFacts } from './terminalInfo';
import { terminalPeers } from './terminalPeers';
import { hasMateCandidates } from '../model/mates';
import { wireWidth } from './WireEdge';
import type { DeviceFlowNode, WireEdgeData, WireFlowEdge } from './flow';

export type WireDefaults = Pick<WireEdgeData, 'color' | 'sizeSq' | 'wireType'>;

interface Props {
  node?: DeviceFlowNode;
  edge?: WireFlowEdge;
  edges: WireFlowEdge[];
  nodes: DeviceFlowNode[];
  /** 機器ID → 装着で決まる値を加えたパラメータ */
  params: Map<string, ParamValues | undefined>;
  bus: BusLayout;
  issues: CheckIssue[];
  /** 選んだ機器の、電圧がかかる条件（動きの読み返し） */
  logic?: SelectedLogic;
  wireDefaults: WireDefaults;
  onWireDefaultsChange: (d: WireDefaults) => void;
  /** 引いた電線の色・太さを、回路に合わせて自動で直すか */
  wireAuto: boolean;
  onWireAutoChange: (on: boolean) => void;
  onRenameDevice: (oldId: string, newId: string) => string | null;
  onParamChange: (id: string, key: string, value: number | string) => void;
  onNoteChange: (id: string, note: string) => void;
  sheets: Sheet[];
  onSheetChange: (id: string, sheet: string) => void;
  /** I/O を持つ PLC（親・ユニット）の機器ID */
  ioDevices: Set<string>;
  /** ユニットを装着できる PLC（親・ユニット）の機器ID */
  plcDevices: Set<string>;
  onOpenPlc: (id: string, tab: 'rack' | 'io') => void;
  /** マニホールド（親・装着した連）の機器ID。onOpenPlc はこれらの機器ではバルブエディタを開く */
  valveDevices?: Set<string>;
  /** コネクタにつなげる機器の候補を出す（anchor はボタンの位置） */
  onPickMate: (device: string, terminal: string, anchor: DOMRect) => void;
  /** 機種を変える（「機種を選ぶ」ダイアログを開く） */
  onChangeType: (id: string) => void;
  onWireChange: (id: string, patch: Partial<WireEdgeData>) => void;
  /** 選んでいる電線（2 本以上ならまとめて編集する） */
  selectedEdges?: WireFlowEdge[];
  /** 電線をまとめて変える（1 回の操作。種類を変えて太さが合わない電線は呼び出し側で直す） */
  onWiresChange?: (ids: string[], patch: Partial<WireEdgeData>) => void;
  onDelete: () => void;
}

const MIXED = '（混在）';

/** 全部が同じ値ならその値、違えば undefined と mixed */
function common<T>(values: T[]): { value: T | undefined; mixed: boolean } {
  const first = values[0];
  const mixed = values.some((v) => v !== first);
  return { value: mixed ? undefined : first, mixed };
}

/** 電線をまとめて編集する（色・太さ・種類・端末処理。線番は電線ごとに違うので変えない） */
function MultiWirePanel({ edges, props }: { edges: WireFlowEdge[]; props: Props }) {
  const wires = edges.filter((e) => e.data && e.data.wireType !== CABLE_WIRE_TYPE && !isTubeType(e.data.wireType));
  const others = edges.length - wires.length;
  const ids = wires.map((e) => e.id);
  const data = wires.map((e) => e.data!);
  const color = common(data.map((d) => d.color));
  const type = common(data.map((d) => d.wireType));
  const size = common(data.map((d) => d.sizeSq));
  const term = common(data.flatMap((d) => [d.fromTermination ?? '', d.toTermination ?? '']));
  const typeDef = WIRE_TYPES.find((t) => t.id === type.value);
  const sizes = typeDef?.sizes ?? [...new Set(WIRE_TYPES.flatMap((t) => t.sizes))].sort((a, b) => a - b);
  const change = (patch: Partial<WireEdgeData>) => props.onWiresChange?.(ids, patch);
  const issues = props.issues.filter((i) => i.wires.some((w) => ids.includes(w)));
  const nodeCount = props.nodes.filter((n) => n.selected).length;
  return (
    <aside className="inspector">
      <div className="panel-title">電線 {edges.length} 本</div>
      <p className="muted small">
        選んだ電線の色・種類・太さ・端末処理をまとめて変えます。線番は 1 本ずつ（またはツールの「線番を自動で付ける」で）付けます。
        {others > 0 && ` ケーブル・チューブ ${others} 本は対象外です。`}
        {nodeCount > 0 && ` 機器 ${nodeCount} 台も選んでいます。`}
      </p>
      {wires.length > 0 && (
        <>
          <label className="field">
            <span>色{color.mixed && <span className="muted">{MIXED}</span>}</span>
            <div className="swatches">
              {WIRE_COLORS.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  className={`swatch${c.id === color.value ? ' is-active' : ''}`}
                  style={{ background: c.stripeHex ? `repeating-linear-gradient(45deg, ${c.hex} 0 5px, ${c.stripeHex} 5px 10px)` : c.hex }}
                  title={c.name}
                  onClick={() => change({ color: c.id })}
                />
              ))}
            </div>
          </label>
          <label className="field">
            <span>種類</span>
            <select value={type.value ?? ''} onChange={(e) => e.target.value && change({ wireType: e.target.value })}>
              {type.mixed && <option value="">{MIXED}</option>}
              {WIRE_TYPES.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}（{t.description}）
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>太さ</span>
            <select value={size.value === undefined ? '' : String(size.value)} onChange={(e) => e.target.value && change({ sizeSq: Number(e.target.value) })}>
              {size.mixed && <option value="">{MIXED}</option>}
              {sizes.map((s) => (
                <option key={s} value={String(s)}>
                  {s} sq
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>端末処理（両端）</span>
            <select
              value={term.mixed ? '\u0000' : (term.value ?? '')}
              onChange={(e) => {
                if (e.target.value === '\u0000') return;
                const t = (e.target.value || undefined) as Termination | undefined;
                change({ fromTermination: t, toTermination: t });
              }}
            >
              {term.mixed && <option value={'\u0000'}>{MIXED}</option>}
              <option value="">未指定</option>
              {TERMINATIONS.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
        </>
      )}
      <div className="field">
        <span>チェック</span>
        <IssueList issues={issues} />
      </div>
      <button type="button" className="danger" onClick={props.onDelete}>
        {nodeCount > 0 ? `選んだ機器 ${nodeCount} 台・電線 ${edges.length} 本を削除` : `電線 ${edges.length} 本を削除`}
      </button>
    </aside>
  );
}

function WireFields({ value, onChange }: { value: WireDefaults; onChange: (patch: Partial<WireDefaults>) => void }) {
  const type = WIRE_TYPES.find((t) => t.id === value.wireType);
  const sizes = type?.sizes ?? [value.sizeSq];
  return (
    <>
      <label className="field">
        <span>色</span>
        <div className="swatches">
          {WIRE_COLORS.map((c) => (
            <button
              key={c.id}
              type="button"
              className={`swatch${c.id === value.color ? ' is-active' : ''}`}
              style={{ background: c.stripeHex ? `repeating-linear-gradient(45deg, ${c.hex} 0 5px, ${c.stripeHex} 5px 10px)` : c.hex }}
              title={c.name}
              onClick={() => onChange({ color: c.id })}
            />
          ))}
        </div>
      </label>
      <label className="field">
        <span>種類</span>
        <select
          value={value.wireType}
          onChange={(e) => {
            const next = WIRE_TYPES.find((t) => t.id === e.target.value);
            const sizeSq = next && !next.sizes.includes(value.sizeSq) ? next.sizes[Math.floor(next.sizes.length / 2)] : value.sizeSq;
            onChange({ wireType: e.target.value, sizeSq });
          }}
        >
          {WIRE_TYPES.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}（{t.description}）
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span>太さ</span>
        <div className="size-row">
        <select value={value.sizeSq} onChange={(e) => onChange({ sizeSq: Number(e.target.value) })}>
          {sizes.map((s) => (
            <option key={s} value={s}>
              {s} sq
            </option>
          ))}
        </select>
          {/* 描いたときの太さの見本 */}
          <svg className="size-preview" viewBox="0 0 60 14" aria-hidden="true">
            <line x1="4" y1="7" x2="56" y2="7" stroke={WIRE_COLORS.find((c) => c.id === value.color)?.hex ?? '#1a1a1a'} strokeWidth={wireWidth(value.sizeSq)} strokeLinecap="round" />
          </svg>
        </div>
      </label>
    </>
  );
}

/** 動きの読み返し: 選んだ機器（コイル・表示灯・電磁弁・電動機など）に、電圧がかかる条件 */
function LogicInfo({ logic }: { logic: SelectedLogic }) {
  // 電源装置・PLC などの「常時」は出さない（動かす・表示する負荷と、接点で入り切りされるものだけ）
  const shown = logic.loads.filter((l) => l.actuator || l.kind === 'when');
  if (!shown.length && !logic.inputs.length) return null;
  return (
    <div className="device-logic" title="接点・出力の開閉だけから求めた条件です。タイマーの時間、PLC のプログラム、機械的な連動は見ていません">
      {shown.length > 0 && <div className="device-logic__title">電圧がかかる条件</div>}
      {shown.map((l) => (
        <div key={l.part ?? ''} className={`device-logic__row${l.kind === 'always' || l.kind === 'never' ? ' is-fixed' : ''}`}>
          {l.part ? `${l.part}: ` : ''}
          {l.text}
          {l.via.slice(0, 4).map((v) => (
            <div key={v.device} className="device-logic__via">
              └ {v.device} が動く条件: {v.text}
            </div>
          ))}
        </div>
      ))}
      {logic.inputs.length > 0 && <div className="device-logic__title">入力が入る条件</div>}
      {logic.inputs.map((x) => (
        <div key={x.label} className={`device-logic__row${x.kind === 'always' || x.kind === 'never' ? ' is-fixed' : ''}`}>
          <span className="device-logic__label">{x.label}: </span>
          {x.text}
        </div>
      ))}
      <div className="device-logic__note">(a) は a 接点（動作・押したときに閉じる）、(b) は b 接点（動作していない間は閉じている）。意図した動きと合っているかを確かめます</div>
    </div>
  );
}

function IssueList({ issues }: { issues: CheckIssue[] }) {
  if (!issues.length) return <p className="muted">指摘はありません</p>;
  return (
    <ul className="mini-issues">
      {issues.map((i) => (
        <li key={i.key} className={`sev-${i.severity}`}>
          {i.message}
        </li>
      ))}
    </ul>
  );
}

function RenameField({ id, onRename }: { id: string; onRename: Props['onRenameDevice'] }) {
  const [value, setValue] = useState(id);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setValue(id);
    setError(null);
  }, [id]);
  const commit = () => {
    if (value === id) return;
    const err = onRename(id, value.trim());
    setError(err);
    if (err) setValue(id);
  };
  return (
    <label className="field">
      <span>機器名</span>
      <input value={value} onChange={(e) => setValue(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()} />
      {error && <small className="error-text">{error}</small>}
    </label>
  );
}

function safetyText(s: SafetyRating): string {
  return [
    s.pl && `PL ${s.pl}`,
    s.category && `カテゴリ ${s.category}`,
    s.sil && `SIL ${s.sil}`,
    s.esType && `タイプ ${s.esType}`,
  ]
    .filter(Boolean)
    .join(' / ');
}

/** 増設ユニットの装着先（変更は PLC エディタで行う） */
function MountInfo({ node, def, props }: { node: DeviceFlowNode; def: DeviceDefinition; props: Props }) {
  const mount = node.data.mount;
  const hosts = props.nodes.filter((n) => {
    const d = getDeviceDefinition(n.data.deviceType);
    return n.id !== node.id && !n.data.mount && d && busAccepts(d, def);
  });
  // 通信タイプのマニホールドに装着した電磁弁: ソレノイドの SI ユニットの出力（連の順に自動で決まる）
  const serial = (['A', 'B'] as const).flatMap((side) => {
    const o = serialOutputOf(props.bus, node.id, side);
    return o ? [{ side, ...o }] : [];
  });
  // プラグイン形のマニホールドに装着した電磁弁: ソレノイドがつながるコネクタのピン（連の順に自動で決まる）
  const plug = (['A', 'B'] as const).flatMap((side) => {
    const o = plugInPinOf(props.bus, node.id, side);
    return o ? [{ side, ...o }] : [];
  });
  return (
    <div className="field">
      <span>装着先</span>
      {mount ? (
        <>
          <div className="mount-row">
            <span>
              {mount.device} の位置 {mount.slot}
            </span>
            <button type="button" onClick={() => props.onOpenPlc(mount.device, 'rack')}>
              {props.valveDevices?.has(mount.device) ? 'バルブエディタで変更…' : 'PLC エディタで変更…'}
            </button>
          </div>
          {serial.length > 0 && (
            <div className="small">
              SI ユニットの出力: {serial.map((o) => `${o.host} 出力${o.output}${serial.length > 1 ? `（SOL ${o.side}）` : ''}`).join('、')}
            </div>
          )}
          {plug.length > 0 && (
            <div className="small">
              コネクタのピン: {plug.map((o) => `${o.host} ピン ${o.pin}${plug.length > 1 ? `（SOL ${o.side}）` : ''}`).join('、')}
            </div>
          )}
        </>
      ) : hosts.length ? (
        <div className="mount-row">
          <span className="muted small">未装着</span>
          {hosts.map((h) => (
            <button key={h.id} type="button" onClick={() => props.onOpenPlc(h.id, 'rack')}>
              {h.id} の{props.valveDevices?.has(h.id) ? 'バルブエディタ' : ' PLC エディタ'}…
            </button>
          ))}
        </div>
      ) : (
        <small className="muted">装着できる機器（CPU・ベースユニットなど）が図面にありません</small>
      )}
    </div>
  );
}

/** 入出力の先頭番号。装着していれば自動、していなければ手で指定する */
function IoHeadField({ node, def, params, props }: { node: DeviceFlowNode; def: DeviceDefinition; params: ParamValues; props: Props }) {
  const io = def.bus!.io!;
  const rows = [
    // 占有するだけの点数（内部リレーなど）は入力の後ろに数え、先頭番号は ioIn で決まる
    ...(io.inputs || io.reserve ? [{ key: 'ioIn', dir: 'in' as const, label: io.inputs ? '入力' : '占有', count: io.inputs || io.reserve!, offset: 0 }] : []),
    ...(io.inputs && io.reserve ? [{ key: 'ioIn', dir: 'in' as const, label: '占有', count: io.reserve, offset: io.inputs, fixed: true }] : []),
    ...(io.outputs ? [{ key: 'ioOut', dir: 'out' as const, label: '出力', count: io.outputs, offset: 0 }] : []),
  ];
  // 相対番号しか付けない親（KV-EC01 など）に装着したユニットは、先頭番号を手で指定できる
  const host = node.data.mount ? getDeviceDefinition(props.nodes.find((n) => n.id === node.data.mount!.device)?.data.deviceType ?? '') : undefined;
  const auto = !!node.data.mount && !host?.bus?.host?.numbering?.relative;
  return (
    <div className="field">
      <span>先頭番号{auto ? '（装着位置から自動）' : node.data.mount ? '（番号は親の設定で決まるので、手で指定できます）' : ''}</span>
      {rows.map((r) => {
        const head = Number(params[r.key] ?? 0) + r.offset;
        const range = `${ioName(io.format, r.dir, head)}〜${ioName(io.format, r.dir, head + r.count - 1)}`;
        return auto || r.fixed ? (
          <div key={`${r.key}:${r.label}`} className="muted small">
            {r.label} {range}
          </div>
        ) : (
          <label key={`${r.key}:${r.label}`} className="io-head">
            {r.label}
            <input
              key={`${node.id}-${head}`}
              defaultValue={ioName(io.format, r.dir, head)}
              onBlur={(e) => {
                const n = parseIoName(io.format, e.target.value);
                if (n === undefined) e.target.value = ioName(io.format, r.dir, head);
                else props.onParamChange(node.id, r.key, n);
              }}
              onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
            />
            <small className="muted">{range}</small>
          </label>
        );
      })}
    </div>
  );
}

/** 装着しているユニットと内部電源の収支（親の機器） */
function BusHostInfo({ id, bus }: { id: string; bus: BusLayout }) {
  const g = bus.groups.get(id);
  if (!g) return <p className="muted small">増設ユニットを装着できます（ユニット側の「装着先」で選びます）</p>;
  return (
    <div className="field">
      <span>装着ユニット</span>
      <div className="muted small">{g.members.map((m) => `${m.mount!.slot}: ${m.id}`).join('、')}</div>
      {g.rails.map((r) => (
        <div key={r.rail} className={`small${r.load > r.supply ? ' error-text' : ' muted'}`}>
          内部電源 {r.rail}: 消費 {Math.round(r.load * 1000) / 1000}A / 供給 {Math.round(r.supply * 1000) / 1000}A
        </div>
      ))}
    </div>
  );
}

export function Inspector(props: Props) {
  const { node, edge } = props;

  if (!node && (props.selectedEdges?.length ?? 0) > 1) return <MultiWirePanel edges={props.selectedEdges!} props={props} />;

  if (node) {
    const def = getDeviceDefinition(node.data.deviceType);
    const params = props.params.get(node.id) ?? node.data.params;
    const resolved = def ? resolveDevice(def, params) : undefined;
    const connected = new Set(
      props.edges.flatMap((e) => [
        e.source === node.id ? e.sourceHandle : null,
        e.target === node.id ? e.targetHandle : null,
      ]),
    );
    const issues = props.issues.filter((i) => i.devices.includes(node.id));
    return (
      <aside className="inspector">
        <div className="panel-title">機器</div>
        <RenameField id={node.id} onRename={props.onRenameDevice} />
        {!def?.netLabel && (
          <label className="field">
            <span>コメント（何をするものか）</span>
            <input
              key={`${node.id}:${node.data.note ?? ''}`}
              defaultValue={node.data.note ?? ''}
              placeholder={def?.category === 'sensor' ? '例: ワーク検出（コンベア入口）' : '例: コンベア駆動'}
              onBlur={(e) => e.target.value.trim() !== (node.data.note ?? '') && props.onNoteChange(node.id, e.target.value.trim())}
              onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
            />
          </label>
        )}
        {def && (
          <>
            <div className="device-info">
              <div className="device-info__name">{def.name}</div>
              <div className="device-info__model">
                <span className="muted">
                  {def.maker ? `${def.maker} ` : ''}
                  {deviceModel(def, params)}
                </span>
                {(familyOf(def.type)?.members.length ?? 0) > 1 && (
                  <button
                    type="button"
                    className="small device-info__change"
                    onClick={() => props.onChangeType(node.id)}
                    title={`${familyOf(def.type)?.name ?? ''}のほかの機種（${familyOf(def.type)?.members.length ?? 0}）に変える。つないだ電線は同じ端子があれば残ります`}
                  >
                    機種を変える…
                  </button>
                )}
              </div>
              {def.safety && <div className="safety-badge">安全性能 {safetyText(def.safety)}</div>}
              {hasEstimates(def) && (
                <div className="estimate-badge" title={def.estimated ?? '説明・端子の情報で「推定」と書いた値は、メーカーの資料で確認できていません'}>
                  推定の値を含む機器データ
                </div>
              )}
              {def.description && <p className="muted small">{def.description}</p>}
            </div>
            <LogicInfo logic={props.logic ?? NO_LOGIC} />
            {def.bus && !def.bus.host && <MountInfo node={node} def={def} props={props} />}
            {def.bus?.host && !props.valveDevices?.has(node.id) && <BusHostInfo id={node.id} bus={props.bus} />}
            {props.valveDevices?.has(node.id) && !node.data.mount && (
              <div className="plc-buttons">
                <button type="button" className="primary" onClick={() => props.onOpenPlc(node.id, 'rack')}>
                  バルブエディタ（連の構成・つなぎ先）…
                </button>
              </div>
            )}
            {def.bus?.io && resolved && <IoHeadField node={node} def={def} params={resolved.params} props={props} />}
            {(props.plcDevices.has(node.id) || props.ioDevices.has(node.id)) && (
              <div className="plc-buttons">
                {props.plcDevices.has(node.id) && (
                  <button type="button" onClick={() => props.onOpenPlc(node.id, 'rack')}>
                    ユニット構成…
                  </button>
                )}
                {props.ioDevices.has(node.id) && (
                  <button type="button" className="primary" onClick={() => props.onOpenPlc(node.id, 'io')}>
                    I/O 割付・接続…
                  </button>
                )}
              </div>
            )}
            {def.params?.filter((p) => p.relevant?.(paramsWithDefaults(def, node.data.params)) ?? true).map((p) =>
              p.input === 'text' ? (
                <label key={p.key} className="field">
                  <span>{p.label}</span>
                  <input
                    key={`${node.id}:${String(node.data.params?.[p.key] ?? p.default)}`}
                    defaultValue={String(node.data.params?.[p.key] ?? p.default)}
                    onBlur={(e) => props.onParamChange(node.id, p.key, e.target.value.trim())}
                    onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
                  />
                </label>
              ) : (
              <label key={p.key} className="field">
                <span>{p.label}</span>
                <select
                  value={String(node.data.params?.[p.key] ?? p.default)}
                  onChange={(e) => {
                    const opt = paramOptions(def, p, node.data.params).find((o) => String(o.value) === e.target.value);
                    if (opt) props.onParamChange(node.id, p.key, opt.value);
                  }}
                >
                  {paramOptions(def, p, node.data.params).map((o) => (
                    <option key={String(o.value)} value={String(o.value)}>
                      {o.label ?? `${o.value}${p.unit ?? ''}`}
                    </option>
                  ))}
                </select>
              </label>
              ),
            )}
            {props.sheets.length > 1 && (
              <label className="field">
                <span>シート</span>
                <select value={node.data.sheet} onChange={(e) => props.onSheetChange(node.id, e.target.value)}>
                  {props.sheets.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <div className="field">
              <span>端子</span>
              <table className="terminal-table">
                <tbody>
                  {resolved!.terminals.map((t) => {
                    const f = terminalFacts(t, resolved!);
                    // つなぎ先（相手の端子と線番）。接点のどちら側が電源側かなどを、ここから読み取れる
                    const peers = connected.has(t.id) ? terminalPeers(node.id, t.id, props.edges, props.nodes) : '';
                    return (
                      <tr key={t.id} className={connected.has(t.id) ? 'is-connected' : undefined}>
                        <td className="terminal-table__printed" title={connected.has(t.id) ? '接続済み' : '未接続'}>
                          {f.printed}
                        </td>
                        <td>
                          {f.hint && <strong>{f.hint}</strong>}
                          {f.note && f.note !== f.hint && <div className="muted">{f.note}</div>}
                          <div className="muted">{[f.kind, f.power, f.wire].filter(Boolean).join('・')}</div>
                          {peers && <div className="terminal-table__peers">→ {peers}</div>}
                          {hasMateCandidates(t.connector) && !connected.has(t.id) && (
                            <button type="button" className="small" onClick={(e) => props.onPickMate(node.id, t.id, e.currentTarget.getBoundingClientRect())}>
                              つなぐ機器を選ぶ…
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
        <div className="field">
          <span>チェック</span>
          <IssueList issues={issues} />
        </div>
        <button type="button" className="danger" onClick={props.onDelete}>
          機器を削除
        </button>
      </aside>
    );
  }

  if (edge && edge.data && isTubeType(edge.data.wireType)) {
    const data = edge.data;
    const issues = props.issues.filter((i) => i.wires.includes(edge.id));
    return (
      <aside className="inspector">
        <div className="panel-title">チューブ {edge.id}</div>
        <p className="muted">
          {edge.source}.{edge.sourceHandle} ↔ {edge.target}.{edge.targetHandle}
        </p>
        <label className="field">
          <span>配管番号</span>
          <input value={data.wireNo ?? ''} placeholder="例: A1" onChange={(e) => props.onWireChange(edge.id, { wireNo: e.target.value || undefined })} />
        </label>
        <TubeFields value={data} onChange={(patch) => props.onWireChange(edge.id, patch)} />
        <p className="muted small">つまみをドラッグすると線分を動かせます。</p>
        {(data.bend || data.route) && (
          <button type="button" onClick={() => props.onWireChange(edge.id, { bend: undefined, route: undefined })}>
            曲がりを自動に戻す
          </button>
        )}
        <div className="field">
          <span>チェック</span>
          <IssueList issues={issues} />
        </div>
        <button type="button" className="danger" onClick={props.onDelete}>
          チューブを削除
        </button>
      </aside>
    );
  }

  if (edge && edge.data) {
    const data = edge.data;
    const issues = props.issues.filter((i) => i.wires.includes(edge.id));
    return (
      <aside className="inspector">
        <div className="panel-title">電線 {edge.id}</div>
        <p className="muted">
          {edge.source}.{edge.sourceHandle} ↔ {edge.target}.{edge.targetHandle}
        </p>
        <label className="field">
          <span>{data.wireType === CABLE_WIRE_TYPE ? 'ケーブル名' : '線番'}</span>
          <input value={data.wireNo ?? ''} placeholder="例: R1" onChange={(e) => props.onWireChange(edge.id, { wireNo: e.target.value || undefined })} />
        </label>
        {data.wireType === CABLE_WIRE_TYPE ? (
          <CableFields edge={edge} props={props} />
        ) : (
          <WireFields value={data} onChange={(patch) => props.onWireChange(edge.id, patch)} />
        )}
        {data.wireType !== CABLE_WIRE_TYPE && (
          <div className="field">
            <span>端末処理</span>
            <div className="side-row">
              {(
                [
                  ['fromTermination', edge.source, edge.sourceHandle],
                  ['toTermination', edge.target, edge.targetHandle],
                ] as const
              ).map(([key, dev, term]) => (
                <label key={key} className="side-pick">
                  <span className="muted small">
                    {dev}.{term}
                  </span>
                  <select value={data[key] ?? ''} onChange={(e) => props.onWireChange(edge.id, { [key]: (e.target.value || undefined) as Termination | undefined })}>
                    <option value="">未指定</option>
                    {TERMINATIONS.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          </div>
        )}
        {data.wireType !== CABLE_WIRE_TYPE && (
          <div className="field">
            <span>端子から出す向き</span>
            <div className="side-row">
              {(
                [
                  ['fromSide', edge.source, edge.sourceHandle],
                  ['toSide', edge.target, edge.targetHandle],
                ] as const
              ).map(([key, dev, term]) => (
                <label key={key} className="side-pick">
                  <span className="muted small">
                    {dev}.{term}
                  </span>
                  <select
                    value={data[key] ?? ''}
                    onChange={(e) => props.onWireChange(edge.id, { [key]: (e.target.value || undefined) as WireEdgeData['fromSide'] })}
                  >
                    <option value="">自動</option>
                    <option value="top">上</option>
                    <option value="bottom">下</option>
                    <option value="left">左</option>
                    <option value="right">右</option>
                  </select>
                </label>
              ))}
            </div>
          </div>
        )}
        <p className="muted small">
          つまみをドラッグすると線分を動かせます。つまみをダブルクリックで曲がりを増やし、角の点をダブルクリックで減らします。
        </p>
        {(data.bend || data.route) && (
          <button type="button" onClick={() => props.onWireChange(edge.id, { bend: undefined, route: undefined })}>
            曲がりを自動に戻す
          </button>
        )}
        <div className="field">
          <span>チェック</span>
          <IssueList issues={issues} />
        </div>
        <button type="button" className="danger" onClick={props.onDelete}>
          電線を削除
        </button>
      </aside>
    );
  }

  return (
    <aside className="inspector">
      <div className="panel-title">新しく引く電線</div>
      <WireFields value={props.wireDefaults} onChange={(patch) => props.onWireDefaultsChange({ ...props.wireDefaults, ...patch })} />
      <label className="check-field" title="接地は緑/黄、直流の制御回路は青、交流の制御回路は赤にし、上流の保護機器の定格に足りない太さは太くします。回路が決まらないとき（電源につながっていないとき）は、上の色・太さのままです">
        <input type="checkbox" checked={props.wireAuto} onChange={(e) => props.onWireAutoChange(e.target.checked)} />
        <span>引いた電線の色・太さを、回路に合わせて直す</span>
      </label>
      <div className="help">
        <p>端子（機器上の小さな丸）から別の端子へドラッグすると配線できます。</p>
        <p>エアのポート（青い二重丸）どうしをつなぐとチューブになります。外径はポートの継手に合わせ、種類と色は前に引いたチューブに合わせます。</p>
        <p>機器や電線をクリックすると、ここで詳細を編集できます。Delete キーで削除します。</p>
      </div>
    </aside>
  );
}

/** チューブの種類・外径・色 */
/** ケーブルの種類（両端のピンの対応が製品で違う変換ケーブルのときだけ選ぶ） */
function CableFields({ edge, props }: { edge: WireFlowEdge; props: Props }) {
  const connectorOf = (id: string, terminal: string | null | undefined) => {
    const n = props.nodes.find((x) => x.id === id);
    const def = n && getDeviceDefinition(n.data.deviceType);
    return def && terminal ? resolveDevice(def, props.params.get(id) ?? n.data.params).terminal(terminal)?.connector : undefined;
  };
  const a = connectorOf(edge.source, edge.sourceHandle);
  const b = connectorOf(edge.target, edge.targetHandle);
  const specs = a && b ? cableSpecsFor(a.kind, b.kind) : [];
  if (!a || !b || !specs.length) return <p className="muted small">コネクタ間のケーブルです。両端の同じ番号のピンどうしが導通します。</p>;
  const fallback = specs.find((c) => c.id === a.defaultCable || c.id === b.defaultCable);
  return (
    <>
      <label className="field">
        <span>ケーブルの種類</span>
        <select value={edge.data?.cable ?? ''} onChange={(e) => props.onWireChange(edge.id, { cable: e.target.value || undefined })}>
          <option value="">{fallback ? `既定（${fallback.maker} ${fallback.model}）` : '既定（同じ番号のピンどうし）'}</option>
          {specs.map((c) => (
            <option key={c.id} value={c.id}>
              {c.maker} {c.model}：{c.name}
            </option>
          ))}
        </select>
      </label>
      <p className="muted small">変換ケーブルは製品によってピンの対応が違います。使うケーブルを選ぶと、その対応で導通を確かめます。部品表にも載ります。</p>
    </>
  );
}

function TubeFields({ value, onChange }: { value: Pick<WireEdgeData, 'wireType' | 'tubeOD' | 'color'>; onChange: (patch: Partial<WireEdgeData>) => void }) {
  const od = value.tubeOD ?? 6;
  return (
    <>
      <label className="field">
        <span>種類</span>
        <select value={value.wireType} onChange={(e) => onChange({ wireType: e.target.value })}>
          {TUBE_TYPES.map((t) => (
            <option key={t.id} value={t.id}>
              {t.series}（{t.name}・最高 {t.maxPressure}MPa）
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span>外径</span>
        <select value={od} onChange={(e) => onChange({ tubeOD: Number(e.target.value) })}>
          {TUBE_ODS.map((v) => (
            <option key={v} value={v}>
              φ{v}
            </option>
          ))}
        </select>
      </label>
      <div className="field">
        <span>色</span>
        <div className="swatches">
          {TUBE_COLORS.map((c) => (
            <button
              key={c.id}
              type="button"
              title={c.name}
              className={`swatch${value.color === c.id ? ' is-active' : ''}`}
              style={{ background: c.hex }}
              onClick={() => onChange({ color: c.id })}
            />
          ))}
        </div>
      </div>
      <p className="muted small">型式: {tubeModel(value.wireType, od, value.color)}</p>
    </>
  );
}
