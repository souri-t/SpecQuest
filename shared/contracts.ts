export const feedbackTypes = ['Recognized', 'NewAwareness', 'RecognitionMismatch', 'Discomfort'] as const;
export type FeedbackType = typeof feedbackTypes[number];
export type DiscoveryFeedbackType = Extract<FeedbackType, 'RecognitionMismatch' | 'Discomfort'> | 'CorrectAnswer' | 'IncorrectAnswer' | 'Discrepancy' | 'Undetermined';

export const statuses = ['Pending', 'Investigating', 'Resolved'] as const;
export type DiscoveryStatus = typeof statuses[number];
export const discoveryPriorities = ['High', 'Medium', 'Low'] as const;
export type DiscoveryPriority = typeof discoveryPriorities[number];
export const causes = ['SpecificationError', 'Misunderstanding', 'MissingSpecification', 'Ambiguity', 'ImplementationMismatch', 'QuestionError', 'Other'] as const;
export type ResolutionCause = typeof causes[number];
export const findingKinds = ['Documented', 'Implemented', 'Discrepancy', 'Undetermined'] as const;
export type FindingKind = typeof findingKinds[number];

export const reasoningLabels = {
  low: '低', medium: '中', high: '高', xhigh: '非常に高い', max: '最大', ultra: 'Ultra',
} as const;
export type ReasoningEffort = keyof typeof reasoningLabels;
const lunaEfforts = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
const fullEfforts = [...lunaEfforts, 'ultra'] as const;
export const analysisModels = {
  'gpt-6-luna': { label: 'GPT-6 Luna', efforts: lunaEfforts },
  'gpt-6.1-terra': { label: 'GPT-6.1 Terra', efforts: fullEfforts },
  'gpt-6.2-sol': { label: 'GPT-6.2 Sol', efforts: fullEfforts },
  'gpt-6.2-astra': { label: 'GPT-6.2 Astra', efforts: fullEfforts },
} as const;
export interface AnalysisSettings {
  model: keyof typeof analysisModels;
  effort: ReasoningEffort;
}
export const defaultAnalysisSettings: AnalysisSettings = { model: 'gpt-6-luna', effort: 'low' };

export type SourceKind = 'document' | 'code' | 'config';
export type SourceUnit = 'line' | 'page';

export type Change = 'added' | 'modified' | 'deleted';
export interface Revision {
  commit: string;
  side: 'before' | 'after' | 'context';
  change?: Change;
}
export interface ProjectSource {
  id: string;
  kind: 'file' | 'git';
  name: string;
  version: string;
  branch?: string;
  pin?: string;
}
export interface EvidenceRef {
  input?: ProjectSource;
  revision?: Revision;
  sourceId?: string;
  path: string;
  kind: SourceKind;
  unit: SourceUnit;
  start: number;
  end: number;
  quote: string;
  digest: string;
}

export interface Finding {
  featureIds?: string[];
  id: string;
  kind: FindingKind;
  title: string;
  detail: string;
  evidence: EvidenceRef[];
}

export const diagramLanguages = ['mermaid', 'plantuml'] as const;
export type DiagramLanguage = typeof diagramLanguages[number];
export interface Diagram {
  language: DiagramLanguage;
  description: string;
  source: string;
}

export interface QuestionDraft {
  featureIds?: string[];
  analysisId: string;
  prompt: string;
  choices: string[];
  correctIndex: number;
  explanation: string;
  evidence: EvidenceRef[];
  diagram?: Diagram;
}

export interface QuestionPrompt {
  id: string;
  topic: string;
  prompt: string;
  choices: string[];
  diagram?: Diagram;
}

export interface Question extends QuestionPrompt {
  featureIds?: string[];
  analysisId?: string;
  correctIndex: number;
  explanation: string;
  evidence: EvidenceRef[];
}

export interface SourceSelection {
  path: string;
  start?: number;
  end?: number;
}

export interface SelectedSource {
  input?: ProjectSource;
  revision?: Revision;
  id: string;
  path: string;
  kind: SourceKind;
  unit: SourceUnit;
  start: number;
  end: number;
  total: number;
  values: string[];
  digest: string;
}

