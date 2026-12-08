// 機器カタログ（registry）は、テンプレートの機器種別を引く前に読み込む（ファイルの先頭で import）
import { deviceDefinitions, getDeviceDefinition } from '../devices/registry';
import { describe, expect, it } from 'vitest';
import { checkSource } from '../lang/check';
import { compile } from '../lang/compile';
import { parse } from '../lang/parser';
import type { DeviceStmt, Stmt } from '../lang/ast';
import { AIR_LINK_TYPE, LINK_TYPE } from '../model/ops';
import { circuitTemplates } from './index';
import type { CircuitTemplate } from './types';

const options = { lookup: getDeviceDefinition, defs: deviceDefinitions };

/** 組み合わせて使う土台（受電と DC24V 電源） */
const BASE_IDS = ['incoming-3p200v', 'dc24v-supply'];
const byId = (id: string) => circuitTemplates.find((t) => t.id === id)!;
const baseSource = BASE_IDS.map((id) => byId(id).source).join('\n');

/** 組み合わせのとき、供給エアのリンク SUP の相手になる、エア源（実際の盤では工場エアの配管） */
const AIR_STUB = `AIR1 = generic.air-source at -300,0
AIR1.OUT -- <SUP>
`;

/** ソースに書いてあるリンクの名前（`<名前>` と、リンクを機器として宣言したもの）を、書いた数つきで集める */
function linkNames(source: string): Map<string, number> {
  const names = new Map<string, number>();
  const add = (n: string) => names.set(n, (names.get(n) ?? 0) + 1);
  const { devices } = compile(source, options).diagram;
  for (const d of devices) if (d.type === LINK_TYPE || d.type === AIR_LINK_TYPE) add(String(d.params?.name ?? ''));
  return names;
}

/** 配線チェックの指摘のうち error の数と、警告・注意のコード */
function diagnose(source: string) {
  const { diagnostics } = checkSource(source, options);
  return {
    errors: diagnostics.filter((d) => d.severity === 'error'),
    others: diagnostics.filter((d) => d.severity !== 'error'),
  };
}

/** 「リンク「R1」の相手がありません」の警告が指すリンク名 */
const aloneName = (message: string) => /「(.+?)」/.exec(message)![1];

/**
 * 注意「相手のないリンク 3 個: R003〜R005（…）」が指すリンク名（「〜」でまとめた番号は、1 つずつに戻す）。
 * 電源の取り出し口・予備の入出力のリンクは、警告ではなく、この注意 1 件にまとまる
 */
function spareNames(message: string): string[] {
  const list = /^相手のないリンク \d+ 個: (.+?)（/.exec(message)![1].split('、');
  return list.flatMap((item) => {
    const m = /^(.*?)(\d+)〜\1(\d+)$/.exec(item);
    if (!m) return [item];
    const out: string[] = [];
    for (let n = Number(m[2]); n <= Number(m[3]); n++) out.push(`${m[1]}${String(n).padStart(m[2].length, '0')}`);
    return out;
  });
}

/** 相手のないリンクの指摘を、警告（相手を待つ側）と注意（出す側・予備）に分けて、リンク名で返す */
function aloneOf(others: { code: string; severity: string; message: string }[]) {
  const alone = others.filter((d) => d.code === 'link-alone');
  return {
    warned: alone.filter((d) => d.severity === 'warning').map((d) => aloneName(d.message)).sort(),
    spare: alone.filter((d) => d.severity !== 'warning').flatMap((d) => spareNames(d.message)).sort(),
  };
}

