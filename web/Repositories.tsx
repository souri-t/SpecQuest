import { useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Alert, Button, Checkbox, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle,
  FormControlLabel, MenuItem, Tab, Tabs, TextField } from '@mui/material';
import { api, dateLabel, ErrorNotice, errorMessage, Evidence, findingLabels, Heading, Icon, kindLabels, letters, Tone } from './ui';
import { DiagramEditor, DiagramFigure } from './Diagrams';
import { RepositoryIssueSettings } from './Issues';
import { SourceExclusionsDialog } from './SourceExclusions';
import { renderDiagramImage } from './diagram-image';
import { analysisModels, defaultAnalysisSettings, reasoningLabels } from '../shared/contracts';
import type {
  Analysis, AnalysisJob, AnalysisSettings, AnalysisSummary, Branch, Branches, CommitEntry, Diagram, Navigate, Preview, QuestSetReference,
  ReasoningEffort, Repository, SessionReference, SourceTree,
} from '../shared/contracts';

const displayName = (url: string) => new URL(url).pathname.replace(/\/$/, '').replace(/\.git$/, '').split('/').filter(Boolean).slice(-2).join('/');
type SelectAnalysis = (id: string | null) => void;

export function Repositories({ projectId, repoId, analysisId, go }: {
  projectId: string; repoId: string | null; analysisId: string | null; go: Navigate;
}) {
  const [repos, setRepos] = useState<Repository[] | null>(null);
  const [dialog, setDialog] = useState<Repository | 'register' | null>(null);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const repository = repos?.find((item) => item.id === repoId);
  useEffect(() => {
    let alive = true;
    api<Repository[]>('/repositories').then((items) => alive && setRepos(items))
      .catch((problem: unknown) => alive && setError(errorMessage(problem)));
    return () => { alive = false; };
  }, [revision]);
  const open = (id: string, analysis?: string | null, replace = false) => {
    const params = new URLSearchParams();
    if (id) params.set('repo', id);
    if (analysis) params.set('analysis', analysis);
    go('/repositories' + (params.size ? '?' + params : ''), replace);
  };

  return <>
    <Heading label="Git repositories" title="リポジトリ" description="同じコミットの仕様書とソースコードを選び、解析して出題案を作成します。">
      <Button variant="contained" startIcon={<Icon name="plus" />} onClick={() => setDialog('register')}>リポジトリを登録</Button>
    </Heading>
    <ErrorNotice message={error} />
    {!repos && !error && <CircularProgress size={25} aria-label="読み込み中" />}
    {repos?.length === 0 && <section className="panel empty-state">
      <span className="tile-icon"><Icon name="git" size={26} /></span>
      <h2>リポジトリを登録すると解析を始められます</h2>
      <p>HTTPSのGit URLを使って、公開・非公開リポジトリのファイルを取得できます。</p>
      <Button variant="outlined" onClick={() => setDialog('register')}>Git URLを登録</Button>
    </section>}
    {repos && repos.length > 0 && <div className="repo-layout">
      <aside className="panel repo-nav">
        <h2>登録済みリポジトリ</h2>
        <nav aria-label="登録済みリポジトリ">
          {repos.map((repo) => <button key={repo.id} type="button" className={'repo-nav-item' + (repo.id === repoId ? ' active' : '')}
            aria-current={repo.id === repoId ? 'page' : undefined} onClick={() => open(repo.id)}>
            <Icon name="git" size={18} /><span>{displayName(repo.url)}</span><Icon name="chevron" size={15} />
          </button>)}
        </nav>
      </aside>
      {repository ? <RepositoryWorkspace key={repository.id + ':' + revision} repo={repository} projectId={projectId}
        analysisId={analysisId} selectAnalysis={(id) => open(repository.id, id)} go={go}
        onRefresh={() => setDialog(repository)} />
        : <section className="panel empty-state"><h2>リポジトリを選択</h2><p>左側の一覧から解析するリポジトリを選びます。</p></section>}
    </div>}
    {dialog && <RepositoryDialog repo={dialog === 'register' ? null : dialog} onClose={() => setDialog(null)} onSave={(repo) => {
      setDialog(null); setError(''); setRevision((value) => value + 1); open(repo.id, null, dialog !== 'register');
    }} />}
  </>;
}

