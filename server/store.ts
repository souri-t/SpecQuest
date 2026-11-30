import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { requireThat, missing, cleaned, fields, includes } from './common.js';
import { sampleSetId, sampleSessionId, sampleQuestions } from './sample.js';
import { readDiagram } from './diagram.js';
import { feedbackTypes, statuses, discoveryPriorities, causes, defaultAnalysisSettings, defaultProjectId } from '../shared/contracts.js';
import type {
  Analysis, AnalysisCoverage, AnalysisJob, AnalysisRegistration, AnalysisResult, AnalysisSettings, AnalysisState, AnalysisSummary, Discovery, FeedbackType,
  Diagram, IssueConnection, Project, Question, QuestOrigin, QuestSet, Reflection, Repository, SelectedSource, Session, SessionReference,
} from '../shared/contracts.js';

const now = () => new Date().toISOString();
const parse = <T>(data: string): T => JSON.parse(data) as T;

interface AnalysisInput {
  repoId: string;
  commitSha: string;
  sources: string;
  settings: string | null;
  coverage: string | null;
  state: AnalysisState;
}
type AnalysisRow = Omit<Analysis, 'commit' | 'result'> & { commitSha: string; result: string | null };
type SetRow = Omit<QuestSet, 'origin' | 'count'> & { origin: string; questions: string };
type SessionRow = { setId: string; title: string; position: number; complete: number; origin: string; questions: string };
type DiscoveryRow = Omit<Discovery, 'origin' | 'question'> & { origin: string; questions: string };
type FeedbackRow = { type: FeedbackType; recognition: string; detail: string; evidence: string };
const repositoryColumns = `(
  id TEXT PRIMARY KEY, projectId TEXT NOT NULL REFERENCES projects(id),
  url TEXT NOT NULL, defaultBranch TEXT NOT NULL, updatedAt TEXT NOT NULL,
  UNIQUE (projectId, url)
)`;
const projectSelect = `SELECT projects.*, (SELECT count(*) FROM repositories
  WHERE repositories.projectId = projects.id) AS repositoryCount FROM projects`;
const discoveryPriorityColumn = "priority TEXT CHECK (priority IN ('High', 'Medium', 'Low'))";
const defaultSourceExclusions = ['.gitignore', 'package-lock.json', '*.log', 'docs/internal.md', 'src/generated/'];

