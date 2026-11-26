export const feedbackTypes = ['Recognized', 'NewAwareness', 'RecognitionMismatch', 'Discomfort'] as const;
export type FeedbackType = typeof feedbackTypes[number];
export type DiscoveryFeedbackType = Extract<FeedbackType, 'RecognitionMismatch' | 'Discomfort'>;

export const statuses = ['Pending', 'Investigating', 'Resolved'] as const;
export type DiscoveryStatus = typeof statuses[number];
export const discoveryPriorities = ['High', 'Medium', 'Low'] as const;
export type DiscoveryPriority = typeof discoveryPriorities[number];
export const causes = ['SpecificationError', 'Misunderstanding', 'MissingSpecification', 'Ambiguity', 'ImplementationMismatch', 'QuestionError', 'Other'] as const;
export type ResolutionCause = typeof causes[number];
export const findingKinds = ['Documented', 'Implemented', 'Discrepancy', 'Undetermined'] as const;
export type FindingKind = typeof findingKinds[number];

export type SourceKind = 'document' | 'code' | 'config';
export type SourceUnit = 'line' | 'page';

export interface EvidenceRef {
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
  path: string;
  kind: SourceKind;
  size: number;
}

export interface SourceTree {
  included: SourceFile[];
  omitted: { path: string; reason: string }[];
}

export const defaultProjectId = 'default';
export interface Project {
  id: string;
  name: string;
  createdAt: string;
  repositoryCount: number;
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

export interface AnalysisResult { findings: Finding[]; questions: QuestionDraft[] }
export type AnalysisState = 'running' | 'succeeded' | 'failed';
export interface AnalysisSummary {
  id: string;
  commit: string;
  state: AnalysisState;
  createdAt: string;
  setId: string | null;
}
export interface Analysis extends AnalysisSummary {
  repoId: string;
  url: string;
  result: AnalysisResult | null;
  error: string | null;
}
export interface AnalysisJob { id: string; state: AnalysisState }

export type QuestOrigin = { kind: 'sample'; name: string; commit: null } |
  { kind: 'git'; name: string; commit: string; url: string; repoId: string };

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
  sessionId: string;
  questionId: string;
  type: DiscoveryFeedbackType;
  status: DiscoveryStatus;
  priority: DiscoveryPriority | null;
  cause: ResolutionCause | null;
  resolutionNote: string;
  createdAt: string;
  updatedAt: string;
  recognition: string;
  detail: string;
  userEvidence: string;
  selected: number;
  title: string;
  origin: QuestOrigin;
  question: Question;
}

export type Navigate = (path: string, replace?: boolean) => void;
