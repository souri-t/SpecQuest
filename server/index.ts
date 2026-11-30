import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { mkdirSync, existsSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from './store.js';
import { Problem, requireThat, cleaned, fields } from './common.js';
import { generate, generateIssueDraft, readAnalysisSettings } from './analysis.js';
import { generateRepositoryAnalysis } from './repository-analysis.js';
import { Issues } from './issues.js';
import {
  normalizeUrl, refreshRepository, listBranches, listHistory, listTree, selectSources, readSourceExclusions, requireIncludedSources,
  collectRepositorySources, repositoryAnalysisScope,
} from './git.js';
import { defaultAnalysisSettings, defaultProjectId } from '../shared/contracts.js';
import type { AnalysisCoverage, AnalysisJob, AnalysisResult, AnalysisSettings, Repository, SelectedSource } from '../shared/contracts.js';
import { readDiagram, renderPlantUml } from './diagram.js';

interface AppOptions {
  dataDir: string;
  generateAnalysis?: (sources: SelectedSource[], settings: AnalysisSettings) => Promise<AnalysisResult>;
  analyzeRepository?: (sources: SelectedSource[], settings: AnalysisSettings) => Promise<AnalysisResult>;
  draftIssue?: typeof generateIssueDraft;
  issueFetch?: typeof fetch;
}

export function makeApp({ dataDir, generateAnalysis = generate, analyzeRepository = generateRepositoryAnalysis, draftIssue = generateIssueDraft, issueFetch }: AppOptions) {
  mkdirSync(dataDir, { recursive: true });
  const gitRoot = join(dataDir, 'git');
  mkdirSync(gitRoot, { recursive: true });
  const store = new Store(join(dataDir, 'specquest.sqlite'));
  const issues = new Issues(store, issueFetch);
  const app = express();
  const refreshes = new Set<string>();
  let analyzing = false;
  let activeDiagramRenders = 0;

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
  app.post('/api/diagrams/plantuml', async (req, res) => {
    const diagram = readDiagram(req.body);
    requireThat(diagram?.language === 'plantuml', 'PlantUMLの記述を入力してください。');
    requireThat(activeDiagramRenders < 6, '図の生成が混み合っています。少し待って再試行してください。', 429);
    activeDiagramRenders += 1;
    try {
      const svg = await renderPlantUml(diagram);
      res.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
      res.type('image/svg+xml').send(svg);
    } finally {
      activeDiagramRenders -= 1;
    }
  });
  app.get('/api/projects', (_req, res) => res.json(store.projects()));
  app.post('/api/projects', (req, res) => res.status(201).json(store.saveProject(req.body)));
  app.patch('/api/projects/:id', (req, res) => res.json(store.saveProject(req.body, req.params.id)));

  app.get('/api/projects/:id/source-exclusions', (req, res) => {
    const project = store.project(req.params.id);
    res.json({ rules: store.sourceExclusions(project.id) });
  });
  app.put('/api/projects/:id/source-exclusions', (req, res) => {
    const project = store.project(req.params.id);
    const rules = readSourceExclusions(req.body?.rules);
    store.saveSourceExclusions(project.id, rules);
    res.json({ rules });
  });

  function projectId(req: Pick<Request, 'query'>) {
    return store.project(req.query.project ?? defaultProjectId).id;
  }

  function repositoryFrom(req: Request<{ id: string }>) {
    return store.repository(req.params.id, projectId(req));
  }

  app.get('/api/repositories', (req, res) => res.json(store.repositories(projectId(req))));
  app.get('/api/repositories/:id/issue-settings', (req, res) => res.json(issues.repositorySettings(repositoryFrom(req))));
  app.put('/api/repositories/:id/issue-settings', (req, res) => res.json(issues.configure(repositoryFrom(req), req.body)));

  async function sync(repo: Pick<Repository, 'id' | 'url'>, rawBody: unknown, activeProject: string) {
    const body = fields(rawBody);
    const token = cleaned(body.token ?? '', 2048);
    const username = cleaned(body.username ?? '', 160);
    requireThat(!(token && !username), 'トークンを使う場合はGitのユーザー名も入力してください。');
    requireThat(!/[\r\n\0]/.test(token + username), '認証情報を確認してください。');
    requireThat(!refreshes.has(repo.id), '同じリポジトリの取得が進行中です。', 409);
    refreshes.add(repo.id);
    try {
      const defaultBranch = await refreshRepository(gitRoot, repo, token ? { token, username } : undefined);
      return store.saveRepository(repo, defaultBranch, activeProject);
    } finally {
      refreshes.delete(repo.id);
    }
  }

  app.post('/api/repositories', async (req, res) => {
    const activeProject = projectId(req);
    const url = normalizeUrl(req.body?.url);
    const id = store.repositoryByUrl(url, activeProject)?.id
      ?? createHash('sha256').update(activeProject).update('\0').update(url).digest('hex');
    res.status(201).json(await sync({ id, url }, req.body, activeProject));
  });
  app.post('/api/repositories/:id/refresh', async (req, res) => {
    const activeProject = projectId(req);
    res.json(await sync(store.repository(req.params.id, activeProject), req.body, activeProject));
  });
  app.get('/api/repositories/:id/branches', async (req, res) => {
    const repo = repositoryFrom(req);
    res.json({ defaultBranch: repo.defaultBranch, branches: await listBranches(gitRoot, repo.id) });
  });
  app.get('/api/repositories/:id/history', async (req, res) => {
    const repo = repositoryFrom(req);
    res.json(await listHistory(gitRoot, repo.id, req.query.commit));
  });
  app.get('/api/repositories/:id/tree', async (req, res) => {
    const project = projectId(req);
    const repo = store.repository(req.params.id, project);
    const { included, omitted } = await listTree(gitRoot, repo.id, req.query.commit, store.sourceExclusions(project));
    res.json({ included: included.map(({ blob: _blob, ...file }) => file), omitted });
  });
  app.post('/api/repositories/:id/preview', async (req, res) => {
    const project = projectId(req);
    const repo = store.repository(req.params.id, project);
    const preview = await selectSources(gitRoot, repo.id, req.body?.commit, req.body?.selections, store.sourceExclusions(project));
    requireIncludedSources(preview.sources, store.sourceExclusions(project));
    res.json(preview);
  });
  app.get('/api/repositories/:id/analysis-scope', async (req, res) => {
    const project = projectId(req);
    const repo = store.repository(req.params.id, project);
    res.json(await repositoryAnalysisScope(gitRoot, repo.id, req.query.commit, store.sourceExclusions(project)));
  });
  app.get('/api/repositories/:id/analyses', (req, res) => {
    const repo = repositoryFrom(req);
    res.json(store.listAnalyses(repo.id));
  });
  function startAnalysis(project: string, repoId: string, commit: string, sources: SelectedSource[], settings: AnalysisSettings, coverage?: AnalysisCoverage): AnalysisJob {
    requireIncludedSources(sources, store.sourceExclusions(project));
    const usesDefault = settings.model === defaultAnalysisSettings.model && settings.effort === defaultAnalysisSettings.effort;
    const fingerprint = createHash('sha256').update(JSON.stringify({
      commit, sources, settings: usesDefault ? undefined : settings, coverage, questionScope: 'external-v1',
    })).digest('hex');
    const existing = store.findAnalysis(repoId, fingerprint, Boolean(coverage));
    if (existing) return existing;
    requireThat(!analyzing, '別の解析が実行中です。完了してからお試しください。', 409);
    analyzing = true;
    try {
      const id = randomUUID();
      store.createAnalysis(id, repoId, commit, fingerprint, sources, settings, coverage);
      void (async () => {
        try {
          const result = coverage ? { ...await analyzeRepository(sources, settings), coverage } : await generateAnalysis(sources, settings);
          if (coverage) store.finishAndRegisterAnalysis(id, project, result);
          else store.finishAnalysis(id, result);
        } catch (error) {
          if (!(error instanceof Problem)) console.error('Analysis failed', fields(error).name);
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
    const project = projectId(req);
    const repo = store.repository(req.params.id, project);
    const { commit, selections, confirmed, settings } = fields(req.body);
    requireThat(confirmed === true, 'Codexへ送る資料を確認してください。');
    requireThat(typeof commit === 'string', 'コミットSHAが不正です。');
    const analysisSettings = readAnalysisSettings(settings);
    if (selections === undefined) {
      requireThat(!analyzing, '別の解析が実行中です。完了してからお試しください。', 409);
      const { sources, coverage } = await collectRepositorySources(gitRoot, repo.id, commit, store.sourceExclusions(project));
      res.status(202).json(startAnalysis(project, repo.id, commit, sources, analysisSettings, coverage));
      return;
    }
    const { sources } = await selectSources(gitRoot, repo.id, commit, selections, store.sourceExclusions(project));
    res.status(202).json(startAnalysis(project, repo.id, commit, sources, analysisSettings));
  });
  app.get('/api/analyses/:id', (req, res) => res.json(store.analysis(req.params.id, projectId(req))));
  app.get('/api/analyses/:id/registration', (req, res) => res.json(store.analysisRegistration(req.params.id, projectId(req))));
  app.post('/api/analyses/:id/registration', (req, res) => res.json(store.registerExistingAnalysis(req.params.id, projectId(req))));
  app.post('/api/analyses/:id/retry', (req, res) => {
    const project = projectId(req);
    const input = store.analysisInput(req.params.id, project);
    requireThat(input.state === 'failed' && req.body?.confirmed === true, '再送する資料を確認してください。');
    res.status(202).json(startAnalysis(project, input.repoId, input.commitSha, input.sources, input.settings, input.coverage));
  });
  app.post('/api/analyses/:id/approve', (req, res) => res.json(store.approve(req.params.id, req.body, projectId(req))));
  app.get('/api/sets', (req, res) => res.json(store.sets(projectId(req))));
  app.post('/api/sets/:id/start', (req, res) => res.json(store.start(req.params.id, projectId(req))));
  app.get('/api/sessions/:id', (req, res) => res.json(store.session(req.params.id, projectId(req))));
  app.put('/api/sessions/:id/questions/:question/answer', (req, res) => {
    res.json(store.answer(req.params.id, req.params.question, req.body?.selected, projectId(req)));
  });
  app.put('/api/sessions/:id/questions/:question/skip', (req, res) => {
    res.json(store.skip(req.params.id, req.params.question, projectId(req)));
  });
  app.put('/api/sessions/:id/questions/:question/feedback', (req, res) => {
    res.json(store.recordFeedback(req.params.id, req.params.question, req.body, projectId(req)));
  });
  app.get('/api/discoveries', (req, res) => res.json(store.discoveries(projectId(req))));
  app.patch('/api/discoveries/:id', (req, res) => res.json(store.updateDiscovery(req.params.id, req.body, projectId(req))));
  app.get('/api/discoveries/:id/issue', (req, res) => {
    const project = projectId(req);
    res.json(issues.status(store.discovery(req.params.id, project), project));
  });
  app.post('/api/discoveries/:id/issue/draft', async (req, res) => {
    const item = store.discovery(req.params.id, projectId(req));
    requireThat(req.body?.confirmed === true, 'Codexへの送信内容を確認してください。');
    requireThat(!analyzing, '別の解析が実行中です。完了してからお試しください。', 409);
    analyzing = true;
    try {
      res.json(await draftIssue(item));
    } finally {
      analyzing = false;
    }
  });
  app.post('/api/discoveries/:id/issue', async (req, res) => {
    const project = projectId(req);
    requireThat(req.body?.confirmed === true, 'Issueの投稿先と本文を確認してください。');
    res.json(await issues.post(store.discovery(req.params.id, project), project, req.body));
  });
  app.post('/api/discoveries/:id/issue/reconcile', async (req, res) => {
    const project = projectId(req);
    res.json(await issues.reconcile(store.discovery(req.params.id, project), project, req.body));
  });
  app.use('/api', (_req, res) => res.status(404).json({ error: '操作が見つかりません。' }));

  const dist = fileURLToPath(new URL('../../dist', import.meta.url));
  app.use(express.static(dist));
  app.get(/^\/(?:quest|repositories|discoveries|admin)?\/?$/, (_req, res) => {
    const index = join(dist, 'index.html');
    if (!existsSync(index)) return res.status(503).send('Run npm run build or use the Vite development server.');
    res.sendFile(index);
  });

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof Problem) return res.status(error.status).json({ error: error.message });
    const { type, name, code } = fields(error);
    if (type === 'entity.parse.failed') return res.status(400).json({ error: 'リクエストの形式が正しくありません。' });
    if (type === 'entity.too.large') return res.status(413).json({ error: '入力が大きすぎます。' });
    console.error(name, code ?? '');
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