export interface Preview {
  sources: SelectedSource[];
  bytes: number;
}

export interface SourceFile {
  change?: Change;
  path: string;
  kind: SourceKind;
  size: number;
}

export interface SourceTree {
  included: SourceFile[];
  omitted: { path: string; reason: string }[];
}
export interface RepositoryAnalysisScope extends SourceTree {
  testFiles: number;
}
export type AnalysisMode = 'normal' | 'precise';
export interface AnalysisCoverage {
  mode?: AnalysisMode;
  inputs?: ProjectSource[];
  options?: QuestOptions;
  cache?: { reused: number; analyzed: number; skipped?: number };
  title?: string;
  baseCommit?: string;
  files: number;
  testFiles: number;
  excludedFiles: number;
  unreadable: SourceTree['omitted'];
}

export const defaultProjectId = 'default';
export interface Project {
  id: string;
  name: string;
  createdAt: string;
  repositoryCount: number;
  fileCount: number;
}

export interface Repository {
  id: string;
  url: string;
  defaultBranch: string;
  updatedAt: string;
}
export const issueProviders = ['github', 'gitlab', 'gitea'] as const;
export type IssueProvider = typeof issueProviders[number];
export interface IssueConnection {
  provider: IssueProvider;
  apiBase: string;
  projectPath: string;
  tokenEnv: string;
}
export interface IssueSettings {
  connection: IssueConnection | null;
  tokenAvailable: boolean;
}
export interface IssueDraft { title: string; body: string }
export interface IssueLink { number: number; url: string }
export interface DiscoveryIssues {
  targets?: Repository[];
  preferred?: string;
  repository: Repository | null;
  settings: IssueSettings;
  connectionId: string | null;
  link: IssueLink | null;
  linkedToCurrentConnection: boolean;
  pending: boolean;
}
export interface Branch { name: string; commit: string }
export interface Branches { defaultBranch: string; branches: Branch[] }
export interface CommitEntry { commit: string; subject: string }

export interface AnalysisResult {
  findings: Finding[];
  questions: QuestionDraft[];
  omitted?: { findings: number; questions: number };
  coverage?: AnalysisCoverage;
}
export type AnalysisState = 'running' | 'succeeded' | 'failed' | 'cancelled';
export interface AnalysisSummary {
  checkCount?: number;
  baseCommit?: string | null;
  id: string;
  commit: string;
  state: AnalysisState;
  createdAt: string;
  setId: string | null;
}
export interface Analysis extends AnalysisSummary {
  repoId: string | null;
  url: string | null;
  result: AnalysisResult | null;
  error: string | null;
}
export interface ExplorationProgress {
  searches: number;
  filesRead: number;
  lastAction?: 'list_files' | 'search_text' | 'read_file';
  lastPath?: string;
}
export interface AnalysisProgress {
  stage: 'exploring' | 'extracting' | 'combining' | 'generating' | 'reviewing' | 'retrying';
  exploration?: ExplorationProgress;
  extraction?: {
    total: number;
    toAnalyze: number;
    analyzed: number;
    reused: number;
    estimatedRemainingMs?: number;
  };
}
export interface AnalysisRegistration extends Pick<Analysis, 'id' | 'repoId' | 'state' | 'setId' | 'error'> {
  progress?: AnalysisProgress;
  elapsedMs?: number;
  cancelling?: boolean;
  registeredCount: number;
  pendingRegistration: boolean;
}
export interface AnalysisJob { id: string; state: AnalysisState }

export type QuestOrigin = { kind: 'project'; name: string; inputs: ProjectSource[]; commit: null } | { kind: 'sample'; name: string; commit: null } |
  { kind: 'git'; baseCommit?: string; name: string; commit: string; url: string; repoId: string };

export interface QuestSet {
  id: string;
  title: string;
  origin: QuestOrigin;
  count: number;
  activeSession: string | null;
  completedSession: string | null;
}

