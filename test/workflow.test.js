import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:https';
import { readFile, writeFile, mkdtemp, mkdir, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { makeApp } from '../server/index.js';
import { run, Problem } from '../server/common.js';
import { validateAnalysis } from '../server/analysis.js';

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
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

async function fixture(root) {
  const work = join(root, 'work');
  const remote = join(root, 'remote');
  const docx = join(root, 'docx');
  await Promise.all([mkdir(join(work, 'docs'), { recursive: true }), mkdir(join(work, 'src'), { recursive: true }),
    mkdir(remote), mkdir(join(docx, 'word'), { recursive: true }).then(() => mkdir(join(docx, '_rels')))]);
  await Promise.all([
    writeFile(join(work, 'docs/spec.md'), '# 注文\n発送済みの注文はキャンセルできません。\n'),
    writeFile(join(work, 'src/cancel.js'), 'export const canCancel = (status) => status === "shipped";\n'),
    writeFile(join(work, 'docs/guide.pdf'), pdf()),
    writeFile(join(work, '.env'), 'FIXTURE_ONLY=discard\n'),
    symlink('../src/cancel.js', join(work, 'docs/linked.md')),
    writeFile(join(docx, '[Content_Types].xml'),
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    writeFile(join(docx, '_rels/.rels'),
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
    writeFile(join(docx, 'word/document.xml'),
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Word evidence</w:t></w:r></w:p></w:body></w:document>'),
  ]);
  await run('zip', ['-q', '-r', join(work, 'docs/guide.docx'), '.'], { cwd: docx });
  const git = (args) => run('git', ['-c', 'user.name=SpecQuest Test', '-c', 'user.email=test@example.invalid', ...args], { cwd: work });
  await git(['init', '-b', 'main', '--template=']);
  await git(['add', '.']);
  await git(['commit', '-m', 'Initial rules']);
  const commit = (await git(['rev-parse', 'HEAD'])).toString().trim();
  for (const name of ['public.git', 'private.git']) await git(['clone', '--bare', '.', join(remote, name)]);
  return { work, remote, git, commit };
}

async function httpsGit(root, remote) {
  const cert = join(root, 'cert.pem');
  const key = join(root, 'key.pem');
  await run('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert,
    '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=IP:127.0.0.1']);
  const expected = 'Basic ' + Buffer.from('reader:fixture-read-token').toString('base64');
  const server = createServer({ cert: await readFile(cert), key: await readFile(key) }, async (req, res) => {
    try {
      const url = new URL(req.url, 'https://localhost');
      if (url.pathname.startsWith('/private.git/') && req.headers.authorization !== expected) {
        res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="SpecQuest fixture"' }).end();
        return;
      }
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const input = Buffer.concat(chunks);
      const cgi = await run('git', ['http-backend'], { input, env: {
        ...process.env, GIT_PROJECT_ROOT: remote, GIT_HTTP_EXPORT_ALL: '1',
        REQUEST_METHOD: req.method, PATH_INFO: url.pathname, QUERY_STRING: url.search.slice(1),
        CONTENT_TYPE: req.headers['content-type'] ?? '', CONTENT_LENGTH: String(input.length),
        HTTP_GIT_PROTOCOL: req.headers['git-protocol'],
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

function makeResult(sources) {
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
        choices: ['許可する', '拒否する', '返金する', '保留する'], correctIndex: 1, explanation: '仕様書は発送後のキャンセルを拒否します。' },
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
  const dataDir = join(root, 'data');
  const { app, store } = makeApp({ dataDir, generateAnalysis: async (sources) => {
    runs += 1;
    if (runs === 1) throw new Problem(429, 'テスト上の利用上限');
    return validateAnalysis(makeResult(sources), sources);
  } });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => { server.close(); store.db.close(); });
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  async function request(path, method = 'GET', body, expected = 200) {
    const response = await fetch(origin + '/api' + path, {
      method, ...(method === 'GET' ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) }),
    });
    const result = await response.json();
    assert.equal(response.status, expected, JSON.stringify(result));
    return result;
  }
  const { id } = await request('/repositories', 'POST', { url: target.base + '/public.git' }, 201);
  await request('/repositories', 'POST', { url: target.base + '/private.git' }, 422);
  const privateRepo = await request('/repositories', 'POST', { url: target.base + '/private.git',
    username: 'reader', token: 'fixture-read-token' }, 201);
  assert.ok(!JSON.stringify(await request('/repositories')).includes('fixture-read-token'));
  await request('/repositories/' + privateRepo.id + '/refresh', 'POST', { username: 'reader', token: 'invalid' }, 422);
  const path = '/repositories/' + id;
  assert.deepEqual((await request(path + '/branches')).branches, [{ name: 'main', commit }]);
  assert.equal((await request(path + '/history?commit=' + commit))[0].commit, commit);
  const tree = await request(path + '/tree?commit=' + commit);
  assert.deepEqual(tree.included.map((item) => item.path), ['docs/guide.docx', 'docs/guide.pdf', 'docs/spec.md', 'src/cancel.js']);
  assert.deepEqual(tree.omitted.map((item) => item.path), ['.env', 'docs/linked.md']);
  const selections = [{ path: 'docs/spec.md', start: 2, end: 2 }, { path: 'src/cancel.js', end: 1 },
    { path: 'docs/guide.pdf' }, { path: 'docs/guide.docx' }];
  const { sources } = await request(path + '/preview', 'POST', { commit, selections });
  assert.match(sources[2].values[0], /PDF evidence/);
  assert.equal(sources[2].unit, 'page');
  assert.match(sources[3].values[0], /Word evidence/);
  const invalid = makeResult(sources);
  invalid.findings[0].evidence[0].quote = '存在しない引用';
  assert.throws(() => validateAnalysis(invalid, sources), /根拠/);
  await request(path + '/analyses', 'POST', { commit, selections }, 400);
  const failure = await request(path + '/analyses', 'POST', { commit, selections, confirmed: true }, 202);
  const failed = await request('/analyses/' + failure.id);
  assert.equal(failed.state, 'failed');
  assert.match(failed.error, /利用上限/);
  const job = await request('/analyses/' + failure.id + '/retry', 'POST', { confirmed: true }, 202);
  const analysis = await request('/analyses/' + job.id);
  assert.equal(analysis.state, 'succeeded');
  assert.equal(analysis.result.findings[1].evidence.length, 2);
  assert.equal((await request(path + '/analyses', 'POST', { commit, selections, confirmed: true }, 202)).id, job.id);
  assert.equal(runs, 2);
  const approved = await request('/analyses/' + job.id + '/approve', 'POST', { indexes: [0], title: '注文' });
  assert.deepEqual(await request('/analyses/' + job.id + '/approve', 'POST', { indexes: [0], title: '注文' }), approved);
  const session = await request('/sets/' + approved.setId + '/start', 'POST');
  const { question } = await request('/sessions/' + session.id);
  assert.ok(!('correctIndex' in question));
  const questionUrl = '/sessions/' + session.id + '/questions/' + question.id;
  await request(questionUrl + '/answer', 'PUT', { selected: 1 });
  await request(questionUrl + '/feedback', 'PUT', { type: 'Discomfort' });
  await request(questionUrl + '/feedback', 'PUT', { type: 'Discomfort' });

  await writeFile(join(work, 'docs/spec.md'), '# 注文\n発送後もキャンセルできます。\n');
  await git(['commit', '-am', 'Update specification']);
  const updated = (await git(['rev-parse', 'HEAD'])).toString().trim();
  await git(['push', join(remote, 'public.git'), 'main']);
  await request(path + '/refresh', 'POST');
  assert.equal((await request(path + '/branches')).branches[0].commit, updated);
  const items = await request('/discoveries');
  assert.equal(items.length, 1);
  assert.equal(items[0].origin.commit, commit);
  assert.match(items[0].question.evidence[0].quote, /できません/);
  const discovery = '/discoveries/' + items[0].id;
  await request(discovery, 'PATCH', { status: 'Resolved' }, 400);
  assert.equal((await request(discovery, 'PATCH', { status: 'Resolved', cause: 'ImplementationMismatch',
    resolutionNote: '実装を仕様に合わせました。' })).status, 'Resolved');

  const reopened = makeApp({ dataDir });
  try { assert.equal(reopened.store.discoveries()[0].status, 'Resolved'); }
  finally { reopened.store.db.close(); }
});

test('recognition feedback is persisted independently; only findings enter the log', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'specquest-test-'));
  const { store } = makeApp({ dataDir });
  t.after(async () => { store.db.close(); await rm(dataDir, { recursive: true, force: true }); });
  const id = 'sample-quest';
  for (const [index, type] of ['Recognized', 'NewAwareness', 'RecognitionMismatch', 'Discomfort', 'Recognized'].entries()) {
    const questionId = store.session(id).question.id;
    store.answer(id, questionId, index % 4);
    if (type === 'RecognitionMismatch') {
      assert.throws(() => store.recordFeedback(id, questionId, { type, recognition: '  ' }), /認識していた仕様/);
    }
    store.recordFeedback(id, questionId, { type, recognition: type === 'RecognitionMismatch' ? '異なるルールの認識でした。' : '' });
  }
  assert.equal(store.session(id).complete, true);
  assert.equal(store.db.prepare('SELECT count(*) AS count FROM feedback').get().count, 5);
  assert.equal(store.discoveries().length, 2);
});
