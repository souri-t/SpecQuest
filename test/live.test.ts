import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { Store } from '../server/store.js';
import { LiveQuests } from '../server/live.js';
import { collectInputs, saveFile } from '../server/project-sources.js';
import { defaultAnalysisSettings, defaultOptions, defaultProjectId } from '../shared/contracts.js';
import type { codexJson } from '../server/analysis.js';

test('one question at a time, session continuity, feedback, prefetch and source isolation', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'sq-live-'));
  const file = join(dir, 'test.sqlite');
  let store = new Store(file);
  t.after(() => {
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const project = defaultProjectId;
  const fixed = store.sets(project);
  const quote = '返品は7日以内です。';
  await saveFile(store, project, 'spec.md', Buffer.from(quote));
  const inputs = store.uploads(project);
  const { sources } = await collectInputs(store, dir, project, inputs, '返品');
  const calls: { thread?: string; history: { feedback: string }[]; knowledge: unknown[]; request: string }[] = [];
  let failure = '';
  const fake: typeof codexJson = async (_, __, raw, settings, signal, snapshot, progress, conversation) => {
    if (!snapshot) {
      const { questions } = raw as { questions: unknown[] };
      const supported = failure !== 'rejected';
      failure = '';
      return {
        findingIds: ['F1'],
        questions: questions.map((q, index) => ({ index, supported, scope: 'external' })),
      };
    }
    const data = raw as (typeof calls)[number];
    calls.push({ ...data, thread: conversation?.thread });
    assert.ok(conversation);
    conversation.thread ??= 'thread-' + calls.length;
    if (failure === 'empty') {
      failure = '';
      return { findings: [], questions: [] };
    }
    return {
      findings: [
        {
          id: 'F1',
          kind: 'Documented',
          title: '返品',
          detail: quote,
          evidence: [{ sourceId: 'S1', start: 1, end: 1, quote: snapshot[0].values[0] }],
        },
      ],
      questions:
        data.request === '期限は？'
          ? []
          : [
              {
                analysisId: 'F1',
                prompt: '返品期限は？' + calls.length,
                choices: ['7日', '8日', '9日', '10日'],
                correctIndex: 0,
                explanation: quote,
                diagram: null,
              },
            ],
    };
  };
  let service = new LiveQuests(store, dir, fake);
  const create = () =>
    service.create(project, '返品', inputs, sources, defaultOptions, defaultAnalysisSettings, 0, true);
  const { id } = create();
  const view = async (key = id) => {
    for (let i = 0; i < 20; i++) {
      const v = await service.view(project, key, true);
      if (!v.job) {
        assert.equal(v.error, undefined);
        return v;
      }
      await setImmediate();
    }
    throw new Error('job did not settle');
  };
  const act = async (action: string, body: object = {}) => {
    const v = await view();
    service.action(project, id, { action, revision: v.revision, ...body });
    return view();
  };
  const first = await view();
  assert.ok(first.current && !('correctIndex' in first.current));
  const questionId = first.current.id;
  const answered = await act('answer', { questionId, selected: 1 });
  assert.equal(answered.ready, true);
  assert.equal(answered.answered, 1);
  assert.equal(answered.discoveries, 1);
  assert.equal(calls[1].thread, 'thread-1');
  assert.equal(store.discoveries(project).length, 1);
  await act('feedback', { questionId, type: 'Discomfort', detail: '確認したい' });
  assert.equal(calls.at(-1)?.history[0].feedback, 'Discomfort');
  const next = await act('next');
  assert.equal(next.current?.prompt, '返品期限は？3');
  assert.equal(calls.length, 3);
  await act('pause');
  store.db.close();
  store = new Store(file);
  service = new LiveQuests(store, dir, fake);
  assert.deepEqual(store.sets(project), fixed);
  await assert.rejects(service.view('other', id, true));
  assert.equal((await act('resume')).current?.id, next.current?.id);
  await act('prefetch', { value: false });
  await act('answer', { questionId: next.current?.id, selected: 0 });
  const chat = await act('chat', { text: '期限は？' });
  assert.equal(chat.messages[0].answer, quote);
  assert.equal(calls.at(-1)?.thread, 'thread-1');
  assert.ok((await act('log', { index: 0 })).messages[0].discoveryId);
  await act('end');
  assert.equal(service.list(project)[0].correct, 1);
  await view(create().id);
  assert.equal(calls.at(-1)?.thread, undefined);
  assert.ok(calls.at(-1)?.knowledge.length);
  for (const mode of ['empty', 'rejected']) {
    failure = mode;
    const before: number = calls.length;
    const recovered = await view(create().id);
    assert.ok(recovered.current);
    assert.equal(calls.length, before + 2);
    assert.equal(calls.at(-1)?.thread, 'thread-' + (before + 1));
  }
  await saveFile(store, project, 'spec.md', Buffer.from('返品は10日以内です。'), inputs[0].id, inputs[0].version);
  assert.equal((await view()).changed, true);
  const updated = store.uploads(project);
  const fresh = await collectInputs(store, dir, project, updated, '更新');
  await view(
    service.create(project, '更新', updated, fresh.sources, defaultOptions, defaultAnalysisSettings, 0, false).id,
  );
  assert.equal(calls.at(-1)?.knowledge.length, 0);
  assert.equal(calls.at(-1)?.thread, undefined);
});