export interface Reflection {
  questionId: string;
  prompt: string;
  type: FeedbackType;
  comment: string;
}

interface SessionProgress {
  id: string;
  setId: string;
  title: string;
  origin: QuestOrigin;
  position: number;
  total: number;
  discoveries: number;
  skipped: number;
  reflections: Reflection[];
}
export type Session = SessionProgress & (
  { complete: true; question: null; selected: null } |
  { complete: false; question: QuestionPrompt; selected: null } |
  { complete: false; question: Question; selected: number }
);
export interface SessionReference { id: string }
export interface QuestSetReference { setId: string }

export interface Discovery {
  id: string;
  sessionId: string | null;
  setId?: string | null;
  issueKey?: string | null;
  issueNumber?: number | null;
  checkId?: string | null;
  questionId: string;
  type: DiscoveryFeedbackType;
  feedbackType: FeedbackType | null;
  status: DiscoveryStatus;
  priority: DiscoveryPriority | null;
  cause: ResolutionCause | null;
  resolutionNote: string;
  createdAt: string;
  updatedAt: string;
  recognition: string;
  detail: string;
  userEvidence: string;
  selected: number | null;
  title: string;
  origin: QuestOrigin;
  question: Question;
}

export type Navigate = (path: string, replace?: boolean) => void;

export interface SourceChoice { id: string; branch?: string; pin?: string }
export interface SourceSet { id: string; name: string; choices: SourceChoice[] }
export interface FileVersion { version: string; name: string; saved: string }
export const levels = ['入門', '標準', '上級', '混合'] as const;
export const angles = ['正常系','異常系','境界値','権限','状態遷移','データ整合性','API仕様','同時操作'] as const;
export interface QuestOptions {
  features?: Pick<Feature,"id"|"name"|"category">[];
  count: number;
  level: typeof levels[number];
  angles: string[];
  note: string;
  refresh: boolean;
  quick?: boolean;
}
export const defaultOptions: QuestOptions = { count: 5, level: '標準', angles: [], note: '', refresh: false };

export interface CachePreview {
  skipped?: number;
  reused: number;
  analyzed: number;
  files: number;
  missing: number;
  unreadable: number;
}

export interface FeatureFact {
  key: string;
  spec: string;
  evidence: EvidenceRef;
}
export interface Feature {
  id: string;
  category: string;
  name: string;
  description: string;
  related: string[];
  facts: FeatureFact[];
  excluded: boolean;
  status: '新規' | '変更' | '変更なし' | '削除候補' | '要確認' | '手動';
}
export interface FeatureView extends Feature {
  answers: number;
  correct: number;
  discoveries: { id: string; title: string }[];
}
export interface FeatureSourceScope {
  input: ProjectSource;
  selected: { path: string; kind: SourceKind }[];
  omittedCount: number;
  omitted: SourceTree['omitted'];
}
export interface FeatureMapData {
  revision: number;
  items: FeatureView[];
  auto: boolean;
  stale: boolean;
  updated?: string;
  progress?: string;
  error?: string;
  inputs: ProjectSource[];
  cache?: { analyzed: number; reused: number; unreadable: number };
  scope?: FeatureSourceScope[];
}

export interface LiveSummary {
  id: string;
  title: string;
  status: 'active' | 'paused' | 'ended';
  answered: number;
  correct: number;
  discoveries: number;
  goal: number;
  updated: string;
}
export interface LiveHistory {
  question: Question;
  selected: number | null;
  feedback?: FeedbackType;
  discoveryId?: string;
}
export interface LiveMessage {
  question: string;
  answer: string;
  evidence: EvidenceRef[];
  discoveryId?: string;
}
export interface LiveView extends LiveSummary {
  revision: number;
  inputs: ProjectSource[];
  options: QuestOptions;
  prefetch: boolean;
  ready: boolean;
  current?: QuestionPrompt;
  history: LiveHistory[];
  messages: LiveMessage[];
  error?: string;
  notice?: string;
  changed: boolean;
  job?: { kind: 'next' | 'chat' | 'prefetch'; progress?: AnalysisProgress; started: number };
}
