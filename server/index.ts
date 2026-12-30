import { FeatureMaps } from './features.js';
import { overviewSources } from './feature-overview.js';
import { LiveQuests } from './live.js';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { mkdirSync, existsSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { collectInputs, projectSources, saveFile } from './project-sources.js';
import { Store } from './store.js';
import { Problem, requireThat, cleaned, fields } from './common.js';
import { codexJson, exploreQuest, generate, generateIssueDraft, readAnalysisSettings } from './analysis.js';
import { generateRepositoryAnalysis, previewCache } from './repository-analysis.js';
import { Issues } from './issues.js';
import {
  normalizeUrl, refreshRepository, listBranches, listHistory, listTree, selectSources, readSourceExclusions, readDocumentFolders, readFeaturePaths, requireIncludedSources,
  collectRepositorySources, repositoryAnalysisScope,
} from './git.js';
import { defaultAnalysisSettings, defaultProjectId } from '../shared/contracts.js';
import type { AnalysisCoverage, AnalysisJob, AnalysisProgress, AnalysisSettings, Repository, SelectedSource } from '../shared/contracts.js';
import { readDiagram, renderPlantUml } from './diagram.js';

interface AppOptions {
  featureAsk?: typeof codexJson;
  liveAsk?: typeof codexJson;
  dataDir: string;
  generateAnalysis?: typeof generate;
  analyzeRepository?: typeof generateRepositoryAnalysis;
  draftIssue?: typeof generateIssueDraft;
  issueFetch?: typeof fetch;
}

export function makeApp({ dataDir, featureAsk, liveAsk, generateAnalysis = generate, analyzeRepository = generateRepositoryAnalysis, draftIssue = generateIssueDraft, issueFetch }: AppOptions) {
  mkdirSync(dataDir, { recursive: true });
  const gitRoot = join(dataDir, 'git');
  mkdirSync(gitRoot, { recursive: true });
  const store = new Store(join(dataDir, 'specquest.sqlite'));
  const issues = new Issues(store, issueFetch);
  const app = express();
  const refreshes = new Set<string>();
  let analyzing = false;
  type ActiveJob = { controller: AbortController; startedAt: number; progress?: AnalysisProgress };
  const jobs = new Map<string, ActiveJob>();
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
      if (!req.is('application/json') && !(req.path === '/uploads' && req.is('application/octet-stream'))) return res.status(415).json({ error: 'JSONで送信してください。' });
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
    res.json({ rules: store.sourceExclusions(project.id), documentFolders: store.documentFolders(project.id), featurePaths: store.featurePaths(project.id) });
  });
  app.put('/api/projects/:id/source-exclusions', (req, res) => {
    const project = store.project(req.params.id);
    const rules = readSourceExclusions(req.body?.rules);
    const documentFolders = req.body?.documentFolders === undefined ? store.documentFolders(project.id) : readDocumentFolders(req.body.documentFolders);
    const featurePaths = req.body?.featurePaths === undefined ? store.featurePaths(project.id) : readFeaturePaths(req.body.featurePaths);
    store.transaction(() => {
      store.saveSourceExclusions(project.id, rules);
      store.saveDocumentFolders(project.id, documentFolders, featurePaths);
    });
    scheduleMap(project.id);
    res.json({ rules, documentFolders, featurePaths });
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
      const saved=store.saveRepository(repo, defaultBranch, activeProject);
      scheduleMap(activeProject);
      return saved;
    } finally {
      refreshes.delete(repo.id);
    }
  }

  app.post('/api/repositories', async (req, res) => {
    const activeProject = projectId(req);
    const url = normalizeUrl(req.body?.url);
    const id = store.repositoryByUrl(url, activeProject)?.id
      ?? createHash('sha256').update(activeProject).update('\0').update(url).digest('hex');
    requireThat(!store.archived(activeProject,id), 'このリポジトリはゴミ箱から復元してください。',409);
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
    const { included, omitted } = await listTree(gitRoot, repo.id, req.query.commit, store.sourceExclusions(project), store.documentFolders(project));
    res.json({ included: included.map(({ blob: _blob, ...file }) => file), omitted });
  });
  app.post('/api/repositories/:id/preview', async (req, res) => {
    const project = projectId(req);
    const repo = store.repository(req.params.id, project);
    const preview = await selectSources(gitRoot, repo.id, req.body?.commit, req.body?.selections, store.sourceExclusions(project), store.documentFolders(project));
    requireIncludedSources(preview.sources, store.sourceExclusions(project));
    res.json(preview);
  });
  app.get('/api/repositories/:id/analysis-scope', async (req, res) => {
    const project = projectId(req);
    const repo = store.repository(req.params.id, project);
    res.json(await repositoryAnalysisScope(gitRoot, repo.id, req.query.commit, store.sourceExclusions(project), req.query.baseCommit, store.documentFolders(project)));
  });
  app.get('/api/repositories/:id/analyses', (req, res) => {
    const repo = repositoryFrom(req);
    res.json(store.listAnalyses(repo.id));
  });
  const maps=new FeatureMaps(store,gitRoot,featureAsk);
  const live = new LiveQuests(store, gitRoot, liveAsk);
  app.get('/api/live', (req, res) => res.json(live.list(projectId(req))));
  app.get('/api/live/:id', async (req, res) => {
    res.json(await live.view(projectId(req), req.params.id, req.query.poll !== '1'));
  });
  app.post('/api/live/:id', async (req, res) => {
    const project = projectId(req);
    live.action(project, req.params.id, fields(req.body));
    res.json(await live.view(project, req.params.id, false));
  });
  app.post('/api/live', async (req, res) => {
    const project = projectId(req);
    const body = fields(req.body);
    requireThat(body.confirmed === true, 'Codexへ送る資料を確認してください。');
    const settings = readAnalysisSettings(body.settings);
    const options = maps.options(project, body.options, body.featureIds);
    const title = cleaned(body.title ?? '', 100) || (options.features?.map(f=>f.name).join('・') ||
      options.note || store.project(project).name).slice(0, 100);
    const { sources, coverage } = await collectInputs(store, gitRoot, project, body.inputs, title);
    res.status(201).json(live.create(project, title, coverage.inputs!, sources, options, settings, body.goal ?? 0, body.prefetch === true));
  });
  const mapJobs=new Map<string,{progress:string;controller:AbortController}>();
  const mapErrors=new Map<string,string>();
  const pendingMaps=new Map<string,NodeJS.Timeout>();
  function scheduleMap(project:string) {
    clearTimeout(pendingMaps.get(project));
    pendingMaps.delete(project);
    if(!maps.read(project).auto)return;
    const timer=setTimeout(()=>{
      pendingMaps.delete(project);
      if(analyzing) return scheduleMap(project);
      if(maps.read(project).auto)startMap(project);
    },1500);
    pendingMaps.set(project,timer.unref());
  }
  function startMap(project:string,force=false) {
    requireThat(!analyzing,'別の解析が実行中です。',409);
    analyzing=true;
    const job={progress:'情報源を確認中',controller:new AbortController()};
    mapJobs.set(project,job);
    mapErrors.delete(project);
    void maps.extract(project,force,s=>job.progress=s,job.controller.signal)
      .catch(e=>mapErrors.set(project,job.controller.signal.aborted?'解析を中断しました。':e instanceof Problem?e.message:'機能の抽出に失敗しました。'))
      .finally(()=>{mapJobs.delete(project);analyzing=false;});
  }
  app.get('/api/features',async(req,res)=>{
    const project=projectId(req);
    const {inputs,stamp}=await maps.snapshot(project);
    const state=maps.read(project);
    res.json({...state,inputs,stale:stamp!==state.stamp,items:maps.views(project,state),
      progress:mapJobs.get(project)?.progress,error:mapErrors.get(project)});
  });
  app.get('/api/features/scope', async (req,res) => {
    const project = projectId(req);
    const { inputs, stamp } = await maps.snapshot(project);
    const controller = new AbortController();
    res.on('close', () => controller.abort());
    const { scope } = await overviewSources(store, gitRoot, project, inputs, controller.signal);
    requireThat((await maps.snapshot(project)).stamp === stamp, '情報源が変更されました。再確認してください。', 409);
    res.json(scope);
  });
  app.post('/api/features', (req,res)=>{
    const project=projectId(req);
    if(req.body?.cancel===true) mapJobs.get(project)?.controller.abort();
    else {
      requireThat(req.body?.confirmed===true,'Codexへ送る資料を確認してください。');
      startMap(project,req.body.force===true);
    }
    res.status(202).json({ok:true});
  });
  app.patch('/api/features',(req,res)=>{
    const project=projectId(req);
    requireThat(!mapJobs.has(project),'解析が終わるまでお待ちください。',409);
    const result=maps.edit(project,fields(req.body));
    if(req.body.action==="auto")scheduleMap(project);
    res.json(result);
  });
  app.get('/api/sources', async (req, res) => res.json(await projectSources(store, gitRoot, projectId(req))));
  app.post('/api/uploads', express.raw({ type: 'application/octet-stream', limit: '8mb' }), async (req, res) => {
    await saveFile(store, projectId(req), req.query.name, req.body, req.query.replace, req.query.version);
    scheduleMap(projectId(req));
    res.status(201).json({ saved: true });
  });
  app.get('/api/source-library', async (req,res) => {
    const project = projectId(req);
    const repos = store.repositories(project,true);
    const trash = [...repos.map(r => ({ id:r.id, name:r.url })), ...store.uploads(project)].filter(s => store.archived(project,s.id));
    const branches = Object.fromEntries(await Promise.all(store.repositories(project).map(async r =>
      [r.id, await listBranches(gitRoot,r.id).catch(() => [])])));
    const sets = store.db.prepare('SELECT id,name,choices FROM source_sets WHERE project=? ORDER BY name').all(project)
      .map(row => ({ ...row, choices:JSON.parse(String(row.choices)) }));
    res.json({trash,branches,sets});
  });
  app.patch('/api/sources/:id', (req,res) => {
    const project = projectId(req), id = req.params.id;
    requireThat([...store.repositories(project,true), ...store.uploads(project)].some(s => s.id === id),'情報源が見つかりません。',404);
    const {action,name} = fields(req.body);
    if (action === 'trash') store.db.prepare('INSERT OR IGNORE INTO source_trash VALUES (?,?)').run(project,id);
    else if (action === 'restore') store.db.prepare('DELETE FROM source_trash WHERE project=? AND source=?').run(project,id);
    else {
      const old = store.upload(project,id);
      if (action === 'rename') {
        const path = cleaned(name,255);
        requireThat(path && !/[\\/\x00-\x1f]/.test(path) && path.split('.').pop() === old.path.split('.').pop(),'拡張子を変えずに名前を入力してください。');
        store.replaceUpload(project,id,req.body.version,{...old,path});
      } else {
        const row = store.db.prepare('SELECT content FROM upload_versions WHERE file=? AND digest=? AND name=?')
          .get(id,cleaned(req.body.digest,64),cleaned(name,255));
        requireThat(action === 'revert' && row,'過去の版が見つかりません。',404);
        store.replaceUpload(project,id,req.body.version,JSON.parse(String(row.content)));
      }
    }
    scheduleMap(project);
    res.json({ok:true});
  });
  app.get('/api/sources/:id/file', (req,res) => {
    const source = store.upload(projectId(req),req.params.id);
    const versions = store.db.prepare('SELECT digest AS version,name,saved FROM upload_versions WHERE file=? ORDER BY saved DESC').all(req.params.id);
    res.json({versions, text:source.values.join('\n')});
  });
  app.post('/api/source-sets', async (req,res) => {
    const project = projectId(req);
    const body = fields(req.body);
    const id = body.id === undefined ? randomUUID() : cleaned(body.id,100);
    if (body.id !== undefined) requireThat(store.db.prepare('SELECT 1 FROM source_sets WHERE id=? AND project=?').get(id,project),'セットが見つかりません。',404);
    if (body.remove === true) store.db.prepare('DELETE FROM source_sets WHERE id=? AND project=?').run(id,project);
    else {
      const name = cleaned(body.name,80);
      requireThat(name && Array.isArray(body.choices) && body.choices.length,'名前と情報源を指定してください。');
      const allowed = new Map((await projectSources(store,gitRoot,project)).map(i => [i.id,i]));
      const choices = body.choices.map((value:unknown) => {
        const {id,branch,pin} = fields(value);
        requireThat(typeof id === 'string' && allowed.delete(id),'情報源を確認してください。');
        return {id,branch:branch ? cleaned(branch,1024) : undefined,pin:pin ? cleaned(pin,64) : undefined};
      });
      requireThat(!store.db.prepare('SELECT 1 FROM source_sets WHERE project=? AND name=? AND id<>?').get(project,name,id),'同名のセットがあります。',409);
      store.db.prepare('INSERT INTO source_sets VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,choices=excluded.choices WHERE project=excluded.project')
        .run(id,project,name,JSON.stringify(choices));
    }
    res.json({id});
  });
  app.get('/api/project-analyses', (req, res) => res.json(store.projectHistory(projectId(req))));
  app.post('/api/project-analyses/preview', async (req, res) => {
    const project = projectId(req);
    const body = fields(req.body);
    const settings = readAnalysisSettings(body.settings);
    const { sources, coverage } = await collectInputs(store, gitRoot, project, body.inputs, '');
    const query = store.db.prepare('SELECT 1 FROM observation_cache WHERE project=? AND key=?');
    const counts = previewCache(sources, settings, key => Boolean(query.get(project, key)), maps.options(project,body.options,body.featureIds));
    res.json({ ...counts, unreadable: coverage.unreadable.length });
  });
  app.post('/api/project-analyses', async (req, res) => {
    const project = projectId(req);
    const body = fields(req.body);
    requireThat(body.confirmed === true, 'Codexへ送る資料を確認してください。');
    requireThat(!analyzing, '別の解析が実行中です。', 409);
    const title = cleaned(body.title ?? '', 100);
    const settings = readAnalysisSettings(body.settings);
    const options = maps.options(project,body.options,body.featureIds);
    const { sources, coverage } = await collectInputs(store, gitRoot, project, body.inputs, title || (options.features?.map(f=>f.name).join("・") || store.project(project).name).slice(0,96)+" の仕様");
    coverage.mode = readMode(body.mode);
    coverage.options = options;
    res.status(202).json(startAnalysis(project, null, '', sources, settings, coverage));
  });

  function readMode(mode: unknown) {
    if (mode === undefined) return 'precise';
    requireThat(mode === 'normal' || mode === 'precise', '解析方式を選択してください。');
    return mode;
  }

  function startAnalysis(project: string, repoId: string | null, commit: string, sources: SelectedSource[], settings: AnalysisSettings, coverage?: AnalysisCoverage): AnalysisJob {
    requireThat(!(repoId && store.archived(project,repoId)) && !coverage?.inputs?.some(input=>store.archived(project,input.id)),
      'ゴミ箱の情報源は復元してから解析してください。',409);
    requireIncludedSources(sources, store.sourceExclusions(project));
    const usesDefault = settings.model === defaultAnalysisSettings.model && settings.effort === defaultAnalysisSettings.effort;
    const fingerprint = createHash('sha256').update(JSON.stringify({
      commit, sources, settings: usesDefault ? undefined : settings, coverage, questionScope: 'external-v1',
    })).digest('hex');
    const existing = repoId && store.findAnalysis(repoId, fingerprint, Boolean(coverage));
    if (existing) return existing;
    requireThat(!analyzing, '別の解析が実行中です。完了してからお試しください。', 409);
    analyzing = true;
    try {
      const id = randomUUID();
      store.createAnalysis(id, repoId, commit, fingerprint, sources, settings, coverage, project);
      const job: ActiveJob = { controller: new AbortController(), startedAt: performance.now() };
      jobs.set(id, job);
      const { signal } = job.controller;
      void (async () => {
        try {
          const cache = coverage?.inputs && coverage.mode !== 'normal' ? {
            read(key: string) {
              const row = store.db.prepare('SELECT observations FROM observation_cache WHERE project=? AND key=?').get(project,key);
              return row && JSON.parse(String(row.observations));
            },
            write(key: string,data: unknown) {
              store.db.prepare('INSERT OR REPLACE INTO observation_cache VALUES (?,?,?)').run(project,key,JSON.stringify(data));
            },
          } : undefined;
          const report = (update: AnalysisProgress) => { job.progress = update; };
          const result = coverage?.mode === 'normal'
            ? await exploreQuest(sources, settings, coverage.options, report, signal)
            : coverage
              ? await analyzeRepository(sources, settings, codexJson, coverage, cache, report, signal)
              : await generateAnalysis(sources, settings, report, signal);
          signal.throwIfAborted();
          if (coverage) store.finishAndRegisterAnalysis(id, project, { ...result, coverage });
          else store.finishAnalysis(id, result);
        } catch (error) {
          if (signal.aborted) {
            store.cancelAnalysis(id);
            return;
          }
          if (!(error instanceof Problem)) console.error('Analysis failed', fields(error).name);
          store.finishAnalysis(id, null, error instanceof Problem ? error.message : '解析中にエラーが発生しました。');
        } finally {
          jobs.delete(id);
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
    requireThat(!store.archived(project,repo.id),'ゴミ箱の情報源は復元してから解析してください。',409);
    const { commit, baseCommit, selections, confirmed, settings } = fields(req.body);
    requireThat(confirmed === true, 'Codexへ送る資料を確認してください。');
    requireThat(typeof commit === 'string', 'コミットSHAが不正です。');
    requireThat(baseCommit === undefined || (typeof baseCommit === 'string' && selections === undefined), '比較元のコミットを確認してください。');
    const analysisSettings = readAnalysisSettings(settings);
    if (selections === undefined) {
      requireThat(!analyzing, '別の解析が実行中です。完了してからお試しください。', 409);
      const { sources, coverage } = await collectRepositorySources(gitRoot, repo.id, commit, store.sourceExclusions(project), baseCommit, store.documentFolders(project));
      coverage.mode = baseCommit ? 'precise' : readMode(req.body.mode);
      res.status(202).json(startAnalysis(project, repo.id, commit, sources, analysisSettings, coverage));
      return;
    }
    const { sources } = await selectSources(gitRoot, repo.id, commit, selections, store.sourceExclusions(project), store.documentFolders(project));
    res.status(202).json(startAnalysis(project, repo.id, commit, sources, analysisSettings));
  });
  app.get('/api/analyses/:id', (req, res) => res.json(store.analysis(req.params.id, projectId(req))));
  app.get('/api/analyses/:id/registration', (req, res) => {
    const registration = store.analysisRegistration(req.params.id, projectId(req));
    const job = jobs.get(registration.id);
    res.json({
      ...registration,
      progress: job?.progress,
      elapsedMs: job && Math.round(performance.now() - job.startedAt),
      cancelling: job?.controller.signal.aborted,
    });
  });
  app.post('/api/analyses/:id/cancel', (req, res) => {
    const registration = store.analysisRegistration(req.params.id, projectId(req));
    const job = jobs.get(registration.id);
    if (registration.state === 'running' && job) {
      job.controller.abort();
      res.status(202).json({ ...registration, progress: job.progress, cancelling: true });
      return;
    }
    res.json(registration);
  });
  app.post('/api/analyses/:id/registration', (req, res) => res.json(store.registerExistingAnalysis(req.params.id, projectId(req))));
  app.post('/api/analyses/:id/retry', (req, res) => {
    const project = projectId(req);
    const input = store.analysisInput(req.params.id, project);
    const emptyQuest = input.state === 'succeeded' && input.coverage?.mode === 'normal' &&
      store.analysis(req.params.id, project).result?.questions.length === 0;
    requireThat((input.state === 'failed' || input.state === 'cancelled' || emptyQuest) && req.body?.confirmed === true, '再送する資料を確認してください。');
    if (input.state === 'cancelled' && input.coverage?.options) input.coverage.options.refresh = false;
    res.status(202).json(startAnalysis(project, input.repoId, input.commitSha, input.sources, input.settings, input.coverage));
  });
  app.post('/api/analyses/:id/approve', (req, res) => res.json(store.approve(req.params.id, req.body, projectId(req))));
  app.get('/api/sets', (req, res) => res.json(store.sets(projectId(req))));
  app.post('/api/sets/:id/start', (req, res) => res.json(store.start(req.params.id, projectId(req))));
  app.use('/api/sessions/:id', (req, _res, next) => {
    requireThat(!store.db.prepare('SELECT 1 FROM live_quests WHERE id=?').get(req.params.id), '対話型Questから開いてください。', 409);
    next();
  });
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
  app.post('/api/analyses/:id/checks', (req, res) => {
    res.json(store.recordCheck(req.params.id, req.body?.findingId, projectId(req)));
  });
  app.get('/api/discoveries', (req, res) => res.json(store.discoveries(projectId(req))));
  app.patch('/api/discoveries/:id', (req, res) => res.json(store.updateDiscovery(req.params.id, req.body, projectId(req))));
  app.put('/api/issue-default', (req,res) => {
    const project = projectId(req), id = req.body?.id;
    requireThat(store.repositories(project).some(r=>r.id===id),'投稿先が見つかりません。',404);
    store.db.prepare('INSERT OR REPLACE INTO issue_defaults VALUES (?,?)').run(project,id);
    res.json({id});
  });
  app.get('/api/discoveries/:id/issue', (req, res) => {
    const project = projectId(req);
    res.json(issues.status(store.discovery(req.params.id, project), project,req.query.target));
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
  app.get(/^\/(?:quest|sources|features|repositories|discoveries|admin)?\/?$/, (_req, res) => {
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
