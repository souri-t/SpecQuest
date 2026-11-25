import express from 'express';
import { mkdirSync, existsSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from './store.js';
import { Problem, requireThat, cleaned } from './common.js';
import { generate } from './analysis.js';
import { normalizeUrl, refreshRepository, listBranches, listHistory, listTree, selectSources } from './git.js';

export function makeApp({ dataDir, generateAnalysis = generate }) {
  mkdirSync(dataDir, { recursive: true });
  const gitRoot = join(dataDir, 'git');
  mkdirSync(gitRoot, { recursive: true });
  const store = new Store(join(dataDir, 'specquest.sqlite'));
  const app = express();
  const refreshes = new Set();
  let analyzing = false;

  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'no-referrer');
    res.set('X-Frame-Options', 'DENY');
    if (!/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(req.get('host') ?? '')) {
      return res.status(403).json({ error: 'ローカルアドレスで開いてください。' });
    }
    next();
  });
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!['GET', 'HEAD'].includes(req.method)) {
      const origin = req.get('origin');
      if ((origin && origin !== `http://${req.get('host')}`) || req.get('sec-fetch-site') === 'cross-site') {
        return res.status(403).json({ error: 'この操作はSpecQuestの画面から実行してください。' });
      }
      if (!req.is('application/json')) return res.status(415).json({ error: 'JSONで送信してください。' });
    }
    next();
  }, express.json({ limit: '128kb' }));

  app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));
  app.get('/api/repositories', (_req, res) => res.json(store.repositories()));

  async function sync(repo, body) {
    const token = cleaned(body?.token ?? '', 2048);
    const username = cleaned(body?.username ?? '', 160);
    requireThat(!(token && !username), 'トークンを使う場合はGitのユーザー名も入力してください。');
    requireThat(!/[\r\n\0]/.test(token + username), '認証情報を確認してください。');
    requireThat(!refreshes.has(repo.url), '同じリポジトリの取得が進行中です。', 409);
    refreshes.add(repo.url);
    try {
      const defaultBranch = await refreshRepository(gitRoot, repo, token ? { token, username } : undefined);
      return store.saveRepository(repo, defaultBranch);
    } finally {
      refreshes.delete(repo.url);
    }
  }

  app.post('/api/repositories', async (req, res) => {
    const url = normalizeUrl(req.body?.url);
    const id = createHash('sha256').update(url).digest('hex');
    res.status(201).json(await sync({ id, url }, req.body));
  });
  app.post('/api/repositories/:id/refresh', async (req, res) => res.json(await sync(store.repository(req.params.id), req.body)));
  app.get('/api/repositories/:id/branches', async (req, res) => {
    const repo = store.repository(req.params.id);
    res.json({ defaultBranch: repo.defaultBranch, branches: await listBranches(gitRoot, repo.id) });
  });
  app.get('/api/repositories/:id/history', async (req, res) => {
    const repo = store.repository(req.params.id);
    res.json(await listHistory(gitRoot, repo.id, req.query.commit));
  });
  app.get('/api/repositories/:id/tree', async (req, res) => {
    const repo = store.repository(req.params.id);
    const { included, omitted } = await listTree(gitRoot, repo.id, req.query.commit);
    res.json({ included: included.map(({ blob: _blob, ...file }) => file), omitted });
  });
  app.post('/api/repositories/:id/preview', async (req, res) => {
    const repo = store.repository(req.params.id);
    res.json(await selectSources(gitRoot, repo.id, req.body?.commit, req.body?.selections));
  });
  app.get('/api/repositories/:id/analyses', (req, res) => {
    const repo = store.repository(req.params.id);
    res.json(store.listAnalyses(repo.id));
  });
  function startAnalysis(repoId, commit, fingerprint, sources) {
    const existing = store.findAnalysis(repoId, fingerprint);
    if (existing) return existing;
    requireThat(!analyzing, '別の解析が実行中です。完了してからお試しください。', 409);
    analyzing = true;
    try {
      const id = randomUUID();
      store.createAnalysis(id, repoId, commit, fingerprint, sources);
      void (async () => {
        try {
          store.finishAnalysis(id, await generateAnalysis(sources));
        } catch (error) {
          if (!(error instanceof Problem)) console.error('Analysis failed', error.name);
          store.finishAnalysis(id, null, error instanceof Problem ? error.message : '解析中にエラーが発生しました。');
        } finally {
          analyzing = false;
        }
      })();
      return { id, state: 'running' };
    } catch (error) {
      analyzing = false;
      throw error;
    }
  }
  app.post('/api/repositories/:id/analyses', async (req, res) => {
    const repo = store.repository(req.params.id);
    const { commit, selections, confirmed } = req.body ?? {};
    requireThat(confirmed === true, 'Codexへ送る資料を確認してください。');
    const { sources } = await selectSources(gitRoot, repo.id, commit, selections);
    const fingerprint = createHash('sha256').update(JSON.stringify({ commit, sources })).digest('hex');
    res.status(202).json(startAnalysis(repo.id, commit, fingerprint, sources));
  });
  app.get('/api/analyses/:id', (req, res) => res.json(store.analysis(req.params.id)));
  app.post('/api/analyses/:id/retry', (req, res) => {
    const input = store.analysisInput(req.params.id);
    requireThat(input.state === 'failed' && req.body?.confirmed === true, '再送する資料を確認してください。');
    res.status(202).json(startAnalysis(input.repoId, input.commitSha, input.fingerprint, input.sources));
  });
  app.post('/api/analyses/:id/approve', (req, res) => res.json(store.approve(req.params.id, req.body)));
  app.get('/api/sets', (_req, res) => res.json(store.sets()));
  app.post('/api/sets/:id/start', (req, res) => res.json(store.start(req.params.id)));
  app.get('/api/sessions/:id', (req, res) => res.json(store.session(req.params.id)));
  app.put('/api/sessions/:id/questions/:question/answer', (req, res) => {
    res.json(store.answer(req.params.id, req.params.question, req.body?.selected));
  });
  app.put('/api/sessions/:id/questions/:question/feedback', (req, res) => {
    res.json(store.recordFeedback(req.params.id, req.params.question, req.body));
  });
  app.get('/api/discoveries', (_req, res) => res.json(store.discoveries()));
  app.patch('/api/discoveries/:id', (req, res) => res.json(store.updateDiscovery(req.params.id, req.body)));
  app.use('/api', (_req, res) => res.status(404).json({ error: '操作が見つかりません。' }));

  const dist = fileURLToPath(new URL('../dist', import.meta.url));
  app.use(express.static(dist));
  app.get(/^\/(?:quest|repositories|discoveries)?\/?$/, (_req, res) => {
    const index = join(dist, 'index.html');
    if (!existsSync(index)) return res.status(503).send('Run npm run build or use the Vite development server.');
    res.sendFile(index);
  });

  app.use((error, _req, res, _next) => {
    if (error instanceof Problem) return res.status(error.status).json({ error: error.message });
    if (error.type === 'entity.parse.failed') return res.status(400).json({ error: 'リクエストの形式が正しくありません。' });
    if (error.type === 'entity.too.large') return res.status(413).json({ error: '入力が大きすぎます。' });
    console.error(error.name, error.code ?? '');
    res.status(500).json({ error: '処理を完了できませんでした。' });
  });
  return { app, store };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { app } = makeApp({ dataDir: resolve(process.env.SPECQUEST_DATA ?? 'data') });
  const port = Number(process.env.PORT ?? 4173);
  const host = process.env.HOST ?? '127.0.0.1';
  app.listen(port, host, () => console.log(`SpecQuest listening on ${host}:${port}`));
}