function RepositoryDialog({ repo, onClose, onSave }: {
  repo: Repository | null; onClose: () => void; onSave: (repo: Repository) => void;
}) {
  const [url, setUrl] = useState(repo?.url ?? '');
  const [username, setUsername] = useState('');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const canSubmit = !busy && Boolean(url.trim());
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit) return;
    setBusy(true);
    setError('');
    const values = { url, username, token };
    setToken('');
    try {
      const value = await api<Repository>(repo ? '/repositories/' + repo.id + '/refresh' : '/repositories', 'POST', values);
      onSave(value);
    } catch (problem) { setError(errorMessage(problem)); }
    finally { setBusy(false); }
  }

  return <Dialog open onClose={() => !busy && onClose()} fullWidth maxWidth="sm" aria-labelledby="repo-dialog-title">
    <form onSubmit={submit}>
      <DialogTitle id="repo-dialog-title">{repo ? 'リポジトリを更新' : 'リポジトリを登録'}</DialogTitle>
      <DialogContent>
        <div className="form-stack dialog-fields">
          <TextField label="HTTPSのGit URL" value={url} onChange={(event) => setUrl(event.target.value)} type="url" required disabled={busy || Boolean(repo)}
            placeholder="https://github.com/owner/repository.git" autoFocus={!repo} />
          <p className="muted compact">非公開リポジトリには、Gitのユーザー名と読み取り用トークンを入力します。認証情報は今回の取得だけに使います。</p>
          <TextField label="Gitのユーザー名" value={username} onChange={(event) => setUsername(event.target.value)} required={Boolean(token)} disabled={busy} autoComplete="off" />
          <TextField label="読み取り用トークン" type="password" value={token} onChange={(event) => setToken(event.target.value)} disabled={busy} autoComplete="new-password" />
        </div>
        <ErrorNotice message={error} />
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={busy}>キャンセル</Button>
        <Button variant="contained" type="submit" disabled={!canSubmit}>{busy ? '取得中…' : 'Gitから取得'}</Button>
      </DialogActions>
    </form>
  </Dialog>;
}

