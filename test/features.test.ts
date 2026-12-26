import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../server/store.js';
import { FeatureMaps } from '../server/features.js';
import { exploreQuest } from '../server/analysis.js';
import { saveFile, collectInputs } from '../server/project-sources.js';
import { generateRepositoryAnalysis, previewCache } from '../server/repository-analysis.js';
import { defaultAnalysisSettings, defaultOptions } from '../shared/contracts.js';
import { makeApp } from '../server/index.js';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { run } from '../server/common.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

async function fake(_: object, __: string, data: unknown) {
  const { passages } = data as { passages: { id: string; text: string }[] };
  return {
    features: passages.map(({ id, text }) => ({
      name: text.split('は')[0],
      category: '注文管理',
      description: text,
      related: [],
      spec: text,
      passage: id,
    })),
  };
}
async function fixture() {
  const store = new Store(':memory:'),
    project = store.saveProject({ name: '機能テスト' }).id;
  const maps = new FeatureMaps(store, '', fake);
  await saveFile(store, project, '申請.md', Buffer.from('返品は7日以内'));
  await saveFile(store, project, '条件.md', Buffer.from('返品は未開封のみ'));
  await saveFile(store, project, '取消.md', Buffer.from('取消は出荷前のみ'));
  const extract = () => maps.extract(project, false, () => {}, new AbortController().signal);
  await extract();
  const read = () => maps.read(project);
  return { maps, project, store, extract, read };
}

test('feature cache, evidence, edits, split and merge survive updates without crossing projects', async (t) => {
  const { maps, store, project, extract, read } = await fixture();
  t.after(() => store.db.close());
  assert.equal(read().items.length, 2);
  const item = read().items.find((f) => f.name === '返品')!;
  const other = store.saveProject({ name: '別' }).id;
  assert.throws(() => maps.options(other, defaultOptions, [item.id]));
  assert.equal(item.facts.length, 2);
  assert.equal(item.facts[0].evidence.quote, item.facts[0].spec);
  const input = store.uploads(project)[2];
  await saveFile(store, project, input.name, Buffer.from('取消は配送前のみ'), input.id, input.version);
  await extract();
  assert.deepEqual(read().cache, { analyzed: 1, reused: 2, unreadable: 0 });
  const edit = (args: object) =>
    maps.edit(project, { id: item.id, category: '注文', description: '詳細', revision: read().revision, ...args });
  edit({ action: 'edit', name: '返品申請', excluded: true });
  assert.throws(() => maps.options(project, undefined, [item.id]));
  assert.throws(() => edit({ action: 'edit', name: '競合', revision: 0 }));
  const { id } = edit({ action: 'split', name: '返品条件', keys: [item.facts[0].key] });
  await extract();
  assert.equal(read().items.find((i) => i.id === id)?.facts.length, 1);
  assert.equal(read().items.find((i) => i.id === item.id)?.name, '返品申請');
  edit({ action: 'merge', ids: [item.id, id], name: '返品受付' });
  await extract();
  const merged = read().items.find((i) => i.id === item.id)!;
  assert.equal(merged.facts.length, 2);
  assert.ok(merged.history.includes(id!));
  store.db.prepare('insert into source_trash values (?,?)').run(project, input.id);
  await extract();
  assert.equal(read().items.find((i) => i.name === '取消')?.status, '削除候補');
  assert.equal(read().cache?.analyzed, 0);
});

test('feature and natural language scope affect extraction, review, cache keys and per-answer statistics', async (t) => {
  const { maps, store, project, read } = await fixture();
  t.after(() => store.db.close());
  const ids = read().items.map((f) => f.id);
  const options = maps.options(project, { ...defaultOptions, note: '期限に限定' }, ids);
  const { sources, coverage } = await collectInputs(store, '', project, store.uploads(project), '期限');
  coverage.options = options;
  const keys = new Set<string>();
  const result = await generateRepositoryAnalysis(
    sources,
    defaultAnalysisSettings,
    async (_, prompt, raw) => {
      assert.match(prompt, /期限に限定/);
      assert.match(prompt, /返品/);
      const data = raw as { passages?: { id: string }[]; observations: object[]; findings?: object[] };
      if (data.passages)
        return {
          observations: [{ kind: 'Documented', title: '返品', detail: '7日以内', evidenceIds: [data.passages[0].id] }],
        };
      if (data.findings)
        return {
          findingIds: ['a', 'b'],
          assignments: [
            { findingId: 'a', featureIds: [ids[0]] },
            { findingId: 'b', featureIds: ['invalid'] },
          ],
          questions: [0, 1].map((index) => ({ index, supported: true, scope: 'external' })),
        };
      return {
        findings: ['a', 'b'].map((id) => ({ ...data.observations[0], id })),
        questions: ['a', 'b'].map((analysisId) => ({
          analysisId,
          prompt: '期限は？' + analysisId,
          choices: ['a', 'b', 'c', 'd'],
          correctIndex: 0,
          explanation: '7日以内',
        })),
      };
    },
    coverage,
    {
      read: () => undefined,
      write: (key) => {
        keys.add(key);
      },
    },
  );
  assert.equal(result.questions.length, 1);
  assert.equal(previewCache(sources, defaultAnalysisSettings, (k) => keys.has(k), options).missing, 0);
  assert.ok(previewCache(sources, defaultAnalysisSettings, (k) => keys.has(k), defaultOptions).missing > 0);
  store.createAnalysis('run', null, '', 'a', sources, defaultAnalysisSettings, coverage, project);
  store.finishAndRegisterAnalysis('run', project, { ...result, coverage });
  const session = store.start(store.sets(project)[0].id, project);
  const q = store.session(session.id, project).question!;
  store.answer(session.id, q.id, 1, project);
  const rows = maps.views(project, read());
  assert.equal(rows[0].answers, 1);
  assert.equal(rows[0].correct, 0);
  assert.equal(rows[0].discoveries.length, 1);
  assert.equal(rows[1].answers, 0);
});

