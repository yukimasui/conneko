import type { DeviceDefinition } from '../types';

/**
 * 三相かご形誘導電動機（全閉外扇形・脚取付・横置き）の、口出し線 6 本のもの（スターデルタ始動用）。
 * 外観は generic.motor.3p と同じ描き方で、端子箱に巻線 3 つの両端（U1–U2、V1–V2、W1–W2）と接地端子のネジを描く。
 * 端子板は、上段に U1・V1・W1、下段に W2・U2・V2（実物と同じ並び。上下を短絡片でつなぐとデルタ結線、下段 3 つをつなぐとスター結線になる）。
 * 図では、下段の電線が上段のネジに重ならないよう、下段を半ピッチ右へずらして描く。
 *
 * スターデルタ始動では、U1・V1・W1 へ主の電磁接触器から三相を入れ、始動のあいだはスター用の電磁接触器で U2・V2・W2 を短絡し、
 * 加速したらデルタ用の電磁接触器で U2 → W1 の相、V2 → U1 の相、W2 → V1 の相へつなぎ替える（U1–V2・V1–W2・W1–U2 が同じ相）。
 * この向きは、デルタにしたときの巻線の電圧がスターのときより 30° 遅れる。切り換える一瞬、電動機に残る電圧は電源より遅れていくので、
 * 切り換えの突入電流が小さい（逆の U2 → V1 の相…は 30° 進む向きで、突入が大きい。配線チェックの注意 star-delta-phase）。
 * 短絡片でデルタに固定して直入れする（切り換えのない）ときは、端子板の上下をつなぐ U1–W2・V1–U2・W1–V2 でよい。
 * 配線チェックと「動きの確認」「動かして確かめる」は、巻線の両端に別々の相が来るか、片側どうしがつながって反対側に別々の相が来るときに、電圧がかかるとみなす。
 *
 * 定格電流は、200V 50Hz 4 極の代表値。スターデルタ始動を使う 3.7kW 以上を選べる。
 */

/** 胴体を下げる量（端子箱を 2 段にするぶん） */
const DY = 26;
const W = 240;
const H = 160 + DY;

/** 胴体（固定子フレーム）の範囲 */
const BX1 = 44;
const BX2 = 168;
const BY1 = 64;
const BY2 = 134;

/** 端子箱の範囲と端子ネジ位置（上段 U1・V1・W1、下段 W2・U2・V2） */
const TB_X = 62;
const TB_W = 112;
const TB_Y = 6;
const TY = 28;
const TY2 = 54;
const TERMINALS = [
  { id: 'U1', x: 80, y: TY },
  { id: 'V1', x: 104, y: TY },
  { id: 'W1', x: 128, y: TY },
  { id: 'W2', x: 92, y: TY2 },
  { id: 'U2', x: 116, y: TY2 },
  { id: 'V2', x: 140, y: TY2 },
];
/** スターデルタ始動のデルタ結線で、巻線の終わりをつなぐ相（U2 → W1 の相、V2 → U1 の相、W2 → V1 の相。切り換えの突入電流が小さい向き） */
const NEXT: Record<string, string> = { U: 'W', V: 'U', W: 'V' };
/** スター結線で、巻線の終わりどうしを短絡する相手 */
const OTHERS: Record<string, string> = { U: 'V2・W2', V: 'U2・W2', W: 'U2・V2' };
const EX = 160;
const EY = 41;

/**
 * 出力ごとの定格電流（200V 50Hz 4極の代表値[A]、高効率形の銘板値程度）。
 * パラメータの選択肢と銘板の表示に使う。
 */
const RATINGS = [
  { kw: '3.7', amp: 15.4 },
  { kw: '5.5', amp: 22 },
  { kw: '7.5', amp: 29 },
  { kw: '11', amp: 42 },
  { kw: '15', amp: 56 },
];

const screw = (x: number, y: number) => `
  <circle cx="${x}" cy="${y}" r="5.5" fill="url(#screw-{{uid}})" stroke="#555" stroke-width="0.8"/>
  <path d="M${x - 3.2} ${y - 3.2} L${x + 3.2} ${y + 3.2} M${x + 3.2} ${y - 3.2} L${x - 3.2} ${y + 3.2}" stroke="#444" stroke-width="1.2"/>`;