function RepositoryWorkspace({ repo, projectId, analysisId, selectAnalysis, go, onRefresh }: {
  repo: Repository; projectId: string; analysisId: string | null; selectAnalysis: SelectAnalysis; go: Navigate; onRefresh: () => void;
}) {
  const [branches, setBranches] = useState<Branch[]>([]);
  const [branch, setBranch] = useState('');
  const [history, setHistory] = useState<CommitEntry[]>([]);
  const [commit, setCommit] = useState('');
  const [commitInput, setCommitInput] = useState('');
  const [tree, setTree] = useState<SourceTree | null>(null);
  const [analyses, setAnalyses] = useState<AnalysisSummary[] | null>(null);
  const [error, setError] = useState('');
  const [issueSettings, setIssueSettings] = useState(false);
  const [showExclusions, setShowExclusions] = useState(false);
  const [exclusionsRevision, setExclusionsRevision] = useState(0);
  const base = '/repositories/' + repo.id;
  const head = branches.find((item) => item.name === branch)?.commit;

  useEffect(() => {
    let alive = true;
    api<Branches>(base + '/branches').then((value) => {
      if (!alive) return;
      setBranches(value.branches); setBranch(value.defaultBranch);
      setCommit(value.branches.find(({ name }) => name === value.defaultBranch)?.commit ?? '');
    }).catch((problem: unknown) => alive && setError(errorMessage(problem)));
    return () => { alive = false; };
  }, [base]);
  useEffect(() => {
    let alive = true;
    setHistory([]);
    if (head) api<CommitEntry[]>(base + '/history?commit=' + head).then((items) => alive && setHistory(items))
      .catch((problem: unknown) => alive && setError(errorMessage(problem)));
    return () => { alive = false; };
  }, [base, head]);
  useEffect(() => {
    let alive = true;
    setTree(null);
    if (commit) {
      setError('');
      api<SourceTree>(base + '/tree?commit=' + commit).then((value) => alive && setTree(value))
        .catch((problem: unknown) => alive && setError(errorMessage(problem)));
    }
    return () => { alive = false; };
  }, [base, commit, exclusionsRevision]);
  useEffect(() => {
    let alive = true;
    if (!analysisId) api<AnalysisSummary[]>(base + '/analyses').then((items) => alive && setAnalyses(items))
      .catch((problem: unknown) => alive && setError(errorMessage(problem)));
    return () => { alive = false; };
  }, [base, analysisId]);

  return <div className="workspace-stack">
    <section className="panel workspace-panel">
      <div className="workspace-heading">
        <div><h2>{displayName(repo.url)}</h2><p className="breakable">{repo.url}</p></div>
        <div className="button-row">
          <Button variant="outlined" size="small" onClick={() => setShowExclusions(true)}>解析対象の除外設定</Button>
          <Button variant="outlined" size="small" onClick={() => setIssueSettings(true)}>Issue連携設定</Button>
          <Button variant="outlined" size="small" startIcon={<Icon name="refresh" size={17} />} onClick={onRefresh}>Gitを更新</Button>
        </div>
      </div>
      {analysisId ? <Button size="small" startIcon={<Icon name="back" size={16} />} onClick={() => selectAnalysis(null)}>資料の選択に戻る</Button> :
        <><div className="revision-fields">
          <TextField select label="ブランチ" value={branch} disabled={!branches.length} onChange={(event) => {
            setBranch(event.target.value);
            setCommit(branches.find((item) => item.name === event.target.value)?.commit ?? '');
          }}>{branches.map((item) => <MenuItem key={item.name} value={item.name}>{item.name}</MenuItem>)}</TextField>
          <TextField select label="コミット" value={commit} disabled={!history.length} onChange={(event) => setCommit(event.target.value)}>
            {head && !history.some((item) => item.commit === head) && <MenuItem value={head}>{head.slice(0, 10)} · 最新</MenuItem>}
            {commit && commit !== head && !history.some((item) => item.commit === commit) &&
              <MenuItem value={commit}>{commit.slice(0, 10)} · SHA指定</MenuItem>}
            {history.map((item) => <MenuItem key={item.commit} value={item.commit}>{item.commit.slice(0, 10)} · {item.subject}</MenuItem>)}
          </TextField>
        </div>
        <details className="omitted">
          <summary>コミットSHAを指定する</summary>
          <form className="approve-row" onSubmit={(event) => { event.preventDefault(); setCommit(commitInput.trim().toLowerCase()); }}>
            <TextField label="コミットSHA" value={commitInput} onChange={(event) => setCommitInput(event.target.value)}
              slotProps={{ htmlInput: { maxLength: 64 } }} />
            <Button type="submit" variant="outlined" disabled={!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(commitInput.trim())}>
              このコミットを表示
            </Button>
          </form>
        </details></>}
    </section>
    <ErrorNotice message={error} />
    {analysisId ? <AnalysisReview key={analysisId} id={analysisId} repoId={repo.id} title={displayName(repo.url)} go={go}
      onBack={() => selectAnalysis(null)} onRetry={selectAnalysis} /> : <>
      {!tree && !error && <CircularProgress size={24} aria-label="ファイル一覧を読み込み中" />}
      {tree && <SourcePicker key={commit} tree={tree} commit={commit} base={base} selectAnalysis={selectAnalysis} />}
      {analyses && analyses.length > 0 && <section className="panel workspace-panel analysis-history">
        <h2>解析履歴</h2>
        {analyses.map((item) => <button key={item.id} type="button" className="history-row" onClick={() => selectAnalysis(item.id)}>
          <span>{dateLabel(item.createdAt)}</span><code>{item.commit.slice(0, 10)}</code>
          <Tone tone={item.state === 'failed' ? 'amber' : 'blue'}>{item.setId ? '出題済み' : { failed: '失敗', running: '解析中', succeeded: '確認待ち' }[item.state]}</Tone>
          <Icon name="chevron" size={17} />
        </button>)}
      </section>}
    </>}
    {showExclusions && <SourceExclusionsDialog projectId={projectId} onClose={() => setShowExclusions(false)} onSave={() => {
      setShowExclusions(false);
      setTree(null);
      setExclusionsRevision((value) => value + 1);
    }} />}
    {issueSettings && <RepositoryIssueSettings repo={repo} onClose={() => setIssueSettings(false)} />}
  </div>;
}

