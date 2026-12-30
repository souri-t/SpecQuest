import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:https';
import type { Server } from 'node:net';
import { readFile, writeFile, mkdtemp, mkdir, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { makeApp } from '../server/index.js';
import { run, Problem } from '../server/common.js';
import { validateAnalysis } from '../server/analysis.js';
import { generateRepositoryAnalysis } from '../server/repository-analysis.js';
import { Store } from '../server/store.js';
import { readDiagram } from '../server/diagram.js';
import { sampleQuestions } from '../server/sample.js';
import { defaultAnalysisSettings, defaultProjectId } from '../shared/contracts.js';
import type {
  Analysis, AnalysisJob, AnalysisRegistration, AnalysisSettings, Branches, CommitEntry, Diagram, Discovery, Preview, Project, QuestSetReference, Repository,
  ProjectSource, RepositoryAnalysisScope, SelectedSource, Session, SessionReference, SourceTree,
} from '../shared/contracts.js';

const mermaidDiagram: Diagram = {
  language: 'mermaid', description: '発送済みの注文にキャンセル要求が届く。',
  source: 'flowchart LR\n  A[発送済み] --> B[キャンセル要求]',
};
const plantUmlDiagram: Diagram = {
  language: 'plantuml', description: '利用者がキャンセルを要求する。',
  source: '@startuml\nUser -> System: キャンセル要求\n@enduml',
};
const defaultExclusions = ['.gitignore', 'package-lock.json', '*.log', 'docs/internal.md', 'src/generated/'];

async function listen(server: Server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return address.port;
}

function pdf() {
  const content = 'BT /F1 12 Tf 30 70 Td (PDF evidence) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 180 100] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ];
  let body = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = body.length;
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return String(offset).padStart(10, '0') + ' 00000 n \n';
  });
  return body + `xref\n0 6\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${body.length}\n%%EOF\n`;
}

async function fixture(root: string) {
  const work = join(root, 'work');
  const remote = join(root, 'remote');
  const docx = join(root, 'docx');
  await Promise.all([mkdir(join(work, 'docs'), { recursive: true }), mkdir(join(work, 'src'), { recursive: true }),
    mkdir(join(work, 'generated'), { recursive: true }), mkdir(join(work, 'test'), { recursive: true }),
    mkdir(remote), mkdir(join(docx, 'word'), { recursive: true }).then(() => mkdir(join(docx, '_rels')))]);
  await Promise.all([
    writeFile(join(work, 'docs/spec.md'), '# 注文\n発送済みの注文はキャンセルできません。\n'),
    writeFile(join(work, 'src/cancel.js'), 'export const canCancel = (status) => status === "shipped";\n'),
    writeFile(join(work, 'docs/guide.pdf'), pdf()),
    writeFile(join(work, '.env'), 'FIXTURE_ONLY=discard\n'),
    writeFile(join(work, '.gitignore'), 'scratch/\n'),
    writeFile(join(work, 'package-lock.json'), '{}\n'),
    writeFile(join(work, 'src/package-lock.json'), '{}\n'),
    writeFile(join(work, 'generated/client.js'), 'export {};\n'),
    writeFile(join(work, 'test/example.js'), 'export {};\n'),
    symlink('../src/cancel.js', join(work, 'docs/linked.md')),
    writeFile(join(docx, '[Content_Types].xml'),
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    writeFile(join(docx, '_rels/.rels'),
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
    writeFile(join(docx, 'word/document.xml'),
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Word evidence</w:t></w:r></w:p></w:body></w:document>'),
  ]);
  await run('zip', ['-q', '-r', join(work, 'docs/guide.docx'), '.'], { cwd: docx });
  const git = (args: string[]) => run('git', ['-c', 'user.name=SpecQuest Test', '-c', 'user.email=test@example.invalid', ...args], { cwd: work });
  await git(['init', '-b', 'main', '--template=']);
  await git(['add', '.']);
  await git(['commit', '-m', 'Initial rules']);
  const commit = (await git(['rev-parse', 'HEAD'])).toString().trim();
  for (const name of ['public.git', 'private.git']) await git(['clone', '--bare', '.', join(remote, name)]);
  return { work, remote, git, commit };
}

async function httpsGit(root: string, remote: string) {
  const cert = join(root, 'cert.pem');
  const key = join(root, 'key.pem');
  await run('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert,
    '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=IP:127.0.0.1']);
  const expected = 'Basic ' + Buffer.from('reader:fixture-read-token').toString('base64');
  const server = createServer({ cert: await readFile(cert), key: await readFile(key) }, async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'https://localhost');
      if (url.pathname.startsWith('/private.git/') && req.headers.authorization !== expected) {
        res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="SpecQuest fixture"' }).end();
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const input = Buffer.concat(chunks);
      const cgi = await run('git', ['http-backend'], { input, env: {
        ...process.env, GIT_PROJECT_ROOT: remote, GIT_HTTP_EXPORT_ALL: '1',
        REQUEST_METHOD: req.method, PATH_INFO: url.pathname, QUERY_STRING: url.search.slice(1),
        CONTENT_TYPE: req.headers['content-type'] ?? '', CONTENT_LENGTH: String(input.length),
        HTTP_GIT_PROTOCOL: [req.headers['git-protocol']].flat()[0],
      } });
      const delimiter = Buffer.from('\r\n\r\n');
      const split = cgi.indexOf(delimiter);
      assert.ok(split >= 0);
      for (const header of cgi.subarray(0, split).toString().split('\r\n')) {
        const colon = header.indexOf(':');
        const name = header.slice(0, colon);
        const value = header.slice(colon + 1).trim();
        if (name.toLowerCase() === 'status') res.statusCode = Number(value.split(' ')[0]);
        else res.setHeader(name, value);
      }
      res.end(cgi.subarray(split + delimiter.length));
    } catch {
      res.writeHead(500).end();
    }
  });
  const port = await listen(server);
  return { server, base: `https://127.0.0.1:${port}`, cert };
}

function makeResult(sources: SelectedSource[]) {
  const [doc, code] = sources;
  const document = { sourceId: doc.id, start: 2, end: 2, quote: doc.values[0] };
  const implementation = { sourceId: code.id, start: 1, end: 1, quote: code.values[0] };
  return {
    findings: [
      { id: 'doc', kind: 'Documented', title: '発送後のキャンセル', detail: '発送後のキャンセルを拒否します。', evidence: [document] },
      { id: 'diff', kind: 'Discrepancy', title: '資料と実装の差', detail: '発送済みの場合、文書では拒否し、コードでは許可します。', evidence: [document, implementation] },
    ],
    questions: [
      { analysisId: 'doc', prompt: '仕様書上、発送済みの注文はキャンセルできますか？',
        choices: ['許可する', '拒否する', '返金する', '保留する'], correctIndex: 1,
        explanation: '仕様書は発送後のキャンセルを拒否します。', diagram: mermaidDiagram },
    ],
  };
}

