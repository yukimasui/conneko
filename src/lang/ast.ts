/**
 * 配線言語（.cnk）の構文木。
 *
 * 文は 8 種類:
 * - 機器の宣言      `ELB1 = mitsubishi.nv32-sv.3p(ratedCurrent=20) "コメント"`
 * - 配線            `R1: ELB1.2 -- MC1.1/L1 black 3.5sq`
 * - 電線の既定      `wire KIV 3.5sq black { … }`
 * - シート          `sheet S1 "主回路" { … }`
 * - 端子のコメント  `comment IN1.CN1#1 "PH1 ワーク検出"`
 * - 図面の設定      `title "コンベア制御盤"`、`tubeRoll 100`
 * - 運転の工程      `operation "搬送" 10s off M2, M3`
 * - 動きの期待      `expect "運転と停止" { PB2 => MC1 on … }`
 */
import type { Span } from './lexer';

export interface Text {
  value: string;
  span: Span;
}

/** 端子（機器名.端子ID）か、リンク（<名前>） */
export type Endpoint = { kind: 'terminal'; device: Text; terminal: Text; span: Span } | { kind: 'link'; name: Text; span: Span };

/** 電線の属性（`black`・`3.5sq`・`KIV` のような単語か、`no=R1` のようなキーと値） */
export interface Attr {
  key?: Text;
  value: Text;
  span: Span;
}

export interface ChainStmt {
  type: 'chain';
  /** 線番（1 つならすべての電線に、並びなら並んだ電線の順に付ける） */
  labels: Text[];
  /** `--` で区切った端子の並び（1 つの並びは 1 個以上の端子） */
  groups: { endpoints: Endpoint[]; span: Span }[];
  attrs: Attr[];
  span: Span;
}

export interface DeviceStmt {
  type: 'device';
  id: Text;
  deviceType: Text;
  params: { key: Text; value: Text; quoted: boolean }[];
  note?: Text;
  at?: { x: number; y: number };
  slot?: number;
  /** 装着先（`on PLC1`。ブロックの中に書いた機器は、囲んでいる機器） */
  on?: Text;
  children: DeviceStmt[];
  span: Span;
}

export interface WireBlock {
  type: 'wire';
  attrs: Attr[];
  body: Stmt[];
  span: Span;
}

export interface SheetBlock {
  type: 'sheet';
  id?: Text;
  name?: Text;
  body: Stmt[];
  span: Span;
}

export interface CommentStmt {
  type: 'comment';
  target: Endpoint;
  text: Text;
  span: Span;
}

export interface SettingStmt {
  type: 'setting';
  key: Text;
  value: Text;
  span: Span;
}

/** 運転の工程（図面の settings.operation の 1 つ）。秒と off は省ける */
export interface OperationStmt {
  type: 'operation';
  name: Text;
  /** 工程の時間（`10s` のように書いた語） */
  seconds?: Text;
  /** この工程で止まっている機器 */
  off: Text[];
  span: Span;
}

/** 動きの期待の 1 行（`PB2 +EMG1 => MC1 off, M1 off`） */
export interface ExpectLine {
  /** 操作（`PB2`・`+EMG1`・`COS1=2`。sim と同じ書き方） */
  ops: Text[];
  /** そのあとの状態（名前と、on / off / star / delta） */
  sees: { target: Text; state: Text }[];
  span: Span;
}

/** 動きの期待（図面の settings.expect の 1 つ）。配線チェックが、書いたとおりに動くかを確かめる */
export interface ExpectStmt {
  type: 'expect';
  name: Text;
  lines: ExpectLine[];
  span: Span;
}

export type Stmt = ChainStmt | DeviceStmt | WireBlock | SheetBlock | CommentStmt | SettingStmt | OperationStmt | ExpectStmt;

export interface Program {
  body: Stmt[];
}

/** 図面の設定に書けるキー */
export const SETTING_KEYS = ['title', 'author', 'revision', 'requiredPL', 'tubeRoll'] as const;
