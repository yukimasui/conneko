/**
 * 回路テンプレート: 盤の設計でよく使う決まった回路を、配線言語（.cnk）のソースとして持つ。
 *
 * - 機器には位置（`at x,y`）を付け、電源が上・負荷が下、主回路が左・操作回路が右のように、そのまま図面として読める配置にする。
 *   位置は、テンプレートの左上を原点（0,0 付近）にした相対位置。置くときに全体をずらして使う。
 * - 回路どうしは、名前の決まったリンク（`<R1>` など。同じ名前は導通する）でつなぐ。リンク名は全テンプレートで統一する
 *   （src/templates/index.ts の先頭の表）。
 * - 機器名は普通の接頭辞と番号（`MC1`、`THR1`、`PB1` …）にする。挿入のとき、ぶつかる名前は付け替える。
 */
export type CircuitTemplateCategory = 'power' | 'motor' | 'control' | 'plc' | 'safety' | 'air';

export interface CircuitTemplate {
  /** 一意な ID（例: 'dol-starter'） */
  id: string;
  /** 表示名（例: '直入れ始動（三相モーター）'） */
  name: string;
  /** 何が入っていて、どのリンクでほかの回路とつながるか（1〜2 文） */
  description: string;
  /** 検索用の別名（'じか入れ'、'DOL'、'MC'、'モーター' など） */
  keywords: string[];
  category: CircuitTemplateCategory;
  /** 配線言語（.cnk）のソース。機器には位置 `at x,y` を付ける。ほかの回路とは <R1> などのリンクでつながる */
  source: string;
  /** 外から来ることを期待するリンク名（電源、PLC の入力・出力など） */
  needs: string[];
  /** この回路がほかへ出すリンク名 */
  provides: string[];
  /**
   * 代わりのリンク（needs の名前 → 代わりにつなぐ名前）。ここに書いた名前のリンクが図面に 1 つもないとき、挿入のときに代わりの名前へ付け替える。
   * 電動機の回路は、非常停止の回路（R3/S3/T3・R4/S4）がまだなければ、主幹の二次側（R1/S1/T1）と制御電源（R2/S2）から受電する。
   * 図面にどれか 1 つでもあれば、付け替えない
   */
  fallback?: { links: Record<string, string>; note: string };
  /**
   * PLC 本体のように、入出力点そのもの（R000 など）を用意する側なら true。
   * 挿入するとき、入出力番号のリンクはこの印のないテンプレートだけ、空いている番号へ付け替える。
   */
  ioHost?: boolean;
}