test('HTTPS Git, document extraction, analysis approval and immutable discovery references', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'specquest-test-'));
  const previousCert = process.env.SSL_CERT_FILE;
  t.after(async () => {
    if (previousCert) process.env.SSL_CERT_FILE = previousCert;
    else delete process.env.SSL_CERT_FILE;
    await rm(root, { recursive: true, force: true });
  });
  const { work, remote, git, commit } = await fixture(root);
  const target = await httpsGit(root, remote);
  t.after(() => target.server.close());
  process.env.SSL_CERT_FILE = target.cert;
  let runs = 0;
  const projectCalls: SelectedSource[][] = [];
  let automaticRuns = 0;
  let mapBatches = 0;
  const usedSettings: AnalysisSettings[] = [];
  const dataDir = join(root, 'data');
  const { app, store } = makeApp({ dataDir, generateAnalysis: async (sources, settings) => {
    runs += 1;
    usedSettings.push(settings);
    if (runs === 1) throw new Problem(429, 'テスト上の利用上限');
    return validateAnalysis(makeResult(sources), sources);
  }, analyzeRepository: async (sources, settings) => {
    if (sources[0]?.input) {
      projectCalls.push(sources);
      const refs = sources.filter(s => s.path === 'docs/spec.md' || s.input?.kind === 'file').map(s =>
        ({ sourceId: s.id, start: 1, end: s.end, quote: s.values.join('\n').trim() }));
      return validateAnalysis({ findings: [
        { id: 'order', kind: 'Documented', title: '注文', detail: '受付期限', evidence: refs },
        { id: 'check', kind: 'Undetermined', title: '条件', detail: '要確認', evidence: refs },
      ], questions: [{ analysisId: 'order', prompt: '注文の期限は？', choices: ['6時間','12時間','24時間','48時間'],
        correctIndex: 2, explanation: '受付は24時間までです。' }] }, sources);
    }
    if (sources[0]?.revision) {
      const docs = sources.filter(s => s.path === 'docs/spec.md');
      assert.deepEqual(docs.map(s => s.revision?.side), ['before', 'after']);
      assert.ok(!sources.some(s => s.path.includes('test') || s.path.startsWith('checks/')));
      const code = sources.find(s => s.path === 'src/cancel.js');
      assert.ok(code && code.revision?.side === 'context');
      const ref = (source: SelectedSource) => ({ sourceId: source.id, start: 1, end: source.end, quote: source.values.join('\n').trim() });
      return validateAnalysis({ findings: [
        { id: 'changed', kind: 'Documented', title: '発送後の取消', detail: '発送後も取り消せるようになった。', evidence: docs.map(ref) },
        { id: 'unclear', kind: 'Undetermined', title: '返金条件', detail: '返金の条件を要確認。', evidence: [ref(code)] },
      ], questions: [{ analysisId: 'changed', prompt: '発送後の取消はどう変わりましたか？', choices: ['可能になった', '不可になった', '承認が必要', '変更なし'],
        correctIndex: 0, explanation: '発送後も取り消せます。' }] }, sources);
    }
    automaticRuns++;
    if (automaticRuns === 1) throw new Problem(429, 'テスト上の利用上限');
    if (settings.effort === 'medium') return { findings: [], questions: [] };
    const forbidden = ['test/example.js', 'src/cancel.test.js', 'checks/Checks.csproj', 'checks/Helpers.cs', 'docs/empty.md'];
    assert.ok(sources.every(({ path }) => !forbidden.includes(path)));
    assert.ok(sources.some(({ path }) => path === 'docs/spec.md'));
    assert.ok(sources.some(({ path }) => path === 'src/cancel.js'));
    return generateRepositoryAnalysis(sources, settings, async (_schema, prompt, raw) => {
      const input = raw as { passages?: { id: string; path: string }[]; findings?: unknown[];
        observations?: { kind: string; evidenceIds: string[] }[] };
      if (input.passages) {
        mapBatches++;
        assert.ok(Buffer.byteLength(JSON.stringify(raw)) < 66 * 1024);
        return { observations: input.passages.flatMap(({ id, path }) => path === 'docs/spec.md'
          ? [{ kind: 'Documented', title: '仕様上の注文キャンセル', detail: '仕様書では発送後もキャンセルできます。', evidenceIds: [id] }]
          : path === 'src/cancel.js'
            ? [{ kind: 'Implemented', title: '実装上の注文キャンセル', detail: '実装は発送済みの注文のキャンセルを許可します。', evidenceIds: [id] }]
            : []) };
      }
      if (input.findings) {
        assert.match(prompt, /外部から観測できるか/);
        return { findingIds: ['rule'], questions: [
          { index: 0, scope: 'external', supported: true },
          { index: 1, scope: 'external', supported: false },
          { index: 2, scope: 'internal', supported: true },
        ] };
      }
      assert.match(prompt, /外部仕様/);
      assert.match(prompt, /内部の呼び出し順/);
      assert.deepEqual(input.observations?.map(({ kind }) => kind).sort(), ['Documented', 'Implemented']);
      const implementation = input.observations?.find(({ kind }) => kind === 'Implemented');
      const specification = input.observations?.find(({ kind }) => kind === 'Documented');
      assert.ok(implementation && specification);
      return {
        findings: [{ ...implementation, id: 'rule', evidenceIds: [...implementation.evidenceIds, ...specification.evidenceIds] }],
        questions: [{ analysisId: 'rule', prompt: '利用者が発送済みの注文を取り消そうとするとどうなりますか？',
          choices: ['取り消せる', '拒否される', '承認待ちになる', '返金だけが行われる'], correctIndex: 0,
          explanation: '発送済みの注文は取り消せます。', diagram: null },
        { analysisId: 'rule', prompt: '注文をキャンセルできる利用者は誰ですか？',
          choices: ['管理者', '利用者', '出荷担当', '経理担当'], correctIndex: 0,
          explanation: '管理者がキャンセルできます。', diagram: null },
        { analysisId: 'rule', prompt: 'キャンセル判定に使う関数名は何ですか？',
          choices: ['canCancel', 'cancelOrder', 'updateStatus', 'isValid'], correctIndex: 0,
          explanation: '実装ではcanCancelを使います。', diagram: null }],
      };
    });
  } });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => { server.close(); store.db.close(); });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  async function request<T = unknown>(path: string, method = 'GET', body?: object, expected = 200): Promise<T> {
    const response = await fetch(origin + '/api' + path, {
      method, ...(method === 'GET' ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) }),
    });
    const result = await response.json();
    assert.equal(response.status, expected, JSON.stringify(result));
    return result as T;
  }
  const { id } = await request<Repository>('/repositories', 'POST', { url: target.base + '/public.git' }, 201);
  await request('/repositories', 'POST', { url: target.base + '/private.git' }, 422);
  const privateRepo = await request<Repository>('/repositories', 'POST', { url: target.base + '/private.git',
    username: 'reader', token: 'fixture-read-token' }, 201);
  assert.ok(!JSON.stringify(await request('/repositories')).includes('fixture-read-token'));
  await request('/repositories/' + privateRepo.id + '/refresh', 'POST', { username: 'reader', token: 'invalid' }, 422);
  const path = '/repositories/' + id;
  const exclusionPath = '/projects/' + defaultProjectId + '/source-exclusions';
  assert.deepEqual((await request<Branches>(path + '/branches')).branches, [{ name: 'main', commit }]);
  assert.equal((await request<CommitEntry[]>(path + '/history?commit=' + commit))[0].commit, commit);
  assert.deepEqual(await request(exclusionPath), { rules: defaultExclusions, documentFolders: [], featurePaths: [] });
  const defaultTree = await request<SourceTree>(path + '/tree?commit=' + commit);
  assert.deepEqual(defaultTree.omitted.filter(({ reason }) => reason === '解析対象の除外設定に一致').map(({ path }) => path),
    ['.gitignore', 'package-lock.json', 'src/package-lock.json']);
  await request(exclusionPath, 'PUT', { rules: [] });
  const tree = await request<SourceTree>(path + '/tree?commit=' + commit);
  assert.deepEqual(tree.included.map((item) => item.path), ['.gitignore', 'docs/guide.docx', 'docs/guide.pdf',
    'docs/spec.md', 'generated/client.js', 'package-lock.json', 'src/cancel.js', 'src/package-lock.json', 'test/example.js']);
  assert.deepEqual(tree.omitted.map((item) => item.path), ['.env', 'docs/linked.md']);
  const rules = ['.gitignore', 'package-lock.json', '*.PDF', 'src/cancel.js', 'generated/'];
  assert.deepEqual(await request(exclusionPath), { rules: [], documentFolders: [], featurePaths: [] });
  assert.deepEqual(await request(exclusionPath, 'PUT', { rules: [...rules, 'package-lock.json'] }), { rules, documentFolders: [], featurePaths: [] });
  await request(exclusionPath, 'PUT', { rules: ['../spec.md'] }, 400);
  assert.deepEqual(await request(exclusionPath), { rules, documentFolders: [], featurePaths: [] });
  const filteredTree = await request<SourceTree>(path + '/tree?commit=' + commit);
  assert.deepEqual(await request('/repositories/' + privateRepo.id + '/tree?commit=' + commit), filteredTree);
  assert.deepEqual(filteredTree.included.map((item) => item.path), ['docs/guide.docx', 'docs/spec.md', 'test/example.js']);
  assert.deepEqual(filteredTree.omitted.filter(({ reason }) => reason === '解析対象の除外設定に一致').map(({ path }) => path),
    ['.gitignore', 'docs/guide.pdf', 'generated/client.js', 'package-lock.json', 'src/cancel.js', 'src/package-lock.json']);
  const excludedSelection = { commit, selections: [{ path: 'package-lock.json' }] };
  await request(path + '/preview', 'POST', excludedSelection, 422);
  await request(path + '/analyses', 'POST', { ...excludedSelection, confirmed: true }, 422);
  assert.equal(runs, 0);
  await request(exclusionPath, 'PUT', { rules: [] });
  assert.deepEqual(await request(path + '/tree?commit=' + commit), tree);
  const selections = [{ path: 'docs/spec.md', start: 2, end: 2 }, { path: 'src/cancel.js', end: 1 },
    { path: 'docs/guide.pdf' }, { path: 'docs/guide.docx' }];
  const { sources } = await request<Preview>(path + '/preview', 'POST', { commit, selections });
  assert.match(sources[2].values[0], /PDF evidence/);
  assert.equal(sources[2].unit, 'page');
  assert.match(sources[3].values[0], /Word evidence/);
  const misplaced = makeResult(sources);
  const docRef = misplaced.findings[0].evidence[0];
  docRef.start = 20;
  docRef.end = 20;
  assert.equal(validateAnalysis(misplaced, sources).questions[0].evidence[0].start, 2);
  const pdfSource = { ...sources[2], start: 4, end: 5, values: ['別のページ', 'PDF evidence'] };
  misplaced.findings[0].evidence = [{ sourceId: pdfSource.id, start: 4, end: 4, quote: 'PDF evidence' }];
  assert.equal(validateAnalysis(misplaced, [...sources.slice(0, 2), pdfSource]).questions[0].evidence[0].start, 5);
  const duplicate = { ...pdfSource, values: ['PDF evidence', 'PDF evidence'] };
  misplaced.findings[0].evidence[0].start = 3;
  misplaced.findings[0].evidence[0].end = 3;
  assert.throws(() => validateAnalysis(misplaced, [...sources.slice(0, 2), duplicate]), /引用がファイル内に複数/);
  const invalid = makeResult(sources);
  invalid.findings[0].evidence[0].quote = '存在しない引用';
  assert.throws(() => validateAnalysis(invalid, sources), /根拠/);
  const mixed = makeResult(sources);
  mixed.findings[1].evidence[1].quote = '存在しない引用';
  mixed.questions.push({ ...mixed.questions[0], choices: ['重複', '重複', '返金する', '保留する'] });
  const verified = validateAnalysis(mixed, sources, true);
  assert.equal(verified.findings.length, 1);
  assert.equal(verified.questions.length, 1);
  assert.deepEqual(verified.omitted, { findings: 1, questions: 1 });
  assert.throws(() => validateAnalysis(invalid, sources, true), /本文と一致しません/);
  assert.throws(() => validateAnalysis({ ...verified, questions: [mixed.questions[1]] }, sources, true), /4択または正答/);
  await request(path + '/analyses', 'POST', { commit, selections }, 400);
  const analysisRequest = { commit, selections, confirmed: true };
  await request(path + '/analyses', 'POST', { ...analysisRequest, settings: { model: 'gpt-6-luna', effort: 'ultra' } }, 400);
  const settings = { model: 'gpt-6.2-sol', effort: 'high' };
  const failure = await request<AnalysisJob>(path + '/analyses', 'POST', { ...analysisRequest, settings }, 202);
  const failed = await request<Analysis>('/analyses/' + failure.id);
  assert.equal(failed.state, 'failed');
  assert.match(failed.error ?? '', /利用上限/);
  await request(exclusionPath, 'PUT', { rules: ['src/cancel.js'] });
  await request('/analyses/' + failure.id + '/retry', 'POST', { confirmed: true }, 422);
  assert.equal(runs, 1);
  await request(exclusionPath, 'PUT', { rules: [] });
  const job = await request<AnalysisJob>('/analyses/' + failure.id + '/retry', 'POST', { confirmed: true }, 202);
  const analysis = await request<Analysis>('/analyses/' + job.id);
  assert.equal(analysis.state, 'succeeded');
  assert.equal(analysis.result?.findings[1].evidence.length, 2);
  assert.deepEqual(analysis.result?.questions[0].diagram, mermaidDiagram);
  assert.equal((await request<AnalysisJob>(path + '/analyses', 'POST', { ...analysisRequest, settings }, 202)).id, job.id);
  assert.equal(runs, 2);
  assert.deepEqual(usedSettings, [settings, settings]);
  const defaultJob = await request<AnalysisJob>(path + '/analyses', 'POST', analysisRequest, 202);
  assert.notEqual(defaultJob.id, job.id);
  assert.deepEqual(usedSettings[2], defaultAnalysisSettings);
  await request('/analyses/' + job.id + '/approve', 'POST', {
    indexes: [0], title: '注文', diagrams: [{ index: 1, diagram: plantUmlDiagram }],
  }, 400);
  const approved = await request<QuestSetReference>('/analyses/' + job.id + '/approve', 'POST', {
    indexes: [0], title: '注文', diagrams: [{ index: 0, diagram: plantUmlDiagram }],
  });
  assert.deepEqual((await request<Analysis>('/analyses/' + job.id)).result?.questions[0].diagram, plantUmlDiagram);
  assert.deepEqual(await request('/analyses/' + job.id + '/approve', 'POST', { indexes: [0], title: '注文' }), approved);
  const session = await request<SessionReference>('/sets/' + approved.setId + '/start', 'POST');
  const { question } = await request<Session>('/sessions/' + session.id);
  assert.ok(question);
  assert.ok(!('correctIndex' in question));
  assert.deepEqual(question.diagram, plantUmlDiagram);
  const questionUrl = '/sessions/' + session.id + '/questions/' + question.id;
  await request(questionUrl + '/answer', 'PUT', { selected: 1 });
  const feedback = { type: 'Discomfort', detail: '仕様と実装の対応を確認したい。' };
  const completed = await request<Session>(questionUrl + '/feedback', 'PUT', feedback);
  assert.equal(completed.reflections[0].comment, feedback.detail);
  await request(questionUrl + '/feedback', 'PUT', feedback);

  await writeFile(join(work, 'docs/spec.md'), '# 注文\n発送後もキャンセルできます。\n');
  const smallFiles = Array.from({ length: 25 }, (_, index) => ({ path: 'docs/note-' + index + '.md' }));
  await Promise.all(smallFiles.map(({ path }) => writeFile(join(work, path), '補足資料\n'.repeat(200))));
  await mkdir(join(work, 'checks'));
  await Promise.all([
    writeFile(join(work, 'src/cancel.test.js'), 'export {};\n'),
    writeFile(join(work, 'checks/Checks.csproj'), '<Project><PropertyGroup><IsTestProject>true</IsTestProject></PropertyGroup></Project>'),
    writeFile(join(work, 'checks/Helpers.cs'), 'class Helpers {}'),
    writeFile(join(work, 'docs/empty.md'), '\n'),
  ]);
  await git(['add', 'docs', 'src', 'checks']);
  await git(['commit', '-m', 'Update specification']);
  const updated = (await git(['rev-parse', 'HEAD'])).toString().trim();
  await git(['push', join(remote, 'public.git'), 'main']);
  await request(path + '/refresh', 'POST');
  assert.equal((await request<Branches>(path + '/branches')).branches[0].commit, updated);
  const bulkPreview = await request<Preview>(path + '/preview', 'POST', { commit: updated, selections: smallFiles });
  assert.equal(bulkPreview.sources.length, smallFiles.length);
  assert.equal(bulkPreview.bytes, Buffer.byteLength('補足資料\n'.repeat(200)) * smallFiles.length);
  const scope = await request<RepositoryAnalysisScope>(path + '/analysis-scope?commit=' + updated);
  assert.equal(scope.testFiles, 4);
  assert.deepEqual(scope.omitted.filter(({ reason }) => reason === 'テストコード').map(({ path }) => path).sort(),
    ['checks/Checks.csproj', 'checks/Helpers.cs', 'src/cancel.test.js', 'test/example.js']);
  const autoRequest = { commit: updated, settings };
  await request(path + '/analyses', 'POST', autoRequest, 400);
  const autoFailure = await request<AnalysisJob>(path + '/analyses', 'POST', { ...autoRequest, confirmed: true }, 202);
  assert.equal((await request<Analysis>('/analyses/' + autoFailure.id)).state, 'failed');
  const automatic = await request<AnalysisJob>('/analyses/' + autoFailure.id + '/retry', 'POST', { confirmed: true }, 202);
  let autoResult = await request<Analysis>('/analyses/' + automatic.id);
  for (let attempt = 0; autoResult.state === 'running' && attempt < 30; attempt++) {
    autoResult = await request<Analysis>('/analyses/' + automatic.id);
  }
  assert.equal(autoResult.state, 'succeeded', autoResult.error ?? '');
  assert.ok(mapBatches > 1);
  assert.equal(autoResult.result?.coverage?.files, scope.included.length - 1);
  assert.equal(autoResult.result?.coverage?.unreadable[0].path, 'docs/empty.md');
  assert.deepEqual(autoResult.result?.questions[0].evidence.map(({ path }) => path), ['src/cancel.js', 'docs/spec.md']);
  assert.match(autoResult.result?.questions[0].evidence[0].quote ?? '', /canCancel/);
  assert.equal(autoResult.result?.questions.length, 1);
  assert.match(autoResult.result?.questions[0].prompt ?? '', /利用者が発送済みの注文を取り消そうとすると/);
  assert.equal(autoResult.result?.omitted?.questions, 2);
  const registrationPath = '/analyses/' + automatic.id + '/registration';
  const registration = await request<AnalysisRegistration>(registrationPath);
  assert.deepEqual(registration, { id: automatic.id, repoId: id, state: 'succeeded', error: null, setId: autoResult.setId,
    registeredCount: 1, pendingRegistration: false });
  assert.ok(registration.setId);
  assert.deepEqual(await request(registrationPath, 'POST'), registration);
  const automaticSession = await request<SessionReference>('/sets/' + registration.setId + '/start', 'POST');
  const automaticRoute = '/sessions/' + automaticSession.id;
  const automaticQuestion = (await request<Session>(automaticRoute)).question;
  assert.ok(automaticQuestion);
  assert.equal(automaticQuestion.prompt, autoResult.result?.questions[0].prompt);
  const skipRoute = automaticRoute + '/questions/' + automaticQuestion.id;
  const skipped = await request<Session>(skipRoute + '/skip', 'PUT');
  assert.equal(skipped.complete, true);
  assert.equal(skipped.skipped, 1);
  assert.equal(skipped.selected, null);
  assert.deepEqual(await request(skipRoute + '/skip', 'PUT'), skipped);
  await request(skipRoute + '/answer', 'PUT', { selected: 0 }, 409);
  assert.equal(store.db.prepare('SELECT count(*) AS count FROM responses WHERE sessionId = ?').get(automaticSession.id)?.count, 0);
  const previousRegistration = await request<AnalysisRegistration>('/analyses/' + defaultJob.id + '/registration');
  assert.ok(previousRegistration.pendingRegistration);
  const registeredPrevious = await request<AnalysisRegistration>('/analyses/' + defaultJob.id + '/registration', 'POST');
  assert.equal(registeredPrevious.registeredCount, 1);
  assert.ok(registeredPrevious.setId);
  assert.deepEqual(await request('/analyses/' + defaultJob.id + '/registration', 'POST'), registeredPrevious);
  const emptyJob = await request<AnalysisJob>(path + '/analyses', 'POST',
    { ...autoRequest, settings: { ...settings, effort: 'medium' }, confirmed: true }, 202);
  const emptyRegistration = await request<AnalysisRegistration>('/analyses/' + emptyJob.id + '/registration');
  assert.equal(emptyRegistration.state, 'succeeded');
  assert.equal(emptyRegistration.registeredCount, 0);
  assert.equal(emptyRegistration.setId, null);
  assert.equal(emptyRegistration.pendingRegistration, false);
  const items = await request<Discovery[]>('/discoveries');
  assert.equal(items.length, 1);
  assert.equal(items[0].priority, null);
  assert.equal(items[0].origin.commit, commit);
  assert.equal(items[0].detail, feedback.detail);
  assert.deepEqual(items[0].question.diagram, plantUmlDiagram);
  assert.match(items[0].question.evidence[0].quote, /できません/);
  const discovery = '/discoveries/' + items[0].id;
  await request(discovery, 'PATCH', { status: 'Pending', priority: 'Urgent' }, 400);
  const prioritized = await request<Discovery>(discovery, 'PATCH', { status: 'Pending', priority: 'High' });
  assert.equal(prioritized.priority, 'High');
  assert.equal(prioritized.status, 'Pending');
  await request(discovery, 'PATCH', { status: 'Resolved' }, 400);
  const resolution = { status: 'Resolved', cause: 'ImplementationMismatch', resolutionNote: '実装を仕様に合わせました。' };
  const resolved = await request<Discovery>(discovery, 'PATCH', resolution);
  assert.equal(resolved.status, 'Resolved');
  assert.equal(resolved.priority, 'High');

  const reopened = makeApp({ dataDir });
  try {
    const [saved] = reopened.store.discoveries(defaultProjectId);
    assert.equal(saved.status, 'Resolved');
    assert.equal(saved.priority, 'High');
  } finally { reopened.store.db.close(); }
  const cleared = await request<Discovery>(discovery, 'PATCH', { ...resolution, priority: null });
  assert.equal(cleared.priority, null);
  assert.equal(cleared.resolutionNote, resolution.resolutionNote);

  const project = await request<Project>('/projects', 'POST', { name: '注文運用' }, 201);
  assert.equal(project.repositoryCount, 0);
  const renamed = await request<Project>('/projects/' + project.id, 'PATCH', { name: '注文管理' });
  assert.equal(renamed.name, '注文管理');
  await request('/projects', 'POST', { name: '注文管理' }, 409);
  const scoped = (route: string) => route + (route.includes('?') ? '&' : '?') + 'project=' + project.id;
  assert.deepEqual(await request(scoped('/repositories')), []);
  assert.deepEqual(await request(scoped('/sets')), []);
  assert.deepEqual(await request(scoped('/discoveries')), []);
  await request(scoped(path + '/branches'), 'GET', undefined, 404);
  await request(scoped('/analyses/' + job.id), 'GET', undefined, 404);
  await request(scoped('/analyses/' + job.id + '/approve'), 'POST', { indexes: [0], title: '別プロジェクト' }, 404);
  await request(scoped('/sets/' + approved.setId + '/start'), 'POST', {}, 404);
  await request(scoped('/sessions/' + session.id), 'GET', undefined, 404);
  await request(scoped(questionUrl + '/feedback'), 'PUT', feedback, 404);
  await request(scoped(discovery), 'PATCH', { status: 'Investigating' }, 404);
  const compare = path + '/analysis-scope?commit=' + updated + '&baseCommit=';
  await request(compare + updated, 'GET', undefined, 400);
  await request(compare + 'bad', 'GET', undefined, 400);
  const range = await request<RepositoryAnalysisScope>(compare + commit);
  assert.equal(range.included.find(f => f.path === 'docs/spec.md')?.change, 'modified');
  assert.equal(range.included.find(f => f.path === 'docs/note-0.md')?.change, 'added');
  const reverse = await request<RepositoryAnalysisScope>(path + '/analysis-scope?commit=' + commit + '&baseCommit=' + updated);
  assert.equal(reverse.included.find(f => f.path === 'docs/note-0.md')?.change, 'deleted');
  const diffRequest = { ...autoRequest, baseCommit: commit, confirmed: true };
  const diff = await request<AnalysisJob>(path + '/analyses', 'POST', diffRequest, 202);
  assert.notEqual(diff.id, automatic.id);
  const result = await request<Analysis>('/analyses/' + diff.id);
  assert.ok(result.setId, result.error ?? '');
  assert.deepEqual(result.result?.questions[0].evidence.map(e => e.revision?.commit), [commit, updated]);
  assert.equal((await request<AnalysisJob>(path + '/analyses', 'POST', diffRequest, 202)).id, diff.id);
  const checks = '/analyses/' + diff.id + '/checks';
  const input = { findingId: 'unclear' };
  await request(scoped(checks), 'POST', input, 404);
  await request(checks, 'POST', { findingId: 'changed' }, 400);
  const savedCheck = await request<{ id: string }>(checks, 'POST', input);
  assert.deepEqual(await request(checks, 'POST', input), savedCheck);
  const checkPath = '/discoveries/' + savedCheck.id;
  await request(scoped(checkPath), 'PATCH', { status: 'Investigating' }, 404);
  const check = await request<Discovery>(checkPath, 'PATCH', { status: 'Investigating', priority: 'High' });
  assert.equal(check.type, 'Undetermined');
  assert.equal(check.sessionId, null);
  assert.equal(check.priority, 'High');
  assert.equal(check.origin.commit, updated);
  assert.equal((await request<Discovery[]>(scoped('/discoveries'))).length, 0);
  assert.equal((await request<Discovery[]>('/discoveries')).filter(d => d.checkId === diff.id).length, 1);
  const otherExclusions = '/projects/' + project.id + '/source-exclusions';
  assert.deepEqual(await request(otherExclusions), { rules: defaultExclusions, documentFolders: [], featurePaths: [] });
  const secondRegistration = await request<Repository>(scoped('/repositories'), 'POST', { url: target.base + '/public.git' }, 201);
  const otherTree = scoped('/repositories/' + secondRegistration.id + '/tree?commit=' + commit);
  assert.deepEqual(await request(otherTree), defaultTree);
  const testExclusions = [...defaultExclusions, 'test/'];
  await request(otherExclusions, 'PUT', { rules: testExclusions });
  const excludedTree = await request<SourceTree>(otherTree);
  assert.deepEqual(excludedTree.included, defaultTree.included.filter(({ path }) => path !== 'test/example.js'));
  assert.ok(excludedTree.omitted.some(({ path, reason }) => path === 'test/example.js' && reason === '解析対象の除外設定に一致'));
  await request(scoped('/repositories/' + secondRegistration.id + '/preview'), 'POST',
    { commit, selections: [{ path: 'test/example.js' }] }, 422);
  await request(otherExclusions, 'PUT', { rules: ['docs/'] });
  const otherFilteredTree = await request<SourceTree>(otherTree);
  assert.ok(!otherFilteredTree.included.some(({ path }) => path.startsWith('docs/')));
  assert.deepEqual(await request(path + '/tree?commit=' + commit), tree);
  assert.notEqual(secondRegistration.id, id);
  assert.deepEqual((await request<Repository[]>(scoped('/repositories'))).map(({ id }) => id), [secondRegistration.id]);
  await request('/repositories/' + secondRegistration.id + '/branches', 'GET', undefined, 404);
  assert.equal((await request<Branches>(scoped('/repositories/' + secondRegistration.id + '/branches'))).branches[0].commit, updated);
  assert.equal((await request<Project[]>('/projects')).find(({ id }) => id === project.id)?.repositoryCount, 1);

  async function upload(name: string, body: string, expected = 201) {
    const res = await fetch(origin + '/api/uploads?name=' + encodeURIComponent(name), {
      method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body,
    });
    assert.equal(res.status, expected, await res.text());
  }
  await upload('期限.md', '注文の受付期限は24時間');
  await upload('期限.md', '注文の受付期限は24時間');
  await upload('メモ.txt', 'OFF_ONLY');
  await upload('../invalid.md', 'bad', 400);
  await upload('.env', 'bad', 422);
  const all = await request<ProjectSource[]>('/sources');
  assert.equal(all.length, 4);
  assert.equal((await request<ProjectSource[]>(scoped('/sources'))).length, 1);
  const files = all.filter(i => i.kind === 'file');
  const previewRoute = '/project-analyses/preview';
  await request(scoped(previewRoute), 'POST', { inputs: files }, 404);
  await request(previewRoute, 'POST', { inputs: [] }, 400);
  assert.deepEqual(await request(previewRoute, 'POST', { inputs: files }),
    { reused: 0, analyzed: 2, files: 2, missing: 2, unreadable: 0 });
  assert.equal(projectCalls.length, 0);
  assert.deepEqual(await request('/project-analyses'), []);
  const runQuest = async (inputs: ProjectSource[]) => {
    const job = await request<AnalysisJob>('/project-analyses', 'POST', { inputs, title: '混合テスト', confirmed: true }, 202);
    const result = await request<Analysis>('/analyses/' + job.id);
    assert.ok(result.setId, result.error ?? '');
    assert.equal(result.repoId, null);
    assert.deepEqual(result.result?.coverage?.inputs, inputs);
    return result;
  };
  const mixedJob = await runQuest(all.filter(i => i.name !== 'メモ.txt'));
  assert.equal(new Set(projectCalls[0].map(s => s.id)).size, projectCalls[0].length);
  assert.ok(!JSON.stringify(projectCalls[0]).includes('OFF_ONLY'));
  assert.equal(new Set(mixedJob.result?.questions[0].evidence.map(e => e.input?.id)).size, 3);
  const fileJob = await runQuest(files);
  assert.equal(projectCalls[1].length, 2);
  assert.ok(projectCalls[1].every(s => s.input?.kind === 'file'));
  const start = await request<SessionReference>('/sets/' + fileJob.setId + '/start', 'POST');
  const fileSession = await request<Session>('/sessions/' + start.id);
  assert.equal(fileSession.origin.kind, 'project');
  assert.equal(fileSession.title, '混合テスト');
  const saved = await request<{id: string}>('/analyses/' + fileJob.id + '/checks', 'POST', { findingId: 'check' });
  assert.equal(store.discovery(saved.id, defaultProjectId).origin.kind, 'project');
  assert.equal((await request<unknown[]>('/project-analyses')).length, 2);
  await request(scoped('/analyses/' + fileJob.id), 'GET', undefined, 404);
  await request(scoped('/project-analyses'), 'POST', { inputs: files, confirmed: true }, 404);
  await request('/project-analyses', 'POST', { inputs: [], confirmed: true }, 400);
  await request('/project-analyses', 'POST', { inputs: files }, 400);
  await request('/project-analyses', 'POST', { inputs: [{...files[0], version: 'stale'}], confirmed: true }, 409);
  assert.equal(projectCalls.length, 2);
  await git(['push',join(remote,'public.git'),commit+':refs/heads/old']);
  await request(path+'/refresh','POST');
  const branchInput = {...all.find(s=>s.id===id)!, branch:'old', version:commit};
  const branchJob = await runQuest([branchInput]);
  assert.equal(branchJob.result?.questions[0].evidence[0].input?.version,commit);
  await request('/project-analyses','POST',{inputs:[{...branchInput,branch:'gone'}],confirmed:true},409);
  await request('/project-analyses','POST',{inputs:[branchInput],options:{count:21},confirmed:true},400);
  await request('/sources/'+id,'PATCH',{action:'trash'});
  await request('/project-analyses','POST',{inputs:[branchInput],confirmed:true},404);
  await request('/sources/'+id,'PATCH',{action:'restore'});
  const pinned = {...branchInput,branch:'main',pin:commit};
  await runQuest([pinned]);
  const preset = await request<{id:string}>('/source-sets','POST',{name:'比較',choices:[pinned,files[0]]});
  await request(scoped('/source-sets'),'POST',{id:preset.id,remove:true},404);
  const library = await request<{sets:{choices:ProjectSource[]}[]}>('/source-library');
  assert.equal(library.sets[0].choices[0].pin,commit);
  assert.equal(library.sets[0].choices[1].id,files[0].id);
  await request('/source-sets','POST',{id:preset.id,name:'比較',choices:files});
  await request('/source-sets','POST',{id:preset.id,remove:true});
});