export class Store {
  readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE UNIQUE, createdAt TEXT NOT NULL
      );
    `);
    this.db.prepare('INSERT OR IGNORE INTO projects VALUES (?, ?, ?)').run(defaultProjectId, '既定プロジェクト', now());
    this.migrateProjects();
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS repositories ${repositoryColumns};
      CREATE TABLE IF NOT EXISTS analyses (
        id TEXT PRIMARY KEY, repoId TEXT NOT NULL REFERENCES repositories(id), commitSha TEXT NOT NULL,
        fingerprint TEXT NOT NULL, state TEXT NOT NULL, sources TEXT NOT NULL, result TEXT, error TEXT,
        createdAt TEXT NOT NULL, settings TEXT, coverage TEXT
      );
      CREATE INDEX IF NOT EXISTS analyses_source ON analyses(repoId, fingerprint, state);
      CREATE TABLE IF NOT EXISTS quest_sets (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, origin TEXT NOT NULL, questions TEXT NOT NULL,
        analysisId TEXT UNIQUE REFERENCES analyses(id), createdAt TEXT NOT NULL,
        projectId TEXT NOT NULL REFERENCES projects(id)
      );
      CREATE INDEX IF NOT EXISTS sets_project ON quest_sets(projectId, createdAt);
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY, setId TEXT NOT NULL REFERENCES quest_sets(id), position INTEGER NOT NULL DEFAULT 0,
        complete INTEGER NOT NULL DEFAULT 0, startedAt TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS active_session ON sessions(setId) WHERE complete = 0;
      CREATE TABLE IF NOT EXISTS responses (
        sessionId TEXT NOT NULL REFERENCES sessions(id), questionId TEXT NOT NULL, selected INTEGER NOT NULL,
        PRIMARY KEY (sessionId, questionId)
      );
      CREATE TABLE IF NOT EXISTS feedback (
        sessionId TEXT NOT NULL, questionId TEXT NOT NULL, type TEXT NOT NULL,
        recognition TEXT NOT NULL, detail TEXT NOT NULL, evidence TEXT NOT NULL,
        PRIMARY KEY (sessionId, questionId),
        FOREIGN KEY (sessionId, questionId) REFERENCES responses(sessionId, questionId)
      );
      CREATE TABLE IF NOT EXISTS discoveries (
        id TEXT PRIMARY KEY, sessionId TEXT NOT NULL, questionId TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'Pending', cause TEXT, resolutionNote TEXT NOT NULL DEFAULT '',
        createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL, ${discoveryPriorityColumn},
        UNIQUE (sessionId, questionId),
        FOREIGN KEY (sessionId, questionId) REFERENCES feedback(sessionId, questionId)
      );
      CREATE TABLE IF NOT EXISTS issue_connections (
        repoId TEXT PRIMARY KEY REFERENCES repositories(id), config TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS project_source_exclusions (
        projectId TEXT PRIMARY KEY REFERENCES projects(id), rules TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS issue_publications (
        id TEXT PRIMARY KEY, discoveryId TEXT NOT NULL REFERENCES discoveries(id), connectionId TEXT NOT NULL,
        payloadHash TEXT NOT NULL, targetNumber INTEGER, number INTEGER, url TEXT,
        abandoned INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS issue_publications_discovery ON issue_publications(discoveryId);
      CREATE UNIQUE INDEX IF NOT EXISTS issue_publications_pending ON issue_publications(discoveryId)
        WHERE url IS NULL AND abandoned = 0;
    `);
    this.db.prepare("UPDATE analyses SET state = 'failed', error = ? WHERE state = 'running'")
      .run('起動し直したため、前回の解析は中断されました。');
    this.transaction(() => {
      this.migrateSourceExclusions();
      if (!this.db.prepare('PRAGMA table_info(analyses)').all().some(({ name }) => name === 'settings')) {
        this.db.exec('ALTER TABLE analyses ADD COLUMN settings TEXT');
      }
      if (!this.db.prepare('PRAGMA table_info(analyses)').all().some(({ name }) => name === 'coverage')) {
        this.db.exec('ALTER TABLE analyses ADD COLUMN coverage TEXT');
      }
      if (!this.db.prepare('PRAGMA table_info(discoveries)').all().some(({ name }) => name === 'priority')) {
        this.db.exec(`ALTER TABLE discoveries ADD COLUMN ${discoveryPriorityColumn}`);
      }
      const seeded = this.db.prepare(`INSERT OR IGNORE INTO quest_sets
        (id, title, origin, questions, analysisId, createdAt, projectId) VALUES (?, ?, ?, ?, null, ?, ?)`)
        .run(sampleSetId, '注文管理システム', JSON.stringify({ kind: 'sample', name: '注文管理サンプル', commit: null }),
          JSON.stringify(sampleQuestions), now(), defaultProjectId);
      if (seeded.changes) this.db.prepare('INSERT INTO sessions (id, setId, startedAt) VALUES (?, ?, ?)')
        .run(sampleSessionId, sampleSetId, now());
      else this.addSampleDiagrams();
      this.backfillIncorrectAnswers();
    });
  }

  private backfillIncorrectAnswers() {
    const missing = this.db.prepare(`SELECT feedback.sessionId, feedback.questionId, sessions.startedAt
      FROM feedback JOIN responses USING (sessionId, questionId)
      JOIN sessions ON sessions.id = feedback.sessionId JOIN quest_sets ON quest_sets.id = sessions.setId
      JOIN json_each(quest_sets.questions) AS question ON json_extract(question.value, '$.id') = feedback.questionId
      LEFT JOIN discoveries USING (sessionId, questionId)
      WHERE discoveries.id IS NULL AND responses.selected <> json_extract(question.value, '$.correctIndex')`)
      .all() as unknown as { sessionId: string; questionId: string; startedAt: string }[];
    for (const { sessionId, questionId, startedAt } of missing) this.addDiscovery(sessionId, questionId, startedAt);
  }

  private addSampleDiagrams() {
    const row = this.db.prepare('SELECT questions FROM quest_sets WHERE id = ?').get(sampleSetId);
    if (typeof row?.questions !== 'string') return;
    const questions = parse<Question[]>(row.questions);
    let changed = false;
    for (const question of questions) {
      const sample = sampleQuestions.find(({ id, prompt }) => id === question.id && prompt === question.prompt);
      if (!question.diagram && sample?.diagram) {
        question.diagram = sample.diagram;
        changed = true;
      }
    }
    if (changed) this.db.prepare('UPDATE quest_sets SET questions = ? WHERE id = ?').run(JSON.stringify(questions), sampleSetId);
  }

  private migrateProjects() {
    const repositories = this.db.prepare('PRAGMA table_info(repositories)').all();
    const questSets = this.db.prepare('PRAGMA table_info(quest_sets)').all();
    const legacyRepositories = repositories.length > 0 && !repositories.some(({ name }) => name === 'projectId');
    const legacySets = questSets.length > 0 && !questSets.some(({ name }) => name === 'projectId');
    if (!legacyRepositories && !legacySets) return;

    this.db.exec('PRAGMA foreign_keys = OFF');
    try {
      this.transaction(() => {
        if (legacyRepositories) {
          this.db.exec(`CREATE TABLE repositories_with_projects ${repositoryColumns};`);
          this.db.prepare(`INSERT INTO repositories_with_projects (id, projectId, url, defaultBranch, updatedAt)
            SELECT id, ?, url, defaultBranch, updatedAt FROM repositories`).run(defaultProjectId);
          this.db.exec('DROP TABLE repositories; ALTER TABLE repositories_with_projects RENAME TO repositories;');
        }
        if (legacySets) {
          this.db.exec(`ALTER TABLE quest_sets ADD COLUMN projectId TEXT NOT NULL DEFAULT '${defaultProjectId}' REFERENCES projects(id);`);
        }
        if (this.db.prepare('PRAGMA foreign_key_check').get()) throw new Error('Project migration violated foreign keys');
      });
    } finally {
      this.db.exec('PRAGMA foreign_keys = ON');
    }
  }

  private migrateSourceExclusions() {
    if (!this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'source_exclusions'").get()) return;
    const rows = this.db.prepare(`SELECT repositories.projectId, source_exclusions.rules FROM source_exclusions
      JOIN repositories ON repositories.id = source_exclusions.repoId
      WHERE NOT EXISTS (SELECT 1 FROM project_source_exclusions WHERE projectId = repositories.projectId)
      ORDER BY repositories.id`).all() as { projectId: string; rules: string }[];
    const projects = new Map<string, Set<string>>();
    for (const { projectId, rules } of rows) {
      const merged = projects.get(projectId) ?? new Set<string>();
      for (const rule of parse<string[]>(rules)) merged.add(rule);
      projects.set(projectId, merged);
    }
    for (const [projectId, rules] of projects) this.saveSourceExclusions(projectId, [...rules]);
  }

  transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  projects(): Project[] {
    return this.db.prepare(`${projectSelect} ORDER BY (projects.id = ?) DESC, projects.name, projects.id`).all(defaultProjectId) as unknown as Project[];
  }

  project(id: unknown): Project {
    requireThat(typeof id === 'string', 'プロジェクトの指定が正しくありません。');
    const row = this.db.prepare(`${projectSelect} WHERE projects.id = ?`).get(id) as Project | undefined;
    if (!row) throw missing('プロジェクトが見つかりません。');
    return row;
  }

  saveProject(rawInput: unknown, id?: string): Project {
    const name = cleaned(fields(rawInput).name, 80);
    requireThat(name, 'プロジェクト名を入力してください。');
    return this.transaction(() => {
      requireThat(!this.db.prepare('SELECT id FROM projects WHERE name = ? AND id <> ?').get(name, id ?? ''),
        'そのプロジェクト名はすでに使われています。', 409);
      if (id) {
        const result = this.db.prepare('UPDATE projects SET name = ? WHERE id = ?').run(name, id);
        if (!result.changes) throw missing('プロジェクトが見つかりません。');
        return this.project(id);
      }
      const nextId = randomUUID();
      this.db.prepare('INSERT INTO projects VALUES (?, ?, ?)').run(nextId, name, now());
      return this.project(nextId);
    });
  }

  repositories(projectId: string): Repository[] {
    return this.db.prepare('SELECT id, url, defaultBranch, updatedAt FROM repositories WHERE projectId = ? ORDER BY updatedAt DESC')
      .all(projectId) as unknown as Repository[];
  }

  repository(id: string, projectId: string): Repository {
    const row = this.db.prepare('SELECT id, url, defaultBranch, updatedAt FROM repositories WHERE id = ? AND projectId = ?')
      .get(id, projectId) as Repository | undefined;
    if (!row) throw missing('リポジトリが見つかりません。');
    return row;
  }

  repositoryByUrl(url: string, projectId: string) {
    return this.db.prepare('SELECT id FROM repositories WHERE projectId = ? AND url = ?').get(projectId, url) as { id: string } | undefined;
  }

  saveRepository(repo: Pick<Repository, 'id' | 'url'>, defaultBranch: string, projectId: string) {
    this.db.prepare(`INSERT INTO repositories (id, projectId, url, defaultBranch, updatedAt) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET defaultBranch = excluded.defaultBranch, updatedAt = excluded.updatedAt`)
      .run(repo.id, projectId, repo.url, defaultBranch, now());
    return this.repository(repo.id, projectId);
  }

  sourceExclusions(projectId: string): string[] {
    const row = this.db.prepare('SELECT rules FROM project_source_exclusions WHERE projectId = ?').get(projectId);
    return typeof row?.rules === 'string' ? parse<string[]>(row.rules) : [...defaultSourceExclusions];
  }

  saveSourceExclusions(projectId: string, rules: string[]) {
    this.db.prepare(`INSERT INTO project_source_exclusions (projectId, rules) VALUES (?, ?)
      ON CONFLICT(projectId) DO UPDATE SET rules = excluded.rules`).run(projectId, JSON.stringify(rules));
  }

  issueConnection(repoId: string): IssueConnection | null {
    const row = this.db.prepare('SELECT config FROM issue_connections WHERE repoId = ?').get(repoId);
    return typeof row?.config === 'string' ? parse<IssueConnection>(row.config) : null;
  }

  saveIssueConnection(repoId: string, connection: IssueConnection | null) {
    if (!connection) {
      this.db.prepare('DELETE FROM issue_connections WHERE repoId = ?').run(repoId);
      return;
    }
    this.db.prepare(`INSERT INTO issue_connections (repoId, config) VALUES (?, ?)
      ON CONFLICT(repoId) DO UPDATE SET config = excluded.config`).run(repoId, JSON.stringify(connection));
  }

  findAnalysis(repoId: string, fingerprint: string, requireQuestions = false): AnalysisJob | undefined {
    return this.db.prepare(`SELECT id, state FROM analyses WHERE repoId = ? AND fingerprint = ?
      AND (state = 'running' OR (state = 'succeeded' AND (? = 0 OR json_array_length(result, '$.questions') > 0)))
      ORDER BY createdAt DESC LIMIT 1`).get(repoId, fingerprint, Number(requireQuestions)) as AnalysisJob | undefined;
  }

  createAnalysis(id: string, repoId: string, commit: string, fingerprint: string, sources: SelectedSource[], settings = defaultAnalysisSettings, coverage?: AnalysisCoverage) {
    this.db.prepare(`INSERT INTO analyses (id, repoId, commitSha, fingerprint, state, sources, createdAt, settings, coverage)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, repoId, commit, fingerprint, 'running', JSON.stringify(sources), now(), JSON.stringify(settings), coverage ? JSON.stringify(coverage) : null);
  }

  finishAnalysis(id: string, result: AnalysisResult | null, error?: string) {
    this.db.prepare('UPDATE analyses SET state = ?, result = ?, error = ? WHERE id = ?')
      .run(error ? 'failed' : 'succeeded', result ? JSON.stringify(result) : null, error ?? null, id);
  }

  finishAndRegisterAnalysis(id: string, projectId: string, result: AnalysisResult) {
    this.transaction(() => {
      this.finishAnalysis(id, result);
      this.registerCompletedAnalysis(id, projectId);
    });
  }

  analysisRegistration(id: string, projectId: string): AnalysisRegistration {
    const row = this.db.prepare(`SELECT analyses.id, analyses.repoId, state, error, quest_sets.id AS setId,
      COALESCE(json_array_length(quest_sets.questions), 0) AS registeredCount,
      (state = 'succeeded' AND quest_sets.id IS NULL AND COALESCE(json_array_length(result, '$.questions'), 0) > 0) AS pendingRegistration
      FROM analyses JOIN repositories ON repositories.id = analyses.repoId
      LEFT JOIN quest_sets ON quest_sets.analysisId = analyses.id WHERE analyses.id = ? AND repositories.projectId = ?`)
      .get(id, projectId) as (Omit<AnalysisRegistration, 'pendingRegistration'> & { pendingRegistration: number }) | undefined;
    if (!row) throw missing('解析結果が見つかりません。');
    return { ...row, pendingRegistration: Boolean(row.pendingRegistration) };
  }

  registerExistingAnalysis(id: string, projectId: string): AnalysisRegistration {
    return this.transaction(() => {
      this.registerCompletedAnalysis(id, projectId);
      return this.analysisRegistration(id, projectId);
    });
  }

  private registerCompletedAnalysis(id: string, projectId: string) {
    const analysis = this.analysis(id, projectId);
    if (analysis.setId || analysis.state !== 'succeeded' || !analysis.result?.questions.length) return;
    const title = Array.from(repositoryName(analysis.url)).slice(0, 85).join('') + ' · ' + analysis.commit.slice(0, 10);
    this.insertQuestSet(analysis, projectId, title, analysis.result.questions);
  }

  listAnalyses(repoId: string): AnalysisSummary[] {
    return this.db.prepare(`SELECT analyses.id, commitSha as "commit", state, analyses.createdAt,
      quest_sets.id as setId FROM analyses LEFT JOIN quest_sets ON quest_sets.analysisId = analyses.id
      WHERE repoId = ? ORDER BY analyses.createdAt DESC LIMIT 30`).all(repoId) as unknown as AnalysisSummary[];
  }

  analysis(id: string, projectId: string): Analysis {
    const row = this.db.prepare(`SELECT analyses.id, repoId, commitSha, state, result, error, analyses.createdAt, repositories.url, quest_sets.id AS setId
      FROM analyses JOIN repositories ON repositories.id = analyses.repoId
      LEFT JOIN quest_sets ON quest_sets.analysisId = analyses.id WHERE analyses.id = ? AND repositories.projectId = ?`)
      .get(id, projectId) as AnalysisRow | undefined;
    if (!row) throw missing('解析結果が見つかりません。');
    return { id: row.id, state: row.state, commit: row.commitSha, repoId: row.repoId, url: row.url,
      createdAt: row.createdAt, result: row.result ? parse<AnalysisResult>(row.result) : null, setId: row.setId, error: row.error };
  }

  analysisInput(id: string, projectId: string) {
    const row = this.db.prepare(`SELECT repoId, commitSha, sources, state, settings, coverage FROM analyses
      JOIN repositories ON repositories.id = analyses.repoId WHERE analyses.id = ? AND repositories.projectId = ?`)
      .get(id, projectId) as AnalysisInput | undefined;
    if (!row) throw missing('解析結果が見つかりません。');
    return { ...row, sources: parse<SelectedSource[]>(row.sources),
      settings: row.settings ? parse<AnalysisSettings>(row.settings) : defaultAnalysisSettings,
      coverage: row.coverage ? parse<AnalysisCoverage>(row.coverage) : undefined };
  }

  approve(id: string, rawInput: unknown, projectId: string) {
    const input = fields(rawInput);
    const title = cleaned(input.title, 100);
    const indexes = input.indexes;
    requireThat(title && Array.isArray(indexes) && indexes.length > 0 && indexes.length <= 5 &&
      new Set(indexes).size === indexes.length, 'セット名を入力し、出題する問題を選択してください。');
    return this.transaction(() => {
      const analysis = this.analysis(id, projectId);
      if (analysis.setId) return { setId: analysis.setId };
      const result = analysis.result;
      requireThat(analysis.state === 'succeeded' && result && indexes.every((index: unknown): index is number =>
        typeof index === 'number' && Number.isInteger(index) && index >= 0 && index < result.questions.length),
      '承認できる出題案を選択してください。');
      const overrides = this.diagramOverrides(input.diagrams, indexes);
      const drafts = result.questions.map((question, index) => overrides.has(index)
        ? { ...question, diagram: overrides.get(index) }
        : question);
      const setId = this.insertQuestSet(analysis, projectId, title, [...indexes].sort((a, b) => a - b).map((index) => drafts[index]));
      if (overrides.size) this.db.prepare('UPDATE analyses SET result = ? WHERE id = ?')
        .run(JSON.stringify({ ...result, questions: drafts }), id);
      return { setId };
    });
  }

  private insertQuestSet(analysis: Analysis, projectId: string, title: string, drafts: AnalysisResult['questions']) {
    const origin: QuestOrigin = { kind: 'git', name: repositoryName(analysis.url), url: analysis.url,
      commit: analysis.commit, repoId: analysis.repoId };
    const questions: Question[] = drafts.map((draft) => ({
      ...draft, id: randomUUID(), topic: analysis.result?.findings.find(({ id }) => id === draft.analysisId)?.title ?? title,
    }));
    const setId = randomUUID();
    this.db.prepare(`INSERT INTO quest_sets
      (id, title, origin, questions, analysisId, createdAt, projectId) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(setId, title, JSON.stringify(origin), JSON.stringify(questions), analysis.id, now(), projectId);
    return setId;
  }

  private diagramOverrides(input: unknown, indexes: number[]) {
    const overrides = new Map<number, Diagram | undefined>();
    if (input === undefined) return overrides;
    requireThat(Array.isArray(input) && input.length <= indexes.length, '出題する問題の図を指定してください。');
    for (const item of input as unknown[]) {
      const { index, diagram } = fields(item);
      requireThat(typeof index === 'number' && indexes.includes(index) && !overrides.has(index) && diagram !== undefined,
        '出題する問題の図を重複なく指定してください。');
      overrides.set(index, readDiagram(diagram));
    }
    return overrides;
  }

  sets(projectId: string): QuestSet[] {
    const rows = this.db.prepare(`SELECT quest_sets.id, title, origin, questions, sessions.id AS activeSession,
      (SELECT id FROM sessions AS finished WHERE finished.setId = quest_sets.id AND finished.complete = 1
        ORDER BY finished.startedAt DESC LIMIT 1) AS completedSession
      FROM quest_sets LEFT JOIN sessions ON sessions.setId = quest_sets.id AND sessions.complete = 0
      WHERE quest_sets.projectId = ? ORDER BY quest_sets.createdAt DESC`).all(projectId) as unknown as SetRow[];
    return rows.map(({ id, title, origin, questions, activeSession, completedSession }) =>
      ({ id, title, origin: parse<QuestOrigin>(origin), count: parse<Question[]>(questions).length, activeSession, completedSession }));
  }

  start(setId: string, projectId: string): SessionReference {
    return this.transaction(() => {
      requireThat(this.db.prepare('SELECT id FROM quest_sets WHERE id = ? AND projectId = ?').get(setId, projectId),
        'Questが見つかりません。', 404);
      const current = this.db.prepare('SELECT id FROM sessions WHERE setId = ? AND complete = 0')
        .get(setId) as SessionReference | undefined;
      if (current) return current;
      const id = randomUUID();
      this.db.prepare('INSERT INTO sessions (id, setId, startedAt) VALUES (?, ?, ?)').run(id, setId, now());
      return { id };
    });
  }

  session(id: string, projectId: string): Session {
    const { row, questions, origin } = this.sessionData(id, projectId);
    const question = questions[row.position];
    const count = this.db.prepare('SELECT COUNT(*) AS total FROM discoveries WHERE sessionId = ?').get(id)?.total;
    const feedback = this.db.prepare('SELECT questionId, type, detail FROM feedback WHERE sessionId = ?')
      .all(id) as unknown as { questionId: string; type: FeedbackType; detail: string }[];
    const comments = new Map(feedback.filter(({ detail }) => detail !== '').map((item) => [item.questionId, item]));
    const reflections: Reflection[] = questions.flatMap(({ id: questionId, prompt }) => {
      const item = comments.get(questionId);
      return item ? [{ questionId, prompt, type: item.type, comment: item.detail }] : [];
    });
    const progress = { id, setId: row.setId, title: row.title, origin, position: row.position, total: questions.length,
      discoveries: Number(count ?? 0), skipped: Math.max(0, row.position - feedback.length), reflections };
    if (row.complete || !question) return { ...progress, complete: true, question: null, selected: null };
    const response = this.response(id, question.id);
    if (response) return { ...progress, complete: false, question, selected: response.selected };
    const { id: questionId, prompt, choices, topic, diagram } = question;
    return { ...progress, complete: false, question: { id: questionId, prompt, choices, topic, diagram }, selected: null };
  }

  private sessionData(id: string, projectId: string) {
    const row = this.db.prepare(`SELECT sessions.*, quest_sets.title, quest_sets.origin, quest_sets.questions
      FROM sessions JOIN quest_sets ON quest_sets.id = sessions.setId WHERE sessions.id = ? AND quest_sets.projectId = ?`)
      .get(id, projectId) as SessionRow | undefined;
    if (!row) throw missing('回答セッションが見つかりません。');
    return { row, origin: parse<QuestOrigin>(row.origin), questions: parse<Question[]>(row.questions) };
  }

  private response(sessionId: string, questionId: string) {
    return this.db.prepare('SELECT selected FROM responses WHERE sessionId = ? AND questionId = ?')
      .get(sessionId, questionId) as { selected: number } | undefined;
  }

  answer(id: string, questionId: string, selected: unknown, projectId: string) {
    requireThat(typeof selected === 'number' && Number.isInteger(selected) && selected >= 0 && selected < 4, '回答を1つ選択してください。');
    return this.transaction(() => {
      const { row, questions } = this.sessionData(id, projectId);
      const previous = this.response(id, questionId);
      if (previous) {
        requireThat(previous.selected === selected, '回答はすでに確定しています。', 409);
        return this.session(id, projectId);
      }
      requireThat(!row.complete && questions[row.position]?.id === questionId, '現在の問題に回答してください。', 409);
      this.db.prepare('INSERT INTO responses VALUES (?, ?, ?)').run(id, questionId, selected);
      return this.session(id, projectId);
    });
  }

  skip(id: string, questionId: string, projectId: string) {
    return this.transaction(() => {
      const { row, questions } = this.sessionData(id, projectId);
      const position = questions.findIndex((question) => question.id === questionId);
      requireThat(position >= 0 && position <= row.position, '現在の問題をスキップしてください。', 409);
      requireThat(!this.response(id, questionId), '回答はすでに確定しています。', 409);
      if (position === row.position) {
        requireThat(!row.complete, '現在の問題をスキップしてください。', 409);
        this.advanceSession(id, row.position, questions.length);
      }
      return this.session(id, projectId);
    });
  }

  recordFeedback(id: string, questionId: string, rawInput: unknown, projectId: string) {
    const input = fields(rawInput);
    const type = input.type;
    requireThat(includes(feedbackTypes, type), '認識の状態を1つ選択してください。');
    const recognition = cleaned(input.recognition ?? '', 2500);
    const detail = cleaned(input.detail ?? '', 2500);
    const evidence = cleaned(input.evidence ?? '', 2500);
    requireThat(type !== 'RecognitionMismatch' || recognition, '自分が認識していた仕様を入力してください。');
    return this.transaction(() => {
      const { row, questions } = this.sessionData(id, projectId);
      const old = this.db.prepare('SELECT type, recognition, detail, evidence FROM feedback WHERE sessionId = ? AND questionId = ?')
        .get(id, questionId) as FeedbackRow | undefined;
      if (old) {
        requireThat(old.type === type && old.recognition === recognition && old.detail === detail && old.evidence === evidence,
          '認識の確認はすでに保存されています。', 409);
        return this.session(id, projectId);
      }
      const question = questions[row.position];
      const response = this.response(id, questionId);
      requireThat(!row.complete && question?.id === questionId && response,
        '先に現在の問題に回答してください。', 409);
      this.db.prepare('INSERT INTO feedback VALUES (?, ?, ?, ?, ?, ?)').run(id, questionId, type, recognition, detail, evidence);
      if (response.selected !== question.correctIndex || type === 'RecognitionMismatch' || type === 'Discomfort') {
        this.addDiscovery(id, questionId);
      }
      this.advanceSession(id, row.position, questions.length);
      return this.session(id, projectId);
    });
  }

  private addDiscovery(sessionId: string, questionId: string, createdAt = now()) {
    this.db.prepare(`INSERT INTO discoveries (id, sessionId, questionId, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)`)
      .run(randomUUID(), sessionId, questionId, createdAt, now());
  }

  private advanceSession(id: string, position: number, total: number) {
    const next = position + 1;
    this.db.prepare('UPDATE sessions SET position = ?, complete = ? WHERE id = ?').run(next, Number(next === total), id);
  }

  discoveries(projectId: string): Discovery[] {
    const rows = this.discoveryRows().all(projectId) as unknown as DiscoveryRow[];
    return rows.map(this.formatDiscovery);
  }

  discovery(id: string, projectId: string) {
    const row = this.discoveryRows(id).get(projectId, id) as DiscoveryRow | undefined;
    if (!row) throw missing('発見事項が見つかりません。');
    return this.formatDiscovery(row);
  }

  updateDiscovery(id: string, rawInput: unknown, projectId: string) {
    const input = fields(rawInput);
    const status = input.status;
    const priority = input.priority;
    const cause = input.cause || null;
    const note = cleaned(input.resolutionNote ?? '', 2500);
    requireThat(includes(statuses, status) && (cause === null || includes(causes, cause)), '対応状況と原因を確認してください。');
    requireThat(priority == null || includes(discoveryPriorities, priority), '優先度を確認してください。');
    requireThat(status !== 'Resolved' || (cause && note), '解消するには原因と対応メモを入力してください。');
    const result = this.db.prepare(`UPDATE discoveries SET status = ?, cause = ?, resolutionNote = ?, updatedAt = ?,
      priority = CASE WHEN ? THEN ? ELSE priority END
      WHERE id = ? AND sessionId IN (SELECT sessions.id FROM sessions JOIN quest_sets ON quest_sets.id = sessions.setId
        WHERE quest_sets.projectId = ?)`).run(status, cause, note, now(), Number(priority !== undefined), priority ?? null, id, projectId);
    if (!result.changes) throw missing('発見事項が見つかりません。');
    return this.discovery(id, projectId);
  }

  private discoveryRows(id?: string) {
    return this.db.prepare(`SELECT discoveries.*,
      CASE WHEN feedback.type IN ('RecognitionMismatch', 'Discomfort') THEN feedback.type ELSE 'IncorrectAnswer' END AS type,
      feedback.recognition, feedback.detail,
      feedback.evidence AS userEvidence, responses.selected, quest_sets.title, quest_sets.origin, quest_sets.questions
      FROM discoveries JOIN feedback USING (sessionId, questionId) JOIN responses USING(sessionId, questionId)
      JOIN sessions ON sessions.id = discoveries.sessionId JOIN quest_sets ON quest_sets.id = sessions.setId
      WHERE quest_sets.projectId = ? ${id ? 'AND discoveries.id = ?' : ''} ORDER BY discoveries.createdAt DESC`);
  }

  private formatDiscovery({ questions, origin, ...row }: DiscoveryRow): Discovery {
    const question = parse<Question[]>(questions).find((item) => item.id === row.questionId);
    if (!question) throw missing('発見事項に対応する問題が見つかりません。');
    return { ...row, origin: parse<QuestOrigin>(origin), question };
  }
}

export function repositoryName(url: string) {
  const pathname = new URL(url).pathname.replace(/\/$/, '').replace(/\.git$/, '');
  return pathname.split('/').filter(Boolean).slice(-2).join('/');
}