function SourcePicker({ tree, commit, base, selectAnalysis }: {
  tree: SourceTree; commit: string; base: string; selectAnalysis: SelectAnalysis;
}) {
  const [query, setQuery] = useState('');
  const [folder, setFolder] = useState('');
  const [selectedOnly, setSelectedOnly] = useState(false);
  const [step, setStep] = useState<'selection' | 'preview'>('selection');
  const [previewFile, setPreviewFile] = useState(0);
  const [selected, setSelected] = useState(new Set<string>());
  const [page, setPage] = useState(0);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [settings, setSettings] = useState(defaultAnalysisSettings);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const fileList = useRef<HTMLDivElement>(null);
  const folders = useMemo(() => {
    const paths = new Set<string>();
    for (const { path } of tree.included) {
      const parts = path.split('/');
      for (let i = 1; i < parts.length; i += 1) paths.add(parts.slice(0, i).join('/'));
    }
    return [...paths].sort();
  }, [tree]);
  const pageSize = 45;
  const matchQuery = (path: string) => path.toLowerCase().includes(query.toLowerCase().trim()) && (!folder || path.startsWith(folder + '/'));
  const visible = tree.included.filter(({ path }) => selectedOnly ? selected.has(path) : matchQuery(path));
  const pages = Math.max(1, Math.ceil(visible.length / pageSize));
  const currentPage = Math.min(page, pages - 1);
  const pageFiles = visible.slice(currentPage * pageSize, (currentPage + 1) * pageSize);
  const offPageSelected = selected.size - pageFiles.filter(({ path }) => selected.has(path)).length;
  const omitted = tree.omitted.filter(({ path }) => matchQuery(path));
  const selections = [...selected].map((path) => ({ path }));
  const visibleSelected = visible.filter(({ path }) => selected.has(path)).length;
  const source = preview?.sources[previewFile];
  const allSelected = visible.length > 0 && visibleSelected === visible.length;

  useEffect(() => {
    fileList.current?.scrollTo({ top: 0 });
  }, [currentPage, query, folder, selectedOnly]);

  function update(next: Set<string>) {
    setSelected(next); setPreview(null); setConfirmed(false); setError('');
  }
  function toggle(path: string) {
    const next = new Set(selected);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    update(next);
  }
  function toggleAll() {
    const next = new Set(selected);
    for (const { path } of visible) {
      if (allSelected) next.delete(path);
      else next.add(path);
    }
    update(next);
  }
  function removePreviewFile() {
    if (!preview || !source) return;
    const next = new Set(selected);
    next.delete(source.path);
    update(next);
    const sources = preview.sources.filter(({ path }) => path !== source.path);
    if (!sources.length) {
      setStep('selection');
      return;
    }
    const removedBytes = new TextEncoder().encode(source.values.join(source.unit === 'page' ? '\f' : '\n')).byteLength;
    setPreview({ sources, bytes: preview.bytes - removedBytes });
    setPreviewFile(Math.min(previewFile, sources.length - 1));
  }
  async function loadPreview() {
    if (preview) {
      setStep('preview');
      return;
    }
    setBusy('preview'); setError(''); setConfirmed(false);
    try {
      const result = await api<Preview>(base + '/preview', 'POST', { commit, selections });
      if (result.sources.length !== selections.length || result.sources.some(({ path }, index) => path !== selections[index].path)) {
        throw new Error('プレビューのファイルが選択内容と一致しません。もう一度プレビューしてください。');
      }
      setPreview(result);
      setPreviewFile(0);
      setStep('preview');
    }
    catch (problem) { setError(errorMessage(problem)); }
    finally { setBusy(''); }
  }
  async function analyze() {
    if (!preview || !confirmed) return;
    setBusy('analysis'); setError('');
    try {
      const value = await api<AnalysisJob>(base + '/analyses', 'POST', {
        commit, selections: preview.sources.map(({ path }) => ({ path })), confirmed, settings,
      });
      selectAnalysis(value.id);
    } catch (problem) { setError(errorMessage(problem)); }
    finally { setBusy(''); }
  }

  return <section className="panel workspace-panel source-picker">
    <div className="workspace-heading"><div><h2>解析する資料</h2><p>コミット <code>{commit.slice(0, 10)}</code></p></div></div>
    <Tabs value={step} onChange={(_, next: 'selection' | 'preview') => {
      if (next === 'preview') void loadPreview();
      else setStep('selection');
    }} aria-label="解析する資料の操作">
      <Tab label="ファイル選択" value="selection" id="source-selection-tab" aria-controls="source-selection-panel" disabled={Boolean(busy)} />
      <Tab label="送信プレビュー" value="preview" id="source-preview-tab" aria-controls="source-preview-panel"
        disabled={!selected.size || Boolean(busy)} />
    </Tabs>
    <div className="source-step" role="tabpanel" id="source-selection-panel" aria-labelledby="source-selection-tab" hidden={step !== 'selection'}>
      {!selectedOnly && <div className="revision-fields">
        <TextField label="ファイル名・パスで検索" value={query} onChange={(event) => { setQuery(event.target.value); setPage(0); }} />
        <TextField select label="フォルダ" value={folder} onChange={(event) => { setFolder(event.target.value); setPage(0); }}>
          <MenuItem value="">すべてのフォルダ</MenuItem>
          {folders.map((path) => <MenuItem key={path} value={path}>{path}</MenuItem>)}
        </TextField>
      </div>}
      <div className="source-filters">
        <FormControlLabel control={<Checkbox checked={allSelected} indeterminate={visibleSelected > 0 && !allSelected}
          onChange={toggleAll} disabled={!visible.length || Boolean(busy)} />} label="全選択" />
        <FormControlLabel control={<Checkbox checked={selectedOnly} onChange={(event) => {
          setSelectedOnly(event.target.checked); setPage(0);
        }} disabled={Boolean(busy)} />} label="選択済みのみ" />
        {selected.size > 0 && <Button size="small" onClick={() => update(new Set())} disabled={Boolean(busy)}>すべての選択を解除</Button>}
      </div>
      {offPageSelected > 0 && <p className="muted">このページに表示されていない選択済みファイルが {offPageSelected} 件あります。</p>}
      <div ref={fileList} className="file-list source-file-list" tabIndex={0} role="region" aria-label="ファイル一覧">
        {pageFiles.map(({ path, kind }) => <div className="file-row" key={path}>
          <FormControlLabel control={<Checkbox checked={selected.has(path)} onChange={() => toggle(path)} disabled={Boolean(busy)} />}
            label={<span><Icon name="source" size={16} />{path}</span>} />
          <span className="file-kind">{kindLabels[kind]}</span>
        </div>)}
        {!visible.length && <p className="muted">条件に一致するファイルがありません。</p>}
      </div>
      {visible.length > pageSize && <div className="pager">
        <Button disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>前へ</Button>
        <span>{currentPage + 1} / {pages}</span>
        <Button disabled={currentPage >= pages - 1} onClick={() => setPage(currentPage + 1)}>次へ</Button>
      </div>}
      {!selectedOnly && omitted.length > 0 && <details className="omitted">
        <summary>解析対象外のファイル（{omitted.length}件）</summary>
        {omitted.slice(0, 60).map(({ path, reason }) => <p key={path}><code>{path}</code> · {reason}</p>)}
        {omitted.length > 60 && <p>パスの検索で表示範囲を絞れます。</p>}
      </details>}
    </div>
    <div className="source-step" role="tabpanel" id="source-preview-panel" aria-labelledby="source-preview-tab" hidden={step !== 'preview'}>
      {preview && source && <>
        <div className="preview-heading">
          <strong>選択した送信対象ファイル</strong>
          <div className="preview-heading-actions">
            <Button size="small" onClick={removePreviewFile} disabled={Boolean(busy)}>このファイルを外す</Button>
            <span>{preview.sources.length}件 · {(preview.bytes / 1024).toFixed(1)} KiB</span>
          </div>
        </div>
        <div className="source-model-settings">
          <TextField select size="small" label="解析モデル" value={settings.model} disabled={Boolean(busy)}
            onChange={(event) => {
              const model = event.target.value as AnalysisSettings['model'];
              const efforts: readonly ReasoningEffort[] = analysisModels[model].efforts;
              setSettings({ model, effort: efforts.includes(settings.effort) ? settings.effort : defaultAnalysisSettings.effort });
            }}>
            {Object.entries(analysisModels).map(([id, model]) => <MenuItem key={id} value={id}>{model.label}</MenuItem>)}
          </TextField>
          <TextField select size="small" label="推論レベル" value={settings.effort} disabled={Boolean(busy)}
            onChange={(event) => setSettings({ ...settings, effort: event.target.value as ReasoningEffort })}>
            {analysisModels[settings.model].efforts.map((effort) => <MenuItem key={effort} value={effort}>{reasoningLabels[effort]}</MenuItem>)}
          </TextField>
        </div>
        <div className="source-preview-layout">
          <nav className="source-preview-files" aria-label="送信するファイル">
            {preview.sources.map((item, index) => <button key={item.id} type="button" aria-current={index === previewFile ? 'true' : undefined}
              onClick={() => setPreviewFile(index)}>{item.path}</button>)}
          </nav>
          <div className="source-preview-reader">
            <h3>{source.path}</h3>
            <pre key={source.id} tabIndex={0} aria-label="送信する本文">
              {source.unit === 'line' && <span className="source-line-numbers" aria-hidden="true">
                {source.values.map((_, index) => source.start + index).join('\n')}
              </span>}
              <code>{source.values.join(source.unit === 'page' ? '\n\n' : '\n')}</code>
            </pre>
          </div>
        </div>
      </>}
    </div>
    <div className="source-actions">
      <ErrorNotice message={error} />
      {step === 'selection' ? <div className="source-action-row">
        <Tone>{selected.size}件選択</Tone>
        <Button variant="contained" onClick={loadPreview} disabled={!selected.size || Boolean(busy)}>
          {busy === 'preview' ? '抽出中…' : '送信内容をプレビュー'}
        </Button>
      </div> : <div className="source-action-row source-review-actions">
        <Button variant="outlined" onClick={() => setStep('selection')} disabled={Boolean(busy)}>選択に戻る</Button>
        <FormControlLabel className="consent" control={<Checkbox checked={confirmed}
          onChange={(event) => setConfirmed(event.target.checked)} disabled={Boolean(busy)} />}
          label="資料とパスをCodexに送信することに同意する" />
        <Button variant="contained" onClick={analyze} disabled={!confirmed || Boolean(busy)}>
          {busy === 'analysis' ? '解析を開始中…' : '解析して出題案を作る'}
        </Button>
      </div>}
    </div>
  </section>;
}