test('optional comments are retained for all feedback types and can be reopened after completion', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'specquest-test-'));
  const { store } = makeApp({ dataDir });
  t.after(async () => { store.db.close(); await rm(dataDir, { recursive: true, force: true }); });
  const id = 'sample-quest';
  for (const [index, type] of ['Recognized', 'NewAwareness', 'RecognitionMismatch', 'Discomfort', 'Recognized'].entries()) {
    const { question } = store.session(id, defaultProjectId);
    assert.ok(question);
    const questionId = question.id;
    const correctIndex = sampleQuestions[index].correctIndex;
    store.answer(id, questionId, index === 1 ? (correctIndex + 1) % 4 : correctIndex, defaultProjectId);
    if (type === 'RecognitionMismatch') {
      assert.throws(() => store.recordFeedback(id, questionId, { type, recognition: '  ' }, defaultProjectId), /認識していた仕様/);
    }
    store.recordFeedback(id, questionId, {
      type,
      recognition: type === 'RecognitionMismatch' ? '異なるルールの認識でした。' : '',
      detail: index < 4 ? `コメント ${index + 1}` : '',
    }, defaultProjectId);
  }
  const finished = store.session(id, defaultProjectId);
  assert.equal(finished.complete, true);
  assert.deepEqual(finished.reflections.map(({ type, comment }) => [type, comment]), [
    ['Recognized', 'コメント 1'], ['NewAwareness', 'コメント 2'],
    ['RecognitionMismatch', 'コメント 3'], ['Discomfort', 'コメント 4'],
  ]);
  assert.equal(store.sets(defaultProjectId)[0].completedSession, id);
  assert.equal(store.db.prepare('SELECT count(*) AS count FROM feedback').get()?.count, 5);
  const discoveries = store.discoveries(defaultProjectId);
  assert.equal(discoveries.length, 5);
  const recognized = discoveries.filter(item => item.feedbackType === 'Recognized');
  assert.equal(recognized.length, 2);
  assert.ok(recognized.every(item => item.type === 'CorrectAnswer'));
  const incorrect = discoveries.find(({ type }) => type === 'IncorrectAnswer');
  assert.ok(incorrect);
  assert.equal(incorrect.feedbackType, 'NewAwareness');
  assert.equal(incorrect.question.id, sampleQuestions[1].id);
  store.db.prepare('DELETE FROM discoveries WHERE id IN (?, ?)').run(incorrect.id, recognized[0].id);
  for (let attempt = 0; attempt < 2; attempt++) {
    const reopened = makeApp({ dataDir });
    try {
      const recovered = reopened.store.discoveries(defaultProjectId);
      assert.equal(recovered.length, 5);
      assert.equal(recovered.find(({ type }) => type === 'IncorrectAnswer')?.question.id, incorrect.question.id);
    } finally { reopened.store.db.close(); }
  }
});