/** 冷却フィン（軸方向に走るリブ） */
const fins = (() => {
  let s = '';
  for (let y = BY1 + 6; y < BY2 - 2; y += 6) {
    s += `<line x1="${BX1 + 3}" y1="${y}" x2="${BX2 - 3}" y2="${y}" stroke="#3e5260" stroke-width="1.6" stroke-opacity="0.55"/>`;
    s += `<line x1="${BX1 + 3}" y1="${y + 1.6}" x2="${BX2 - 3}" y2="${y + 1.6}" stroke="#d7e2e8" stroke-width="0.8" stroke-opacity="0.5"/>`;
  }
  return s;
})();

/** ファンカバーの通風スリット */
const slots = (() => {
  let s = '';
  for (let i = 0; i < 6; i++) {
    const x = 206 + i * 4.2;
    s += `<rect x="${x}" y="76" width="2" height="44" rx="1" fill="#1e2a32"/>`;
  }
  return s;
})();

const svg = (ratedCurrent: number | string) => {
  const amp = Number(ratedCurrent);
  const kw = RATINGS.find((r) => r.amp === amp)?.kw;
  return `
  <defs>
    <linearGradient id="frame-{{uid}}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#4f6674"/>
      <stop offset="0.3" stop-color="#9bb2bf"/>
      <stop offset="0.5" stop-color="#a9bfcb"/>
      <stop offset="0.8" stop-color="#6c8494"/>
      <stop offset="1" stop-color="#3f525e"/>
    </linearGradient>
    <linearGradient id="cover-{{uid}}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#4a606d"/>
      <stop offset="0.35" stop-color="#93aab7"/>
      <stop offset="0.55" stop-color="#9fb5c1"/>
      <stop offset="1" stop-color="#3c4f5a"/>
    </linearGradient>
    <linearGradient id="shaft-{{uid}}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#8d8d8d"/>
      <stop offset="0.4" stop-color="#f2f2f2"/>
      <stop offset="1" stop-color="#7a7a7a"/>
    </linearGradient>
    <linearGradient id="box-{{uid}}" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#6f8796"/>
      <stop offset="0.5" stop-color="#a3b9c5"/>
      <stop offset="1" stop-color="#5e7684"/>
    </linearGradient>
    <radialGradient id="screw-{{uid}}" cx="0.4" cy="0.35" r="0.7">
      <stop offset="0" stop-color="#fafafa"/>
      <stop offset="1" stop-color="#9a9a9a"/>
    </radialGradient>
  </defs>

  <g transform="translate(0 ${DY})">
  <!-- 床の影 -->
  <ellipse cx="120" cy="154" rx="104" ry="4" fill="#000" fill-opacity="0.12"/>

  <!-- 脚（取付足） -->
  <path d="M60 128 L56 150 H100 L96 128 Z" fill="#566d7b" stroke="#33434d" stroke-width="1"/>
  <path d="M140 128 L136 150 H180 L176 128 Z" fill="#566d7b" stroke="#33434d" stroke-width="1"/>
  <rect x="54" y="146" width="48" height="5" rx="1" fill="#46596540" stroke="#33434d" stroke-width="0.8"/>
  <rect x="134" y="146" width="48" height="5" rx="1" fill="#46596540" stroke="#33434d" stroke-width="0.8"/>
  <ellipse cx="66" cy="148.5" rx="3.5" ry="1.6" fill="#1e2a32"/>
  <ellipse cx="90" cy="148.5" rx="3.5" ry="1.6" fill="#1e2a32"/>
  <ellipse cx="146" cy="148.5" rx="3.5" ry="1.6" fill="#1e2a32"/>
  <ellipse cx="170" cy="148.5" rx="3.5" ry="1.6" fill="#1e2a32"/>

  <!-- 出力軸（キー溝付き） -->
  <rect x="6" y="92" width="30" height="12" rx="1.5" fill="url(#shaft-{{uid}})" stroke="#555" stroke-width="0.8"/>
  <rect x="10" y="93.2" width="16" height="3" rx="1.4" fill="#5a5a5a"/>

  <!-- 負荷側ブラケット -->
  <path d="M44 70 L34 76 Q30 98 34 120 L44 128 Z" fill="url(#cover-{{uid}})" stroke="#33434d" stroke-width="1"/>
  <rect x="30" y="88" width="6" height="20" rx="1.5" fill="#46596a" stroke="#33434d" stroke-width="0.8"/>

  <!-- 固定子フレーム（冷却フィン付き） -->
  <rect x="${BX1}" y="${BY1}" width="${BX2 - BX1}" height="${BY2 - BY1}" rx="6" fill="url(#frame-{{uid}})" stroke="#33434d" stroke-width="1.2"/>
  ${fins}

  <!-- 銘板 -->
  <rect x="56" y="86" width="50" height="36" rx="1.5" fill="#d9dcd6" stroke="#6a6d68" stroke-width="0.8"/>
  <text x="81" y="95" text-anchor="middle" font-family="sans-serif" font-size="6.5" font-weight="bold" fill="#222">3~ MOTOR</text>
  <line x1="59" y1="97.5" x2="103" y2="97.5" stroke="#8a8d88" stroke-width="0.5"/>
  <text x="81" y="106" text-anchor="middle" font-family="sans-serif" font-size="7" font-weight="bold" fill="#111">${kw ? `${kw}kW` : '---kW'} 4P</text>
  <text x="81" y="113.5" text-anchor="middle" font-family="sans-serif" font-size="6" fill="#222">200V ${Number.isFinite(amp) ? amp : '-'}A</text>
  <text x="81" y="119.5" text-anchor="middle" font-family="sans-serif" font-size="4.5" fill="#555">50Hz  Y-Δ</text>

  <!-- 反負荷側ブラケット -->
  <rect x="${BX2}" y="68" width="8" height="62" rx="2" fill="url(#cover-{{uid}})" stroke="#33434d" stroke-width="1"/>

  <!-- ファンカバー -->
  <path d="M176 70 H218 Q232 70 232 84 V112 Q232 126 218 126 H176 Z" fill="url(#cover-{{uid}})" stroke="#33434d" stroke-width="1.2"/>
  <line x1="182" y1="70" x2="182" y2="126" stroke="#33434d" stroke-width="0.8" stroke-opacity="0.6"/>
  ${slots}

  <!-- 吊りボルト -->
  <rect x="57" y="56" width="6" height="9" fill="#7c8d96" stroke="#444" stroke-width="0.8"/>
  <circle cx="60" cy="50" r="7" fill="none" stroke="#6d7f88" stroke-width="3.2"/>
  <circle cx="60" cy="50" r="7" fill="none" stroke="#3a4850" stroke-width="0.8"/>

  </g>

  <!-- 端子箱（ふたを外した状態。巻線の両端 6 本と接地） -->
  <rect x="${TB_X}" y="${TB_Y}" width="${TB_W}" height="${BY1 + DY - TB_Y + 4}" rx="4" fill="url(#box-{{uid}})" stroke="#33434d" stroke-width="1.2"/>
  <rect x="${TB_X + 5}" y="${TB_Y + 5}" width="${TB_W - 10}" height="64" rx="2.5" fill="#26323a"/>
  <!-- 端子板 -->
  <rect x="${TB_X + 8}" y="${TB_Y + 9}" width="${TB_W - 16}" height="56" rx="2" fill="#e9e3d2" stroke="#9a937f" stroke-width="0.8"/>
  ${TERMINALS.map(
    (t) => `
  ${screw(t.x, t.y)}
  <text x="${t.x}" y="${t.y + 13}" text-anchor="middle" font-family="sans-serif" font-size="6.5" font-weight="bold" fill="#222">${t.id}</text>`,
  ).join('')}
  ${screw(EX, EY)}
  <!-- 接地記号 -->
  <path d="M${EX} ${EY + 7} V${EY + 10} M${EX - 4} ${EY + 10} H${EX + 4} M${EX - 2.6} ${EY + 12} H${EX + 2.6} M${EX - 1.2} ${EY + 14} H${EX + 1.2}" stroke="#2a8a2a" stroke-width="1"/>
  <!-- 電線引込口 -->
  <rect x="${TB_X + TB_W - 2}" y="${TB_Y + 30}" width="6" height="14" rx="1.5" fill="#46596a" stroke="#33434d" stroke-width="0.8"/>
`;
};

