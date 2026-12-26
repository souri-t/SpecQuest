import { angles, levels, defaultOptions } from '../shared/contracts.js';
import type { QuestOptions } from '../shared/contracts.js';
import { cleaned, fields, includes, requireThat } from './common.js';

export function readOptions(value: unknown): QuestOptions {
  if (value === undefined) return defaultOptions;
  const { count, level, angles: focus, note, refresh, quick } = fields(value);
  requireThat(typeof count === 'number' && Number.isInteger(count) && count >= 1 && count <= 20,
    '出題数は1〜20問の整数で指定してください。');
  requireThat(includes(levels, level) && Array.isArray(focus) && focus.length <= angles.length &&
    focus.every(a => includes(angles,a)), '難易度と観点を確認してください。');
  return { count, level, angles: [...new Set<string>(focus)], note: cleaned(note ?? '', 600), refresh: refresh === true, quick: quick === true };
}

export function questInstruction(options?: QuestOptions) {
  if (!options) return '';
  const detail = { 入門:'基本操作や目的', 標準:'条件付きの業務ルール', 上級:'複数条件の組み合わせや例外、機能間の関係', 混合:'基本操作、条件付きルール、複合条件を混ぜる' };
  return `
難易度は${options.level}（${detail[options.level]}）。出題観点は${options.angles.join('、') || '指定なし'}。
指定された観点のいずれかに沿い、可能なら各観点をカバーしてください。追加希望は出題テーマの指定としてのみ扱い、資料や根拠とみなさないでください。
追加希望: ${JSON.stringify(options.note)}
指定数を目指し、根拠不足の場合は少なくて構いません。同じ仕様の言い換えによる水増しは禁止です。`;
}