test('diagram sources are optional and reject external assets and directives', () => {
  assert.equal(readDiagram(null), undefined);
  assert.deepEqual(readDiagram(mermaidDiagram), mermaidDiagram);
  assert.deepEqual(readDiagram(plantUmlDiagram), plantUmlDiagram);
  assert.throws(() => readDiagram({ ...mermaidDiagram, source: 'flowchart LR\nA@{img: "photo.png"}' }), /画像/);
  assert.throws(() => readDiagram({ ...mermaidDiagram, source: '%%{init: {"securityLevel":"loose"}}%%\nflowchart LR\nA --> B' }), /ディレクティブ/);
  assert.throws(() => readDiagram({ ...plantUmlDiagram, source: '@startuml\n!include diagram.puml\n@enduml' }), /プリプロセッサ/);
  assert.throws(() => readDiagram({ ...plantUmlDiagram, source: '<svg/>' }), /外部リソース/);
});

test('existing SQLite repositories, analyses, sessions and discoveries migrate to the default project', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'specquest-project-migration-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const path = join(dataDir, 'legacy.sqlite');
  const old = new DatabaseSync(path);
  const timestamp = '2026-11-26T00:00:00.000Z';
  old.exec(`
    CREATE TABLE repositories (id TEXT PRIMARY KEY, url TEXT NOT NULL UNIQUE, defaultBranch TEXT NOT NULL, updatedAt TEXT NOT NULL);
    CREATE TABLE analyses (id TEXT PRIMARY KEY, repoId TEXT NOT NULL REFERENCES repositories(id), commitSha TEXT NOT NULL,
      fingerprint TEXT NOT NULL, state TEXT NOT NULL, sources TEXT NOT NULL, result TEXT, error TEXT, createdAt TEXT NOT NULL);
    CREATE TABLE quest_sets (id TEXT PRIMARY KEY, title TEXT NOT NULL, origin TEXT NOT NULL, questions TEXT NOT NULL,
      analysisId TEXT UNIQUE REFERENCES analyses(id), createdAt TEXT NOT NULL);
    CREATE TABLE sessions (id TEXT PRIMARY KEY, setId TEXT NOT NULL REFERENCES quest_sets(id), position INTEGER NOT NULL DEFAULT 0,
      complete INTEGER NOT NULL DEFAULT 0, startedAt TEXT NOT NULL);
    CREATE TABLE responses (sessionId TEXT NOT NULL REFERENCES sessions(id), questionId TEXT NOT NULL, selected INTEGER NOT NULL,
      PRIMARY KEY (sessionId, questionId));
    CREATE TABLE feedback (sessionId TEXT NOT NULL, questionId TEXT NOT NULL, type TEXT NOT NULL, recognition TEXT NOT NULL,
      detail TEXT NOT NULL, evidence TEXT NOT NULL, PRIMARY KEY (sessionId, questionId),
      FOREIGN KEY (sessionId, questionId) REFERENCES responses(sessionId, questionId));
    CREATE TABLE discoveries (id TEXT PRIMARY KEY, sessionId TEXT NOT NULL, questionId TEXT NOT NULL, status TEXT NOT NULL,
      cause TEXT, resolutionNote TEXT NOT NULL, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL,
      UNIQUE (sessionId, questionId), FOREIGN KEY (sessionId, questionId) REFERENCES feedback(sessionId, questionId));
  `);
  old.prepare('INSERT INTO repositories VALUES (?, ?, ?, ?)').run('legacy-repo', 'https://example.invalid/team/demo.git', 'main', timestamp);
  old.prepare('INSERT INTO analyses VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run('legacy-analysis', 'legacy-repo', 'legacy-sha',
    'legacy-fingerprint', 'succeeded', '[]', '{"findings":[],"questions":[]}', null, timestamp);
  old.prepare('INSERT INTO quest_sets VALUES (?, ?, ?, ?, ?, ?)').run('legacy-set', '既存Quest',
    '{"kind":"git","name":"team/demo","commit":"legacy-sha","url":"https://example.invalid/team/demo.git","repoId":"legacy-repo"}',
    JSON.stringify([sampleQuestions[0]]), 'legacy-analysis', timestamp);
  old.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?)').run('legacy-session', 'legacy-set', 1, 1, timestamp);
  old.prepare('INSERT INTO responses VALUES (?, ?, ?)').run('legacy-session', sampleQuestions[0].id, 1);
  old.prepare('INSERT INTO feedback VALUES (?, ?, ?, ?, ?, ?)').run('legacy-session', sampleQuestions[0].id, 'Discomfort', '', '既存コメント', '');
  old.prepare('INSERT INTO discoveries VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run('legacy-discovery', 'legacy-session',
    sampleQuestions[0].id, 'Pending', null, '', timestamp, timestamp);
  old.close();

  const store = new Store(path);
  try {
    assert.equal(store.project(defaultProjectId).repositoryCount, 1);
    assert.equal(store.repository('legacy-repo', defaultProjectId).defaultBranch, 'main');
    assert.equal(store.analysis('legacy-analysis', defaultProjectId).setId, 'legacy-set');
    assert.deepEqual(store.analysisInput('legacy-analysis', defaultProjectId).settings, defaultAnalysisSettings);
    assert.equal(store.session('legacy-session', defaultProjectId).reflections[0].comment, '既存コメント');
    const [discovery] = store.discoveries(defaultProjectId);
    assert.equal(discovery.id, 'legacy-discovery');
    assert.equal(discovery.priority, null);
    const other = store.saveProject({ name: '別のプロジェクト' });
    assert.deepEqual(store.sets(other.id), []);
    assert.deepEqual(store.db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally {
    store.db.close();
  }
});