function AnalysisReview({ id, repoId, title, go, onBack, onRetry }: {
  id: string; repoId: string; title: string; go: Navigate; onBack: () => void; onRetry: SelectAnalysis;
}) {
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [selected, setSelected] = useState<number[]>([]);
  const [name, setName] = useState(title);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [diagramChanges, setDiagramChanges] = useState(() => new Map<number, Diagram | null>());
  const [editingDiagram, setEditingDiagram] = useState<number | null>(null);
  function diagramFor(index: number, initial?: Diagram) {
    return diagramChanges.has(index) ? diagramChanges.get(index) ?? undefined : initial;
  }
  useEffect(() => {
    let timer: number | undefined;
    let alive = true;
    async function read() {
      try {
        const value = await api<Analysis>('/analyses/' + id);
        if (!alive) return;
        if (value.repoId !== repoId) {
          setError('この解析は選択中のリポジトリに属していません。');
          return;
        }
        setAnalysis(value);
        if (value.state === 'running') timer = window.setTimeout(read, 1300);
      } catch (problem) { if (alive) setError(errorMessage(problem)); }
    }
    void read();
    return () => { alive = false; window.clearTimeout(timer); };
  }, [id, repoId]);

  async function approve() {
    if (!analysis?.result) return;
    setBusy(true); setError('');
    try {
      let setId = analysis.setId;
      if (!setId) {
        const questions = analysis.result.questions;
        await Promise.all(selected.map(async (index) => {
          const diagram = diagramFor(index, questions[index].diagram);
          if (!diagram) return;
          try {
            await renderDiagramImage(diagram);
          } catch (problem) {
            throw new Error(`問題 ${index + 1} の図を確認してください。 ${errorMessage(problem)}`);
          }
        }));
        const diagrams = [...diagramChanges].filter(([index]) => selected.includes(index))
          .map(([index, diagram]) => ({ index, diagram }));
        ({ setId } = await api<QuestSetReference>('/analyses/' + id + '/approve', 'POST', { indexes: selected, title: name, diagrams }));
      }
      const session = await api<SessionReference>('/sets/' + setId + '/start', 'POST');
      go('/quest?session=' + session.id);
    } catch (problem) { setError(errorMessage(problem)); }
    finally { setBusy(false); }
  }

  async function retry() {
    setBusy(true);
    setError('');
    try {
      const result = await api<AnalysisJob>('/analyses/' + id + '/retry', 'POST', { confirmed: true });
      onRetry(result.id);
    } catch (problem) { setError(errorMessage(problem)); }
    finally { setBusy(false); }
  }

  if (error && !analysis) return <ErrorNotice message={error} />;
  if (!analysis || analysis.state === 'running') return <section className="panel workspace-panel loading" role="status">
    <CircularProgress size={22} /><div><h2>資料を解析しています</h2><p>完了すると、ここに根拠と出題案が表示されます。</p></div>
  </section>;
  if (analysis.state === 'failed') return <section className="panel workspace-panel">
    <h2>解析を完了できませんでした</h2><ErrorNotice message={analysis.error} />
    <div className="button-row">
      <Button variant="contained" onClick={retry} disabled={busy}>同じ資料をCodexに再送して試す</Button>
      <Button variant="outlined" onClick={onBack}>資料の選択に戻る</Button>
    </div>
    <ErrorNotice message={error} />
  </section>;
  if (!analysis.result) return <ErrorNotice message="解析結果が見つかりません。" />;
  const { findings, questions, omitted } = analysis.result;
  return <>
    <section className="panel workspace-panel">
      <div className="workspace-heading"><div><h2>解析結果</h2><p>文書とコードから読み取れた内容と、その根拠を確認します。</p></div></div>
      {omitted && <Alert severity="warning">検証できなかった解析項目 {omitted.findings} 件、出題案 {omitted.questions} 件を除外しました。</Alert>}
      {!findings.length && <Alert severity="info">選んだ範囲から根拠を付けられる項目が見つかりませんでした。</Alert>}
      <div className="analysis-items">{findings.map((item) => <article className="analysis-item" key={item.id}>
        <Tone tone={item.kind === 'Discrepancy' ? 'amber' : item.kind === 'Undetermined' ? 'neutral' : 'blue'}>{findingLabels[item.kind]}</Tone>
        <h3>{item.title}</h3><p>{item.detail}</p><Evidence evidence={item.evidence} commit={analysis.commit} />
      </article>)}</div>
    </section>
    <section className="panel workspace-panel">
      <div className="workspace-heading"><div><h2>出題案</h2><p>回答と根拠を確認し、出題してよい問題を選びます。</p></div></div>
      {!questions.length && <Alert severity="info">資料を根拠に正答を決められる問題が見つかりませんでした。</Alert>}
      <div className="analysis-items">{questions.map((item, index) => {
        const diagram = diagramFor(index, item.diagram);
        return <article className="analysis-item" key={index}>
        {!analysis.setId && <FormControlLabel disabled={busy} label={'問題 ' + (index + 1) + ' を出題する'}
          control={<Checkbox checked={selected.includes(index)} onChange={(event) => setSelected((current) =>
            event.target.checked ? [...current, index] : current.filter((value) => value !== index))} />} />}
        <h3>{item.prompt}</h3>
        {diagram && <DiagramFigure diagram={diagram} />}
        {!analysis.setId && <Button size="small" disabled={busy} onClick={() => setEditingDiagram(index)}>
          {diagram ? '図を編集' : '図を追加'}
        </Button>}
        <ol className="draft-options">{item.choices.map((choice, position) => <li className={item.correctIndex === position ? 'expected' : ''} key={choice}>
          <span>{letters[position]}. {choice}</span>{item.correctIndex === position && <strong>資料の回答</strong>}
        </li>)}</ol>
        <p>{item.explanation}</p><Evidence evidence={item.evidence} commit={analysis.commit} />
      </article>;
      })}</div>
      {analysis.setId ? <Button variant="contained" onClick={approve} disabled={busy}>承認済みのQuestを開く</Button>
        : questions.length > 0 && <div className="approve-row">
          <TextField label="Quest名" value={name} onChange={(event) => setName(event.target.value)} slotProps={{ htmlInput: { maxLength: 100 } }} />
          <Button variant="contained" onClick={approve} disabled={busy || !name.trim() || !selected.length}>承認してQuestを始める</Button>
        </div>}
      <ErrorNotice message={error} />
    </section>
    {editingDiagram !== null && <DiagramEditor
      diagram={diagramFor(editingDiagram, questions[editingDiagram].diagram)}
      onClose={() => setEditingDiagram(null)} onSave={(diagram) => {
        setDiagramChanges((current) => new Map(current).set(editingDiagram, diagram));
        setEditingDiagram(null);
      }} />}
  </>;
}
