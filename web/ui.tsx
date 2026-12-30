import type { ReactNode } from 'react';
import { Alert, Chip, SvgIcon } from '@mui/material';
import type { DiscoveryFeedbackType, DiscoveryStatus, EvidenceRef, FeedbackType, FindingKind, ResolutionCause, SourceKind } from '../shared/contracts';

const paths = {
  compass: <><path d="M12 2.5 21.5 12 12 21.5 2.5 12 12 2.5Z" /><path d="m14.9 9.1-1.6 4.2-4.2 1.6 1.6-4.2 4.2-1.6Z" /></>,
  quest: <><circle cx="12" cy="12" r="8.5" /><path d="m15 9-1.5 4.5L9 15l1.5-4.5L15 9Z" /></>,
  git: <><circle cx="6" cy="5" r="2" /><circle cx="6" cy="19" r="2" /><circle cx="18" cy="6" r="2" /><path d="M6 7v10m12-9a7 7 0 0 1-7 7H6" /></>,
  log: <><rect x="5" y="4" width="14" height="16" rx="2" /><path d="M9 9h6m-6 4h6m-6 4h3" /></>,
  chevron: <path d="m9 18 6-6-6-6" />,
  source: <><path d="M13 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9Z" /><path d="M13 3v6h6M8.5 13h7m-7 3h5" /></>,
  light: <><path d="M9 18h6m-5 3h4M9 16c0-2-2.5-2.6-2.5-6a5.5 5.5 0 0 1 11 0c0 3.4-2.5 4-2.5 6" /></>,
  check: <path d="m5 12 4 4L19 6" />,
  plus: <path d="M12 5v14M5 12h14" />,
  refresh: <><path d="M20 11a8 8 0 1 0-2.4 6M20 5v6h-6" /></>,
  folder: <path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />,
  back: <path d="m14 6-6 6 6 6" />,
  arrow: <path d="M5 12h13m-6-6 6 6-6 6" />,
  layers: <><path d="m12 3 9 5-9 5-9-5 9-5Z" /><path d="m3 12 9 5 9-5M3 16l9 5 9-5" /></>,
  settings: <><path d="M5 7h14M5 12h14M5 17h14" /><circle cx="9" cy="7" r="2" /><circle cx="15" cy="12" r="2" /><circle cx="10" cy="17" r="2" /></>,
};

export type IconName = keyof typeof paths;

export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return <SvgIcon aria-hidden="true" sx={{ fontSize: size, flexShrink: 0 }} viewBox="0 0 24 24">
    <g fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">{paths[name]}</g>
  </SvgIcon>;
}

export const feedbackOptions = [
  ['Recognized', '認識と一致している', 'すでに把握していた'],
  ['NewAwareness', '知らなかったが、納得した', '新しく知った仕様として受け入れた'],
  ['RecognitionMismatch', '認識と異なっている', '別の動作や条件だと思っていた'],
  ['Discomfort', '何か違う気がする', 'まだ理由を言葉にできなくても記録できる'],
] as const satisfies readonly [FeedbackType, string, string][];
export const statusLabels: Record<DiscoveryStatus, string> = { Pending: '未調査', Investigating: '調査中', Resolved: '解消済み' };
export const causeLabels = {
  SpecificationError: '仕様書の誤り', Misunderstanding: '開発者の誤認識', MissingSpecification: '仕様の記載漏れ',
  Ambiguity: '仕様の曖昧さ', ImplementationMismatch: '実装の不整合', QuestionError: '問題生成の誤り', Other: 'その他',
} satisfies Record<ResolutionCause, string>;
export const findingLabels: Record<FindingKind, string> = { Documented: '文書上の仕様', Implemented: '実装上の挙動', Discrepancy: '仕様と実装の不一致', Undetermined: '判断材料不足' };
export const findingTypeLabels: Record<DiscoveryFeedbackType, string> = {
  RecognitionMismatch: '認識差異', Discomfort: '違和感', CorrectAnswer: '正解', IncorrectAnswer: '不正解', Discrepancy: '仕様と実装の不一致', Undetermined: '判断材料不足',
};
export const kindLabels: Record<SourceKind, string> = { document: '文書', code: 'コード', config: '設定' };
export const letters = ['A', 'B', 'C', 'D'];

export async function api<T>(path: string, method: 'GET' | 'POST' | 'PUT' | 'PATCH' = 'GET', body?: object, scope?: string): Promise<T> {
  const url = new URL('/api' + path, window.location.origin);
  const project = scope ?? new URLSearchParams(window.location.search).get('project');
  if (project && !url.pathname.startsWith('/api/projects')) url.searchParams.set('project', project);
  const response = await fetch(url, {
    method,
    ...(body instanceof File ? { headers: { 'Content-Type': 'application/octet-stream' }, body } : method === 'GET' ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) }),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || '処理を完了できませんでした。');
  return result as T;
}

export function errorMessage(problem: unknown) {
  return problem instanceof Error ? problem.message : '処理を完了できませんでした。';
}

export function Heading({ title, purpose, children }: { title: string; purpose: string; children?: ReactNode }) {
  return <header className="page-heading">
    <div><p className="page-purpose">{purpose}</p><h1>{title}</h1></div>
    {children}
  </header>;
}

export function ErrorNotice({ message }: { message?: string | null }) {
  return message ? <Alert severity="error" className="error-notice">{message}</Alert> : null;
}

export function Tone({ children, tone = 'blue' }: { children: ReactNode; tone?: 'blue' | 'neutral' | 'amber' | 'green' }) {
  return <Chip size="small" label={children} className={'tone tone-' + tone} />;
}

export function Evidence({ evidence, commit, collapseCode = false }: { evidence: EvidenceRef[]; commit?: string | null; collapseCode?: boolean }) {
  return <div className="evidence-list">
    {evidence.map((ref, i) => <figure className="evidence" key={ref.path + ':' + ref.start + ':' + i}>
      <figcaption><Icon name="source" size={16} /><span>{ref.kind === 'document' ? '文書の記述' : ref.kind === 'code' ? '実装から確認した挙動' : '設定から確認した挙動'}</span>
        {ref.input && <span>{ref.input.kind === 'git' ? ref.input.name : 'ファイル'} · <code>{ref.input.version.slice(0, 10)}</code></span>}
        {ref.revision && <code>{{ before: '変更前', after: '変更後', context: '共通' }[ref.revision.side]} · {ref.revision.commit.slice(0, 10)}</code>}
        <span>{ref.path}</span>
        <span className="location">{ref.unit === 'page' ? 'ページ' : '行'} {ref.start}{ref.end !== ref.start ? '–' + ref.end : ''}</span>
      </figcaption>
      {collapseCode && ref.kind === 'code' ? <details className="citation">
        <summary>ソースコードを確認
          <span className="sr-only">（{ref.path} {ref.start}{ref.unit === 'page' ? 'ページ' : '行目'}）</span>
        </summary>
        <pre><code>{ref.quote}</code></pre>
      </details> : <blockquote>{ref.quote}</blockquote>}
    </figure>)}
    {commit && <div className="source-commit">{evidence.some(ref => ref.revision) ? '比較先' : 'コミット'} <code>{commit}</code></div>}
  </div>;
}

export function dateLabel(value: string) {
  return new Intl.DateTimeFormat('ja-JP', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(value));
}