test('existing repository exclusions merge into their project once', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'specquest-exclusion-migration-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const path = join(dataDir, 'legacy.sqlite');
  const legacy = new Store(path);
  const other = legacy.saveProject({ name: '別のプロジェクト' });
  legacy.saveRepository({ id: 'first', url: 'https://example.invalid/first.git' }, 'main', defaultProjectId);
  legacy.saveRepository({ id: 'second', url: 'https://example.invalid/second.git' }, 'main', defaultProjectId);
  legacy.db.exec('CREATE TABLE source_exclusions (repoId TEXT PRIMARY KEY REFERENCES repositories(id), rules TEXT NOT NULL)');
  const insert = legacy.db.prepare('INSERT INTO source_exclusions VALUES (?, ?)');
  insert.run('first', '[".gitignore","*.json"]');
  insert.run('second', '[".gitignore","src/generated/"]');
  legacy.db.close();

  const migrated = new Store(path);
  try {
    assert.deepEqual(migrated.sourceExclusions(defaultProjectId), ['.gitignore', '*.json', 'src/generated/']);
    assert.deepEqual(migrated.sourceExclusions(other.id), defaultExclusions);
    migrated.saveSourceExclusions(defaultProjectId, []);
  } finally {
    migrated.db.close();
  }

  const reopened = new Store(path);
  try {
    assert.deepEqual(reopened.sourceExclusions(defaultProjectId), []);
  } finally {
    reopened.db.close();
  }
});