describe('回路テンプレートの定義', () => {
  it('10 個あり、ID が重複せず、必須の項目がそろっている', () => {
    expect(circuitTemplates.map((t) => t.id)).toEqual([
      'incoming-3p200v',
      'dc24v-supply',
      'dol-starter',
      'reversing-starter',
      'star-delta-starter',
      'plc-kv8000-io',
      'sensor-npn-input',
      'relay-output',
      'estop-safety-relay',
      'solenoid-cylinder',
    ]);
    expect(new Set(circuitTemplates.map((t) => t.id)).size).toBe(circuitTemplates.length);
    const categories = ['power', 'motor', 'control', 'plc', 'safety', 'air'];
    for (const t of circuitTemplates) {
      expect(t.id, t.id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(t.name.length, t.id).toBeGreaterThan(0);
      expect(t.description.length, t.id).toBeGreaterThan(0);
      expect(t.keywords.length, t.id).toBeGreaterThan(0);
      expect(categories, t.id).toContain(t.category);
      expect(t.source.trim().length, t.id).toBeGreaterThan(0);
    }
  });

  it('needs・provides が重複せず、ソースに出てくるリンク名と過不足なく合っている', () => {
    for (const t of circuitTemplates) {
      const declared = [...t.needs, ...t.provides];
      expect(new Set(declared).size, `${t.id}: needs と provides に重複がある`).toBe(declared.length);
      const used = [...linkNames(t.source).keys()].sort();
      expect(used, t.id).toEqual([...declared].sort());
    }
  });

  it('リンク名は決まりの形（R1 / S1 / T1 / E / R2 / S2 / R3 / S3 / T3 / R4 / S4 / P24 / N24 / SUP / 入出力番号）だけを使う', () => {
    const allowed = /^(R1|S1|T1|E|R2|S2|R3|S3|T3|R4|S4|P24|N24|SUP|R\d{3})$/;
    for (const t of circuitTemplates) {
      for (const n of [...t.needs, ...t.provides]) expect(n, t.id).toMatch(allowed);
    }
  });

  it('機器にはすべて位置（at）がある（PLC に装着するユニットは親の横に自動で並ぶので除く）', () => {
    const walk = (body: Stmt[], out: DeviceStmt[]) => {
      for (const s of body) {
        if (s.type === 'device') out.push(s);
        else if (s.type === 'wire' || s.type === 'sheet') walk(s.body, out);
      }
    };
    for (const t of circuitTemplates) {
      const { program, errors } = parse(t.source);
      expect(errors, t.id).toEqual([]);
      const devices: DeviceStmt[] = [];
      walk(program.body, devices);
      expect(devices.length, t.id).toBeGreaterThan(0);
      for (const d of devices) expect(d.at, `${t.id}: ${d.id.value} に at がない`).toBeDefined();
    }
  });

  it('機器名はテンプレート間で重ならない（組み合わせても、名前の付け替えなしで 1 つの図面になる）', () => {
    const seen = new Map<string, string>();
    for (const t of circuitTemplates) {
      const { diagram } = compile(t.source, options);
      for (const d of diagram.devices) {
        if (d.type === LINK_TYPE || d.type === AIR_LINK_TYPE) continue; // 自動で置くリンクの名前は、組み合わせたときに振り直される
        expect(seen.get(d.id), `${d.id} は ${seen.get(d.id)} と ${t.id} の両方にある`).toBeUndefined();
        seen.set(d.id, t.id);
      }
    }
  });

  it('機器の名前に使った接頭辞が、カタログの機器の接頭辞と合っている（普通の名前）', () => {
    for (const t of circuitTemplates) {
      const { diagram } = compile(t.source, options);
      for (const d of diagram.devices) {
        if (d.type === LINK_TYPE || d.type === AIR_LINK_TYPE) continue;
        expect(d.id, `${t.id}: ${d.id}`).toMatch(/^[A-Z]+[0-9]+$/);
        const def = getDeviceDefinition(d.type)!;
        // 同じ接頭辞の機器どうし（MC・PB など）で番号を分ける。接頭辞はカタログと同じにする
        expect(d.id.replace(/[0-9]+$/, ''), `${t.id}: ${d.id}`).toBe(def.labelPrefix);
      }
    }
  });
});

describe('単独でコンパイルできる', () => {
  for (const t of circuitTemplates) {
    it(`${t.id}: 構文・名前のエラーが 0 件`, () => {
      const result = compile(t.source, options);
      expect(result.diagnostics.filter((d) => d.severity === 'error').map((d) => `${d.code}: ${d.message}`)).toEqual([]);
      expect(result.ok).toBe(true);
    });
  }
});

describe('組み合わせて配線チェックにかける', () => {
  /**
   * 許す警告・注意は link-alone（リンクの相手がない）だけ。相手のない PLC 入出力（使わなかった点）と、
   * 土台に含まれない別のテンプレートが出すリンクが、その理由。指摘が指すリンク名は、実際に 1 か所にしか書いていないものに限る。
   */
  const ALLOWED_CODES = new Set(['link-alone']);

  /**
   * 土台（受電 + DC24V 電源）に、テンプレートを 1 つ足したもの。PLC の出力（R200 など）を使うテンプレートには、
   * 出力の相手（0V へ落とす PLC のトランジスタ出力）が要るので、PLC のテンプレートも足す。
   * 電動機の回路（非常停止で遮断される R3/S3/T3・R4/S4 から受電する）には、非常停止のテンプレートも足す。
   */
  const withBase = (t: CircuitTemplate) => {
    if (BASE_IDS.includes(t.id)) return baseSource;
    const usesPlcOutput = t.needs.some((n) => /^R[2-9]\d{2}$/.test(n)) && t.id !== 'plc-kv8000-io';
    const usesEstop = t.needs.includes('R3');
    return [baseSource, usesPlcOutput ? byId('plc-kv8000-io').source : '', usesEstop ? byId('estop-safety-relay').source : '', t.source].join('\n');
  };

  for (const t of circuitTemplates) {
    it(`受電 + DC24V 電源（+ 出力を使うなら PLC、電動機の回路なら非常停止）+ ${t.id}: エラー 0 件、警告は相手のないリンクだけ`, () => {
      // 供給エアは土台にない。エア源がないための警告（air-no-supply）は、エアのテンプレートを単独で足したときだけ許す
      const source = withBase(t);
      const { errors, others } = diagnose(source);
      expect(errors.map((d) => `${d.code}: ${d.message}`)).toEqual([]);
      const allowed = new Set(ALLOWED_CODES);
      if (t.needs.includes('SUP')) allowed.add('air-no-supply');
      expect(others.filter((d) => !allowed.has(d.code)).map((d) => `${d.code}: ${d.message}`)).toEqual([]);
      // 相手のないリンクと指摘が一致する（リンクの名前が 1 か所だけのもの）
      const lonely = [...linkNames(source)].filter(([, n]) => n === 1).map(([name]) => name).sort();
      const { warned, spare } = aloneOf(others);
      expect([...warned, ...spare].sort()).toEqual(lonely);
      // 警告になるのは、相手を待つ側（PLC のないセンサーの信号、エア源のない給気）だけ。電源の取り出し口と、PLC の予備の入出力は注意 1 件
      expect(warned).toEqual(t.id === 'sensor-npn-input' ? ['R000'] : t.id === 'solenoid-cylinder' ? ['SUP'] : []);
    });
  }

  it('すべてのテンプレートを 1 つにつなげる: エラー 0 件、警告は「非常停止の状態を PLC の入力へ」の 1 件だけ（電動機は 2 台とも非常停止で切れる）', () => {
    const source = `${circuitTemplates.map((t) => t.source).join('\n')}\n${AIR_STUB}`;
    const { errors, others } = diagnose(source);
    expect(errors.map((d) => `${d.code}: ${d.message}`)).toEqual([]);
    // 非常停止と PLC の両方を入れると、非常停止の状態を PLC の入力へつなぐよう警告が出る（どの入力に入れるかは、使う人が決める。テンプレートの説明にも書いてある）。
    // PLC の出力で動かす電磁弁の電源（P24）は非常停止で切れないので、PLC が出力を入れたままにすると、止めている間も電圧がかかる
    // 電動機 3 台（直入れ 0.75kW・正逆転 0.75kW・スターデルタ 3.7kW）をすべて同時に使うと、主幹 20A を超えることを注意する（主幹を上げるか、工程を設定する）
    expect(others.filter((d) => !ALLOWED_CODES.has(d.code)).map((d) => d.code)).toEqual(['estop-not-to-plc', 'breaker-capacity']);
    expect(others.find((d) => d.code === 'breaker-capacity')!.severity).toBe('info');
    expect(others.find((d) => d.code === 'breaker-capacity')!.message).toContain('ELB1: 下流の負荷をすべて同時に使うと、電流の合計');
    const warnings = others.filter((d) => d.severity === 'warning');
    expect(warnings.map((d) => d.code)).toEqual(['estop-not-to-plc']);
    expect(warnings[0].message).toContain('非常停止 EMG1 を動作させている間も、PLC の出力が ON のままなら SOL1 に電圧がかかったままです');
    // 相手のないリンク: PLC の入出力のうち、センサー・リレー・電磁弁などをつないでいない点。予備なので警告にはならず、注意 1 件にまとまる
    expect(others).toHaveLength(3);
    expect(others.find((d) => d.code === 'link-alone')!.message).toBe(
      '相手のないリンク 11 個: R003〜R007、R202〜R207（電源の取り出し口や、予備の入出力なら、このままでかまいません。つなぐときは、相手の端子にも同じ名前のリンクを付けます）',
    );
    expect(aloneOf(others).spare).toEqual(['R003', 'R004', 'R005', 'R006', 'R007', 'R202', 'R203', 'R204', 'R205', 'R206', 'R207'].sort());
  });

  it('組み合わせると、PLC の入出力（R000・R001・R002・R200・R201）とエア・電源のリンクがつながる', () => {
    const source = `${circuitTemplates.map((t) => t.source).join('\n')}\n${AIR_STUB}`;
    const counts = linkNames(source);
    for (const name of ['R1', 'S1', 'T1', 'E', 'R2', 'S2', 'R3', 'S3', 'T3', 'R4', 'S4', 'P24', 'N24', 'R000', 'R001', 'R002', 'R200', 'R201', 'SUP']) {
      expect(counts.get(name) ?? 0, name).toBeGreaterThanOrEqual(2);
    }
  });
});