const accepts = { system: 'AC' as const, minVoltage: 200, maxVoltage: 220, conductors: ['R', 'S', 'T'] as ('R' | 'S' | 'T')[] };

const def: DeviceDefinition = {
  type: 'generic.motor.3p-6lead',
  name: '三相誘導電動機（スターデルタ始動用・6 本出し）',
  model: '3φ 200V 4P 全閉外扇形 6 本出し',
  category: 'load',
  // スター結線で始動すると、始動電流は直入れの 1/3（定格の 2 倍前後）。短絡片でデルタにして直入れ始動することもあるので、直入れの代表値（6 倍・1 秒）で見る
  inrush: { ratio: 6, seconds: 1 },
  description:
    '三相かご形誘導電動機の、口出し線が 6 本のもの（スターデルタ始動用。巻線 U1–U2・V1–V2・W1–W2）。U1・V1・W1 に主の電磁接触器から三相 200V を入れ、始動のあいだはスター用の電磁接触器で U2・V2・W2 を短絡し、加速したらデルタ用の電磁接触器で U2 を W1 の相へ、V2 を U1 の相へ、W2 を V1 の相へつなぎ替える（U1–V2・V1–W2・W1–U2 が同じ相。切り換えの突入電流が小さい向き）。スター用とデルタ用の電磁接触器は、互いの b 接点でインタロックする。サーマルリレーを主の電磁接触器の二次側（巻線の回路）に入れるときは、定格電流の 1/√3（0.58 倍）で選ぶ。出力（kW）はパラメータで選択する。',
  estimated: '定格電流は 200V 50Hz 4 極の代表値（推定）。メーカー・機種で違うため銘板で確かめる',
  labelPrefix: 'M',
  width: W,
  height: H,
  svg: (p) => svg(p.ratedCurrent),
  terminals: [
    ...TERMINALS.map((t) => ({
      id: t.id,
      // 巻線の始まり（U1・V1・W1）へ三相を入れる。終わり（U2・V2・W2）は、スターでは短絡し、デルタでは 1 つ前の相へつなぐ
      hint: /1$/.test(t.id) ? `巻線${t.id[0]}の始まり` : `巻線${t.id[0]}の終わり`,
      note: /1$/.test(t.id)
        ? `巻線 ${t.id[0]} の始まり（巻線は ${t.id[0]}1–${t.id[0]}2）。主の電磁接触器から三相を入れる`
        : `巻線 ${t.id[0]} の終わり。デルタでは ${NEXT[t.id[0]]}1 と同じ相へ、スターでは ${OTHERS[t.id[0]]} と短絡する`,
      x: t.x,
      y: t.y,
      side: 'top' as const,
      role: 'input' as const,
      accepts,
    })),
    { id: 'E', label: '⏚', hint: '接地', x: EX, y: EY, side: 'top', role: 'ground' },
  ],
  params: [
    {
      key: 'ratedCurrent',
      label: '出力',
      unit: 'A',
      options: RATINGS.map((r) => ({ value: r.amp, label: `${r.kw}kW (${r.amp}A)` })),
      default: 15.4,
    },
  ],
  loadCurrent: { param: 'ratedCurrent' },
  // 巻線の始まりどうし・終わりどうしと、巻線の両端には、別々の相が来る
  distinctGroups: [
    ['U1', 'V1', 'W1'],
    ['U2', 'V2', 'W2'],
    ['U1', 'U2'],
    ['V1', 'V2'],
    ['W1', 'W2'],
  ],
  // 端子が 6 つの motor は、6 本出し（巻線 i は terminals[i]–terminals[i + 3]）
  schematic: { elements: [{ kind: 'motor', terminals: ['U1', 'V1', 'W1', 'U2', 'V2', 'W2'] }] },
};

export default def;