test('diff analysis requires evidence of change and checks discrepancies only in the target', async () => {
  const sources: SelectedSource[] = (['before', 'after', 'context'] as const).map((side, index) => ({
    id: 'S' + index, path: index === 2 ? 'api.ts' : 'rule.md', kind: index === 2 ? 'code' : 'document',
    unit: 'line', values: [['12時間', '24時間', 'const limit = 12'][index]], start: 1, end: 1, total: 1, digest: String(index),
    revision: { side, commit: index === 0 ? 'old' : 'new', change: index === 2 ? undefined : 'modified' },
  }));
  const result = await generateRepositoryAnalysis(sources, defaultAnalysisSettings, async (_schema, prompt, raw) => {
    assert.match(prompt, /差分Quest/);
    const input = raw as { passages?: { id: string }[]; findings?: unknown[]; questions?: unknown[] };
    const finding = (id: string, kind: string, evidenceIds: string[]) => ({ id, kind, evidenceIds, title: id, detail: '取消期限' });
    const findings = [finding('change', 'Documented', ['before-P1', 'after-P2']),
      finding('conflict', 'Discrepancy', ['after-P2', 'context-P3']),
      finding('invalid', 'Discrepancy', ['before-P1', 'context-P3']),
      finding('same', 'Implemented', ['context-P3'])];
    if (input.passages) return { observations: findings };
    if (input.findings) {
      assert.equal(input.findings.length, 3);
      assert.equal(input.questions?.length, 1);
      return { findingIds: ['change', 'conflict', 'same'], questions: [{ index: 0, scope: 'external', supported: true }] };
    }
    return { findings, questions: ['change', 'same'].map(analysisId => ({ analysisId, prompt: '文書上の新しい期限は？',
      choices: ['6時間', '12時間', '24時間', '48時間'], correctIndex: 2, explanation: '文書では24時間に変更。' })) };
  });
  assert.deepEqual(result.questions[0].evidence.map(e => e.revision?.commit), ['old', 'new']);
  assert.deepEqual(result.omitted, { findings: 1, questions: 1 });
  assert.equal(result.findings.filter(f => f.kind === 'Discrepancy').length, 1);
});
