import type { CircuitTemplate } from './types';

/**
 * PLC 出力でリレーを駆動する。リレー CR1（オムロン MY2N DC24V、2c）のコイルの + を P24 へ、− を PLC の出力（リンク R200。
 * NPN 出力がコイルの − 側を 0V に落とす）へつなぐ。コイルには、切るときの逆起電力を逃がすダイオード式のサージキラー SK1 を並列に付ける
 * （ダイオードの K（カソード）= コイル + 側）。接点（5-9、1-9 など）は使う回路へつなぐ。
 */
export const relayOutput: CircuitTemplate = {
  id: 'relay-output',
  name: 'リレー出力（PLC 出力でリレーを駆動）',
  description:
    'PLC の NPN 出力（リンク R200）で駆動する DC24V リレーと、コイルのサージキラー（ダイオード）。P24 から電源をもらう。接点は未接続なので、使う回路へつなぐ。',
  keywords: ['リレー', '出力', 'PLC出力', 'コイル', 'サージ', 'サージキラー', 'ダイオード', 'CR', 'MY2N', 'ソケット'],
  category: 'plc',
  needs: ['P24', 'R200'],
  provides: [],
  source: `// PLC 出力でリレーを駆動（コイル + を P24、コイル − を PLC の NPN 出力へ。サージキラーを並列に）
CR1 = omron.my2n.dc24 at 0,0 "リレー"
SK1 = generic.surge-killer.diode at 90,170

wire KIV 0.75sq blue {
  R200: CR1.13 -- <R200>
  P24:  <P24> -- CR1.14
}

// サージキラー（K を + 側、A を − 側）
wire KIV 0.75sq blue {
  P24:  CR1.14 -- SK1.+
  R200: CR1.13 -- SK1.-
}
`,
};
