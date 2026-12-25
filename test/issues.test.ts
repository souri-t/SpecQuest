import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeApp } from '../server/index.js';
import { sampleQuestions } from '../server/sample.js';
import { defaultProjectId } from '../shared/contracts.js';
import type { DiscoveryIssues, IssueSettings } from '../shared/contracts.js';

test('repository-scoped Issue settings, draft, publication and recovery', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'specquest-issues-'));
  const providers = [
    { provider: 'github', git: 'https://github.com/team/one', root: 'https://api.github.com/repos/team/one/issues',
      link: 'https://github.com/team/one/issues/7', header: 'authorization', prefix: 'Bearer ', notes: '/comments' },
    { provider: 'gitlab', git: 'https://git.example/work/group/sub/two', base: 'https://git.example/work/api/v4',
      root: 'https://git.example/work/api/v4/projects/group%2Fsub%2Ftwo/issues', link: 'https://git.example/work/group/sub/two/-/issues/7',
      header: 'private-token', prefix: '', notes: '/notes' },
    { provider: 'gitea', git: 'https://forge.example/team/three', root: 'https://forge.example/api/v1/repos/team/three/issues',
      link: 'https://forge.example/team/three/issues/7', header: 'authorization', prefix: 'token ', notes: '/comments' },
  ] as const;
  const tokenName = (provider: string) => 'SPECQUEST_ISSUE_TOKEN_TEST_' + provider.toUpperCase();
  for (const { provider } of providers) {
    const name = tokenName(provider);
    const previous = process.env[name];
    process.env[name] = 'fixture-' + provider;
    t.after(() => { if (previous === undefined) delete process.env[name]; else process.env[name] = previous; });
  }
  const sent = { creates: 0, comments: 0 };
  let uncertainComment = '';
  let drafted = '';
  const draft = { title: '発送後の注文取消を確認する', body: '同じ条件で実装と仕様を確認する。' };
  const issueFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const target = providers.find(({ root }) => url === root || url.startsWith(root + '/'));
    assert.ok(target, url);
    assert.equal(new Headers(init?.headers).get(target.header), target.prefix + 'fixture-' + target.provider);
    assert.equal(init?.redirect, 'error');
    const path = url.slice(target.root.length);
    const issue = target.provider === 'gitlab' ? { iid: 7, web_url: target.link } : { number: 7, html_url: target.link };
    if (init.method === 'POST') {
      const payload = JSON.parse(String(init.body));
      if (path.endsWith(target.notes)) {
        sent.comments += 1;
        assert.match(payload.body, /<!-- specquest-issue:/);
        if (target.provider === 'gitlab') {
          uncertainComment = payload.body;
          throw new Error('fixture response lost after remote write');
        }
        return Response.json({ id: 8 }, { status: 201 });
      }
      assert.equal(path, '');
      sent.creates += 1;
      assert.equal(payload.title, draft.title);
      const body = target.provider === 'gitlab' ? payload.description : payload.body;
      assert.match(body, /同じ条件で実装と仕様を確認する。\n\n<!-- specquest-issue:/);
      return Response.json(issue, { status: 201 });
    }
    if (path === '/7') return Response.json(issue);
    if (path.startsWith('/7' + target.notes + '?')) return Response.json([{ body: uncertainComment }]);
    assert.fail('Unexpected Issue API request: ' + url);
  };

  const { app, store } = makeApp({ dataDir, issueFetch, draftIssue: async (item) => {
    drafted = item.id;
    assert.equal(item.origin.commit, 'a'.repeat(40));
    return draft;
  } });
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    store.db.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const origin = 'http://127.0.0.1:' + address.port + '/api';
  async function request<T = unknown>(path: string, method = 'GET', body?: object, expected = 200): Promise<T> {
    const response = await fetch(origin + path, { method,
      ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
    const result = await response.text();
    assert.equal(response.status, expected, result);
    assert.doesNotMatch(result, /fixture-(github|gitlab|gitea)/);
    return JSON.parse(result) as T;
  }

  const other = store.saveProject({ name: '別のプロジェクト' });
  for (const target of providers) {
    const id = target.provider;
    store.saveRepository({ id, url: target.git + '.git' }, 'main', defaultProjectId);
    store.createAnalysis(id, id, 'a'.repeat(40), id, []);
    store.finishAnalysis(id, { findings: [], questions: [{ ...sampleQuestions[2], analysisId: id }] });
    const { setId } = store.approve(id, { title: id, indexes: [0] }, defaultProjectId);
    const session = store.start(setId, defaultProjectId);
    const question = store.session(session.id, defaultProjectId).question;
    assert.ok(question);
    store.answer(session.id, question.id, 0, defaultProjectId);
    store.recordFeedback(session.id, question.id, { type: 'Discomfort' }, defaultProjectId);
    const discovery = store.discoveries(defaultProjectId).find((item) => item.sessionId === session.id);
    assert.ok(discovery);
    const path = '/discoveries/' + discovery.id + '/issue';
    const config = '/repositories/' + id + '/issue-settings';

    const settingsInput = { provider: id, apiBase: 'base' in target ? target.base : '', tokenEnv: tokenName(id) };
    await request(config + '?project=' + other.id, 'PUT', settingsInput, 404);
    await request(config, 'PUT', { ...settingsInput, apiBase: 'https://elsewhere.example' }, 400);
    const settings = await request<IssueSettings>(config, 'PUT', settingsInput);
    assert.equal(settings.tokenAvailable, true);
    const view = await request<DiscoveryIssues>(path);
    assert.equal(view.repository?.id, id);
    assert.ok(view.connectionId);
    await request(path + '/draft', 'POST', {}, 400);
    assert.deepEqual(await request(path + '/draft', 'POST', { confirmed: true }), draft);
    assert.equal(drafted, discovery.id);
    const post = { ...draft, connectionId: view.connectionId, confirmed: true, requestId: randomUUID(), issueNumber: null };
    await request(path, 'POST', { ...post, confirmed: false }, 400);
    await request(path + '?project=' + other.id, 'POST', post, 404);
    await request(path, 'POST', { ...post, connectionId: 'changed' }, 409);
    const created = await request<DiscoveryIssues>(path, 'POST', post);
    assert.deepEqual(created.link, { url: target.link, number: 7 });
    const linked = store.discovery(discovery.id, defaultProjectId);
    assert.equal(linked.issueNumber, 7);
    assert.equal(linked.issueKey, view.connectionId + ':7');
    const creates = sent.creates;
    await request(path, 'POST', post);
    await request(path, 'POST', { ...post, requestId: randomUUID() }, 409);
    assert.equal(sent.creates, creates);

    const comment = { ...post, requestId: randomUUID(), issueNumber: 7 };
    await request(path, 'POST', comment, id === 'gitlab' ? 502 : 200);
    if (id === 'gitlab') {
      assert.equal((await request<DiscoveryIssues>(path)).pending, true);
      const comments = sent.comments;
      await request(path, 'POST', comment, 409);
      await request(path, 'POST', { ...comment, requestId: randomUUID() }, 409);
      const recovered = await request<DiscoveryIssues>(path + '/reconcile', 'POST', {});
      assert.equal(recovered.pending, false);
      assert.equal(recovered.link?.url, target.link);
      assert.equal(sent.comments, comments);
    }
    const saved = await request<DiscoveryIssues>(path);
    assert.equal(saved.link?.url, target.link);
    assert.equal(saved.linkedToCurrentConnection, true);
  }
  assert.deepEqual(sent, { creates: 3, comments: 3 });
  store.createAnalysis('multi',null,'','multi',[],undefined,{inputs:[],files:0,testFiles:0,excludedFiles:0,unreadable:[]},defaultProjectId);
  store.finishAndRegisterAnalysis('multi',defaultProjectId,{coverage:{inputs:[],files:0,testFiles:0,excludedFiles:0,unreadable:[]},
    questions:[], findings:[{id:'unclear',title:'注文期限',detail:'要確認',kind:'Undetermined',evidence:sampleQuestions[0].evidence}]});
  const record = store.recordCheck('multi','unclear',defaultProjectId);
  const route = '/discoveries/'+record!.id+'/issue';
  await request('/issue-default','PUT',{id:'github'});
  assert.equal((await request<DiscoveryIssues>(route)).repository?.id,'github');
  await request(route+'?target=other','GET',undefined,404);
  const chosen = await request<DiscoveryIssues>(route+'?target=gitea');
  assert.equal(chosen.targets?.length,3);
  const data={...draft,target:'gitea',issueNumber:null,confirmed:true,connectionId:chosen.connectionId,requestId:randomUUID()};
  await request(route,'POST',{...data,target:'github'},409);
  assert.equal((await request<DiscoveryIssues>(route,'POST',data)).link?.url,providers[2].link);
  assert.equal((await request<DiscoveryIssues>(route)).repository?.id,'gitea');
  assert.equal((await request<DiscoveryIssues>(route+'?target=github')).linkedToCurrentConnection,false);
});
