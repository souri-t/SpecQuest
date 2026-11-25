import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { requireThat, missing, feedbackTypes, statuses, causes, cleaned } from './common.js';
import { sampleSetId, sampleSessionId, sampleQuestions } from './sample.js';

const now = () => new Date().toISOString();
const parse = (data) => JSON.parse(data);

export class Store {
  constructor(path) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS repositories (
        id TEXT PRIMARY KEY, url TEXT NOT NULL UNIQUE, defaultBranch TEXT NOT NULL, updatedAt TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS analyses (
        id TEXT PRIMARY KEY, repoId TEXT NOT NULL REFERENCES repositories(id), commitSha TEXT NOT NULL,
        fingerprint TEXT NOT NULL, state TEXT NOT NULL, sources TEXT NOT NULL, result TEXT, error TEXT,
        createdAt TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS analyses_source ON analyses(repoId, fingerprint, state);
      CREATE TABLE IF NOT EXISTS quest_sets (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, origin TEXT NOT NULL, questions TEXT NOT NULL,
        analysisId TEXT UNIQUE REFERENCES analyses(id), createdAt TEXT NOT NULL
      );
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
        createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL,
        UNIQUE (sessionId, questionId),
        FOREIGN KEY (sessionId, questionId) REFERENCES feedback(sessionId, questionId)
      );
    `);
    this.db.prepare("UPDATE analyses SET state = 'failed', error = ? WHERE state = 'running'")
      .run('起動し直したため、前回の解析は中断されました。');
    this.transaction(() => {
      const seeded = this.db.prepare('INSERT OR IGNORE INTO quest_sets VALUES (?, ?, ?, ?, null, ?)')
        .run(sampleSetId, '注文管理システム', JSON.stringify({ kind: 'sample', name: '注文管理サンプル', commit: null }),
          JSON.stringify(sampleQuestions), now());
      if (seeded.changes) this.db.prepare('INSERT INTO sessions (id, setId, startedAt) VALUES (?, ?, ?)')
        .run(sampleSessionId, sampleSetId, now());
    });
  }

  transaction(work) {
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

  repositories() {
    return this.db.prepare('SELECT * FROM repositories ORDER BY updatedAt DESC').all();
  }

  repository(id) {
    const row = this.db.prepare('SELECT * FROM repositories WHERE id = ?').get(id);
    if (!row) throw missing('リポジトリが見つかりません。');
    return row;
  }

  saveRepository(repo, defaultBranch) {
    this.db.prepare(`INSERT INTO repositories VALUES (?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET defaultBranch = excluded.defaultBranch, updatedAt = excluded.updatedAt`)
      .run(repo.id, repo.url, defaultBranch, now());
    return this.repository(repo.id);
  }

  findAnalysis(repoId, fingerprint) {
    return this.db.prepare(`SELECT id, state FROM analyses WHERE repoId = ? AND fingerprint = ?
      AND state IN ('running', 'succeeded') ORDER BY createdAt DESC LIMIT 1`).get(repoId, fingerprint);
  }

  createAnalysis(id, repoId, commit, fingerprint, sources) {
    this.db.prepare('INSERT INTO analyses VALUES (?, ?, ?, ?, ?, ?, null, null, ?)')
      .run(id, repoId, commit, fingerprint, 'running', JSON.stringify(sources), now());
  }

  finishAnalysis(id, result, error) {
    this.db.prepare('UPDATE analyses SET state = ?, result = ?, error = ? WHERE id = ?')
      .run(error ? 'failed' : 'succeeded', result ? JSON.stringify(result) : null, error ?? null, id);
  }

  listAnalyses(repoId) {
    return this.db.prepare(`SELECT analyses.id, commitSha as "commit", state, analyses.createdAt,
      quest_sets.id as setId FROM analyses LEFT JOIN quest_sets ON quest_sets.analysisId = analyses.id
      WHERE repoId = ? ORDER BY analyses.createdAt DESC LIMIT 30`).all(repoId);
  }

  analysis(id) {
    const row = this.db.prepare(`SELECT analyses.*, repositories.url, quest_sets.id as setId
      FROM analyses JOIN repositories ON repositories.id = analyses.repoId
      LEFT JOIN quest_sets ON quest_sets.analysisId = analyses.id WHERE analyses.id = ?`).get(id);
    if (!row) throw missing('解析結果が見つかりません。');
    return { id: row.id, state: row.state, commit: row.commitSha, repoId: row.repoId, url: row.url,
      createdAt: row.createdAt, result: row.result ? parse(row.result) : null, setId: row.setId, error: row.error };
  }

  analysisInput(id) {
    const row = this.db.prepare('SELECT repoId, commitSha, fingerprint, sources, state FROM analyses WHERE id = ?').get(id);
    if (!row) throw missing('解析結果が見つかりません。');
    return { ...row, sources: parse(row.sources) };
  }

  approve(id, input) {
    const title = cleaned(input?.title, 100);
    const indexes = input?.indexes;
    requireThat(title && Array.isArray(indexes) && indexes.length > 0 && indexes.length <= 5 &&
      new Set(indexes).size === indexes.length, 'セット名を入力し、出題する問題を選択してください。');
    return this.transaction(() => {
      const analysis = this.analysis(id);
      if (analysis.setId) return { setId: analysis.setId };
      requireThat(analysis.state === 'succeeded' && indexes.every((index) =>
        Number.isInteger(index) && index >= 0 && index < analysis.result.questions.length), '承認できる出題案を選択してください。');
      const origin = { kind: 'git', name: repositoryName(analysis.url), url: analysis.url,
        commit: analysis.commit, repoId: analysis.repoId };
      const questions = [...indexes].sort((first, second) => first - second).map((index) => {
        const question = analysis.result.questions[index];
        const topic = analysis.result.findings.find((finding) => finding.id === question.analysisId).title;
        return { ...question, topic, id: randomUUID() };
      });
      const setId = randomUUID();
      this.db.prepare('INSERT INTO quest_sets VALUES (?, ?, ?, ?, ?, ?)')
        .run(setId, title, JSON.stringify(origin), JSON.stringify(questions), id, now());
      return { setId };
    });
  }

  sets() {
    return this.db.prepare(`SELECT quest_sets.id, title, origin, questions, sessions.id AS activeSession
      FROM quest_sets LEFT JOIN sessions ON sessions.setId = quest_sets.id AND sessions.complete = 0
      ORDER BY quest_sets.createdAt DESC`).all().map(({ id, title, origin, questions, activeSession }) =>
      ({ id, title, origin: parse(origin), count: parse(questions).length, activeSession }));
  }

  start(setId) {
    return this.transaction(() => {
      requireThat(this.db.prepare('SELECT id FROM quest_sets WHERE id = ?').get(setId), 'Questが見つかりません。', 404);
      const current = this.db.prepare('SELECT id FROM sessions WHERE setId = ? AND complete = 0').get(setId);
      if (current) return current;
      const id = randomUUID();
      this.db.prepare('INSERT INTO sessions (id, setId, startedAt) VALUES (?, ?, ?)').run(id, setId, now());
      return { id };
    });
  }

  session(id) {
    const { row, questions, origin } = this.sessionData(id);
    const question = questions[row.position];
    const response = question ? this.response(id, question.id) : null;
    const count = this.db.prepare('SELECT COUNT(*) AS total FROM discoveries WHERE sessionId = ?').get(id).total;
    const visible = question && (response ? question : {
      id: question.id, prompt: question.prompt, choices: question.choices, topic: question.topic,
    });
    return { id, setId: row.setId, title: row.title, origin, position: row.position, total: questions.length,
      complete: Boolean(row.complete), question: visible ?? null, selected: response?.selected ?? null, discoveries: count };
  }

  sessionData(id) {
    const row = this.db.prepare(`SELECT sessions.*, quest_sets.title, quest_sets.origin, quest_sets.questions
      FROM sessions JOIN quest_sets ON quest_sets.id = sessions.setId WHERE sessions.id = ?`).get(id);
    if (!row) throw missing('回答セッションが見つかりません。');
    return { row, origin: parse(row.origin), questions: parse(row.questions) };
  }

  response(sessionId, questionId) {
    return this.db.prepare('SELECT selected FROM responses WHERE sessionId = ? AND questionId = ?').get(sessionId, questionId);
  }

  answer(id, questionId, selected) {
    requireThat(Number.isInteger(selected) && selected >= 0 && selected < 4, '回答を1つ選択してください。');
    return this.transaction(() => {
      const { row, questions } = this.sessionData(id);
      const previous = this.response(id, questionId);
      if (previous) {
        requireThat(previous.selected === selected, '回答はすでに確定しています。', 409);
        return this.session(id);
      }
      requireThat(!row.complete && questions[row.position]?.id === questionId, '現在の問題に回答してください。', 409);
      this.db.prepare('INSERT INTO responses VALUES (?, ?, ?)').run(id, questionId, selected);
      return this.session(id);
    });
  }

  recordFeedback(id, questionId, input) {
    const type = input?.type;
    requireThat(feedbackTypes.includes(type), '認識の状態を1つ選択してください。');
    const recognition = cleaned(input.recognition ?? '', 2500);
    const detail = cleaned(input.detail ?? '', 2500);
    const evidence = cleaned(input.evidence ?? '', 2500);
    requireThat(type !== 'RecognitionMismatch' || recognition, '自分が認識していた仕様を入力してください。');
    return this.transaction(() => {
      const { row, questions } = this.sessionData(id);
      const old = this.db.prepare('SELECT type, recognition, detail, evidence FROM feedback WHERE sessionId = ? AND questionId = ?')
        .get(id, questionId);
      if (old) {
        requireThat(old.type === type && old.recognition === recognition && old.detail === detail && old.evidence === evidence,
          '認識の確認はすでに保存されています。', 409);
        return this.session(id);
      }
      requireThat(!row.complete && questions[row.position]?.id === questionId && this.response(id, questionId),
        '先に現在の問題に回答してください。', 409);
      this.db.prepare('INSERT INTO feedback VALUES (?, ?, ?, ?, ?, ?)').run(id, questionId, type, recognition, detail, evidence);
      if (['RecognitionMismatch', 'Discomfort'].includes(type)) {
        const timestamp = now();
        this.db.prepare(`INSERT INTO discoveries (id, sessionId, questionId, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)`)
          .run(randomUUID(), id, questionId, timestamp, timestamp);
      }
      const next = row.position + 1;
      this.db.prepare('UPDATE sessions SET position = ?, complete = ? WHERE id = ?').run(next, Number(next === questions.length), id);
      return this.session(id);
    });
  }

  discoveries() {
    return this.discoveryRows().all().map(this.formatDiscovery);
  }

  updateDiscovery(id, input) {
    const status = input?.status;
    const cause = input?.cause || null;
    const note = cleaned(input?.resolutionNote ?? '', 2500);
    requireThat(statuses.includes(status) && (!cause || causes.includes(cause)), '対応状況と原因を確認してください。');
    requireThat(status !== 'Resolved' || (cause && note), '解消するには原因と対応メモを入力してください。');
    const result = this.db.prepare('UPDATE discoveries SET status = ?, cause = ?, resolutionNote = ?, updatedAt = ? WHERE id = ?')
      .run(status, cause, note, now(), id);
    if (!result.changes) throw missing('発見事項が見つかりません。');
    return this.formatDiscovery(this.discoveryRows(id).get(id));
  }

  discoveryRows(id) {
    return this.db.prepare(`SELECT discoveries.*, feedback.type, feedback.recognition, feedback.detail,
      feedback.evidence AS userEvidence, responses.selected, quest_sets.title, quest_sets.origin, quest_sets.questions
      FROM discoveries JOIN feedback USING (sessionId, questionId) JOIN responses USING(sessionId, questionId)
      JOIN sessions ON sessions.id = discoveries.sessionId JOIN quest_sets ON quest_sets.id = sessions.setId
      ${id ? 'WHERE discoveries.id = ?' : ''} ORDER BY discoveries.createdAt DESC`);
  }

  formatDiscovery({ questions, origin, ...row }) {
    return { ...row, origin: parse(origin), question: parse(questions).find((item) => item.id === row.questionId) };
  }
}

export function repositoryName(url) {
  const pathname = new URL(url).pathname.replace(/\/$/, '').replace(/\.git$/, '');
  return pathname.split('/').filter(Boolean).slice(-2).join('/');
}
