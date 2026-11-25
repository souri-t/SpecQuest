import { createHash } from 'node:crypto';
import type { Question } from '../shared/contracts.js';

const source = [
  '# 注文管理システム — 運用仕様',
  '',
  'SPEC-023 発送完了後、利用者からのキャンセル要求は拒否する。',
  'SPEC-024 発送前のキャンセルでは、引当済みの在庫を戻す。',
  'SPEC-025 在庫が不足しているとき、注文は確定しない。',
  'SPEC-026 返品の申請は、商品到着から14日以内に受け付ける。',
  'SPEC-027 同じ決済通知を複数回受信しても、売上は一度だけ計上する。',
];

export const sampleSetId = 'order-management';
export const sampleSessionId = 'sample-quest';
const samples: Omit<Question, 'id' | 'evidence'>[] = [
  {
    topic: 'キャンセル処理',
    prompt: '発送完了後に利用者からキャンセル要求があった場合、システムはどう動作しますか？',
    choices: ['キャンセルを受け付ける', 'キャンセルを拒否する', '管理者の承認を要求する', '返品処理へ自動的に移行する'],
    correctIndex: 1,
    explanation: '発送完了後のキャンセル要求は拒否します。返品を希望する場合は、別の手続きが必要です。',
    diagram: {
      language: 'mermaid',
      description: '注文の発送が完了したあと、利用者がキャンセルを要求する。',
      source: 'flowchart LR\n  A["発送完了"] --> B["利用者がキャンセルを要求"] --> C["システムの応答は？"]',
    },
  },
  {
    topic: '在庫引当',
    prompt: '発送前に注文がキャンセルされた場合、引当済みの在庫はどうなりますか？',
    choices: ['引当済みのままにする', '在庫を廃棄する', '引当済みの在庫を戻す', '次回の入荷まで保留する'],
    correctIndex: 2,
    explanation: '発送前のキャンセルでは、引当済みの在庫を戻します。',
    diagram: {
      language: 'plantuml',
      description: '発送前に注文がキャンセルされたとき、引当済みの在庫をどう扱うか確認する。',
      source: '@startuml\nleft to right direction\nrectangle "発送前の注文" as Order\nrectangle "キャンセル" as Cancel\nrectangle "引当済みの在庫は？" as Stock\nOrder --> Cancel\nCancel --> Stock\n@enduml',
    },
  },
  {
    topic: '注文確定',
    prompt: '注文数量を満たすだけの在庫がない場合、注文はどうなりますか？',
    choices: ['注文は確定しない', '在庫不足のまま確定する', '在庫分だけ自動で確定する', '在庫の追加を待って自動で確定する'],
    correctIndex: 0,
    explanation: '在庫が不足している場合、注文は確定しません。',
  },
  {
    topic: '返品手続き',
    prompt: '商品が到着してから、返品の申請はいつまで受け付けますか？',
    choices: ['7日以内', '10日以内', '30日以内', '14日以内'],
    correctIndex: 3,
    explanation: '返品の申請は、商品到着から14日以内に受け付けます。',
  },
  {
    topic: '決済通知',
    prompt: '同じ決済通知を2回受信した場合、売上は何回計上されますか？',
    choices: ['計上されない', '1回', '2回', '受信順により異なる'],
    correctIndex: 1,
    explanation: '同じ通知が複数回来ても、売上は一度だけ計上します。',
  },
];

export const sampleQuestions: Question[] = samples.map((question, index) => ({
  ...question,
  id: `sample-${index + 1}`,
  evidence: [{ path: 'docs/order-management.md', kind: 'document', unit: 'line', start: index + 3,
    end: index + 3, quote: source[index + 2], digest: createHash('sha256').update(source.join('\n')).digest('hex') }],
}));