test('exploration reports searches and distinct files read without saving queries or excerpts', async (t) => {
  const { store, project } = await fixture();
  const dir = mkdtempSync(join(tmpdir(), 'quest-progress-'));
  t.after(() => {
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const { sources } = await collectInputs(store, '', project, store.uploads(project), '返品');
  const snapshot = join(dir, 'sources.json');
  writeFileSync(snapshot, JSON.stringify(sources));
  const calls = [
    { name: 'list_files' },
    { name: 'search_text', arguments: { query: '返品' } },
    { name: 'read_file', arguments: { sourceId: sources[0].id } },
    { name: 'read_file', arguments: { sourceId: sources[0].id } },
    { name: 'read_file', arguments: { sourceId: sources[1].id } },
    { name: 'read_file', arguments: { sourceId: 'missing' } },
  ];
  const input = calls.map((params, id) => JSON.stringify({ id, method: 'tools/call', params })).join('\n');
  await run(process.execPath, [new URL('../server/quest-tools.js', import.meta.url).pathname, snapshot], { input });
  assert.deepEqual(JSON.parse(readFileSync(snapshot + '.explored', 'utf8')), {
    searches: 1, filesRead: 2, lastAction: 'read_file', lastPath: sources[1].path,
  });
});

test('exploration retries invalid finding IDs once and verifies the replacement against the same sources', async (t) => {
  const { maps, store, project, read } = await fixture();
  t.after(() => store.db.close());
  const { sources } = await collectInputs(store, '', project, store.uploads(project), '返品');
  const featureId = read().items.find(f => f.name === '返品')!.id;
  const options = maps.options(project, defaultOptions, [featureId]);
  const source = sources[0];
  const draft = {
    findings: [{ id: 'F1', kind: 'Documented', title: '返品', detail: '返品は7日以内',
      evidence: [{ sourceId: source.id, start: 1, end: 1, quote: source.values[0] }] }],
    questions: [{ analysisId: 'F1', prompt: '返品期限は？', choices: ['7日', '8日', '9日', '10日'],
      correctIndex: 0, explanation: '返品は7日以内', diagram: null }],
  };
  const stages: string[] = [];
  let attempts = 0;
  const result = await exploreQuest(sources, defaultAnalysisSettings, options, p => stages.push(p.stage), undefined,
    async (_, prompt, data, settings, signal, snapshot) => {
      if (!snapshot) return { findingIds: ['F1'], assignments: [{ findingId: 'F1', featureIds: [featureId] }],
        questions: [{ index: 0, scope: 'external', supported: true }] };
      assert.equal(snapshot, sources);
      assert.match(prompt, /根拠がない項目は省略/);
      if (++attempts === 1) return { ...draft, findings: [{ ...draft.findings[0], id: featureId }] };
      assert.match(prompt, /前回の検証.*IDは1〜30文字/);
      return draft;
    });
  assert.equal(attempts, 2);
  assert.deepEqual(stages, ['exploring', 'retrying', 'reviewing']);
  assert.deepEqual(result.questions[0].featureIds, [featureId]);
  const codeSources = sources.map(source => ({ ...source, kind: 'code' as const }));
  const corrected = await exploreQuest(codeSources, defaultAnalysisSettings, options, undefined, undefined,
    async (_, prompt, data, settings, signal, snapshot) => {
      if (snapshot) return draft;
      const review = data as { findings: { kind: string }[] };
      assert.equal(review.findings[0].kind, 'Implemented');
      return { findingIds: ['F1'], assignments: [{ findingId: 'F1', featureIds: [featureId] }],
        questions: [{ index: 0, scope: 'external', supported: true }] };
    });
  assert.equal(corrected.questions[0].evidence[0].kind, 'code');
  attempts = 0;
  await assert.rejects(exploreQuest(sources, defaultAnalysisSettings, options, undefined, undefined, async () => {
    attempts++;
    return { ...draft, findings: [{ ...draft.findings[0], evidence: [] }] };
  }), /根拠が1〜4件必要/);
  assert.equal(attempts, 2);
});

test('empty or rejected drafts trigger one new search with relevant HTML help and verified citations', async () => {
  const options = { ...defaultOptions, features: [{ id: 'menu', name: '右クリックメニューの参照', category: '操作' }] };
  const quote = '右クリックメニューは設定画面で変更できます。';
  const sources = ['<dd>右クリックメニュー</dd>', '<title>右クリックメニュー</title>\n' + quote].map((s, i) => ({
    id: 'S' + i, path: 'help/' + i + '.html', kind: 'code' as const, unit: 'line' as const,
    start: 1, end: i+1, total: i+1, digest: String(i), values: s.split('\n'),
  }));
  for (const empty of [true, false]) {
    let drafts = 0;
    const result = await exploreQuest(sources, defaultAnalysisSettings, options, undefined, undefined,
      async (_, prompt, data, settings, signal, snapshot) => {
        if (!snapshot) return { findingIds: ['F1'], assignments: [{ findingId: 'F1', featureIds: ['menu'] }],
          questions: [{ index: 0, scope: 'external', supported: drafts === 2 }] };
        drafts++;
        const { hints } = data as { hints: { candidates: { sourceId: string }[] }[] };
        assert.equal(hints[0].candidates[0].sourceId, 'S1');
        assert.equal(snapshot[1].kind, 'document');
        if (empty && drafts === 1) return { findings: [], questions: [] };
        return {
          findings: [{ id: 'F1', kind: 'Documented', title: 'メニュー', detail: quote,
            evidence: [{ sourceId: 'S1', start: 2, end: 2, quote }] }],
          questions: [{ analysisId: 'F1', prompt: 'どこで変更できますか？',
            choices: ['設定画面', '印刷画面', '一覧画面', '編集画面'], correctIndex: 0, explanation: quote, diagram: null }],
        };
      });
    assert.equal(drafts, 2);
    assert.equal(result.questions.length, 1);
    assert.deepEqual(result.questions[0].featureIds, ['menu']);
    assert.equal(result.questions[0].evidence[0].kind, 'document');
  }
});

test('automatic extraction after upload requires opt-in', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'fm-test-'));
  const { app, store } = makeApp({ dataDir, featureAsk: fake });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => {
    server.close();
    store.db.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const url = 'http://127.0.0.1:' + addr.port + '/api/';
  const read = async () => (await fetch(url + 'features')).json();
  assert.equal((await read()).auto, false);
  const response = await fetch(url + 'features', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'auto', revision: 0, auto: true }),
  });
  assert.equal(response.status, 200);
  const upload = await fetch(url + 'uploads?name=a.md', {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: '返品は7日以内',
  });
  assert.equal(upload.status, 201);
  for (let i = 0; i < 40 && !(await read()).updated; i++) await delay(100);
  assert.equal((await read()).items[0].name, '返品');
});

test('overview sends one bounded request and keeps exact menu lines even after a long preamble', async (t) => {
  const store = new Store(':memory:');
  t.after(() => store.db.close());
  const project = store.saveProject({ name: '俯瞰' }).id;
  for (let i = 0; i < 24; i++)
    await saveFile(store, project, i + '.md', Buffer.from(('# ' + 'a'.repeat(180) + '\n').repeat(80)));
  const menu = '<NavLink href="/orders">注文管理</NavLink>';
  await saveFile(store, project, 'MainLayout.razor', Buffer.from('const x = 1;\n'.repeat(2000) + menu));
  let calls = 0;
  const maps = new FeatureMaps(store, '', async (_, __, raw) => {
    calls++;
    const { files, passages } = raw as { files: unknown[]; passages: { id: string; text: string }[] };
    assert.equal(files.length, 16);
    assert.ok(passages.reduce((n, p) => n + p.text.length, 0) <= 12000);
    return {
      features: [
        {
          name: '注文管理',
          category: '注文',
          description: '注文管理',
          related: [],
          spec: '注文管理を開く',
          passage: passages.find((p) => p.text === menu)!.id,
        },
      ],
    };
  });
  for (let i = 0; i < 2; i++) await maps.extract(project, false, () => {}, new AbortController().signal);
  assert.equal(calls, 1);
  assert.equal(maps.read(project).items[0].facts[0].evidence.start, 2001);
});
