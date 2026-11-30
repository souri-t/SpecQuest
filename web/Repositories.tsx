import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Alert, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle,
  MenuItem, TextField } from '@mui/material';
import { api, dateLabel, ErrorNotice, errorMessage, Heading, Icon, Tone } from './ui';
import { RepositoryIssueSettings } from './Issues';
import { SourceExclusionsDialog } from './SourceExclusions';
import { analysisModels, defaultAnalysisSettings, reasoningLabels } from '../shared/contracts';
import type {
  AnalysisJob, AnalysisRegistration, AnalysisSettings, AnalysisSummary, Branch, Branches, CommitEntry, Navigate,
  ReasoningEffort, Repository, RepositoryAnalysisScope, SessionReference,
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
    <Heading label="Git repositories" title="リポジトリ" description="コミットの仕様書と実装を解析し、根拠付きのクイズを作ります。">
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
  const [scopeForCommit, setScope] = useState<{ commit: string; scope: RepositoryAnalysisScope } | null>(null);
  const scope = scopeForCommit?.commit === commit ? scopeForCommit.scope : null;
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
    setScope(null);
    if (commit) {
      setError('');
      api<RepositoryAnalysisScope>(base + '/analysis-scope?commit=' + commit)
        .then((value) => { if (alive) setScope({ commit, scope: value }); })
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
          <Button variant="outlined" size="small" onClick={() => setIssueSettings(true)}>Issue連携設定</Button>
          <Button variant="outlined" size="small" startIcon={<Icon name="refresh" size={17} />} onClick={onRefresh}>Gitを更新</Button>
        </div>
      </div>
      {analysisId ? <Button size="small" startIcon={<Icon name="back" size={16} />} onClick={() => selectAnalysis(null)}>解析の開始画面に戻る</Button> :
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
    {analysisId ? <AnalysisRegistrationPanel key={analysisId} id={analysisId} repoId={repo.id} go={go}
      onBack={() => selectAnalysis(null)} onRetry={selectAnalysis} /> : <>
      {commit && !scope && !error && <CircularProgress size={24} aria-label="解析対象を確認中" />}
      {scope && <RepositoryAnalysisStart key={commit} scope={scope} commit={commit} base={base}
        selectAnalysis={selectAnalysis} onExclusions={() => setShowExclusions(true)} />}
      {analyses && analyses.length > 0 && <section className="panel workspace-panel analysis-history">
        <h2>解析履歴</h2>
        {analyses.map((item) => <button key={item.id} type="button" className="history-row" onClick={() => selectAnalysis(item.id)}>
          <span>{dateLabel(item.createdAt)}</span><code>{item.commit.slice(0, 10)}</code>
          <Tone tone={item.state === 'failed' ? 'amber' : 'blue'}>{item.setId ? '登録済み' : { failed: '失敗', running: '解析中', succeeded: '解析完了' }[item.state]}</Tone>
          <Icon name="chevron" size={17} />
        </button>)}
      </section>}
    </>}
    {showExclusions && <SourceExclusionsDialog projectId={projectId} onClose={() => setShowExclusions(false)} onSave={() => {
      setShowExclusions(false);
      setScope(null);
      setExclusionsRevision((value) => value + 1);
    }} />}
    {issueSettings && <RepositoryIssueSettings repo={repo} onClose={() => setIssueSettings(false)} />}
  </div>;
}

function RepositoryAnalysisStart({ scope, commit, base, selectAnalysis, onExclusions }: {
  scope: RepositoryAnalysisScope; commit: string; base: string; selectAnalysis: SelectAnalysis; onExclusions: () => void;
}) {
  const [settings, setSettings] = useState(defaultAnalysisSettings);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function analyze() {
    setBusy(true);
    setError('');
    try {
      const value = await api<AnalysisJob>(base + '/analyses', 'POST', { commit, confirmed: true, settings });
      selectAnalysis(value.id);
    } catch (problem) { setError(errorMessage(problem)); }
    finally { setBusy(false); }
  }

  return <section className="panel workspace-panel repository-analysis-start">
    <h2>仕様解析</h2>
    <p>{scope.included.length ? `テストコードを除いた資料 ${scope.included.length} 件をCodexに送信し、検証を通ったクイズを登録します。`
      : 'このコミットに解析対象の資料はありません。'}</p>
    <div className="button-row">
      <Button variant="contained" onClick={analyze} disabled={busy || !scope.included.length}>
        {busy ? '解析資料を読み取り中…' : '仕様を解析してクイズを作る'}
      </Button>
    </div>
    <ErrorNotice message={error} />
    <details className="omitted">
      <summary>解析設定</summary>
      <div className="source-model-settings">
        <TextField select size="small" label="解析モデル" value={settings.model} disabled={busy}
          onChange={(event) => {
            const model = event.target.value as AnalysisSettings['model'];
            const efforts: readonly ReasoningEffort[] = analysisModels[model].efforts;
            setSettings({ model, effort: efforts.includes(settings.effort) ? settings.effort : defaultAnalysisSettings.effort });
          }}>
          {Object.entries(analysisModels).map(([id, model]) => <MenuItem key={id} value={id}>{model.label}</MenuItem>)}
        </TextField>
        <TextField select size="small" label="推論レベル" value={settings.effort} disabled={busy}
          onChange={(event) => setSettings({ ...settings, effort: event.target.value as ReasoningEffort })}>
          {analysisModels[settings.model].efforts.map((effort) => <MenuItem key={effort} value={effort}>{reasoningLabels[effort]}</MenuItem>)}
        </TextField>
      </div>
      <Button size="small" onClick={onExclusions} disabled={busy}>解析対象の除外設定</Button>
    </details>
    <details className="omitted">
      <summary>対象ファイルの内訳（テスト {scope.testFiles} 件を除外）</summary>
      <div className="repository-analysis-file-list">
        {scope.included.map(({ path }) => <p key={path}><code>{path}</code></p>)}
        {scope.omitted.map(({ path, reason }) => <p key={path}><code>{path}</code> · {reason}</p>)}
      </div>
    </details>
  </section>;
}

function AnalysisRegistrationPanel({ id, repoId, go, onBack, onRetry }: {
  id: string; repoId: string; go: Navigate; onBack: () => void; onRetry: SelectAnalysis;
}) {
  const [analysis, setAnalysis] = useState<AnalysisRegistration | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let timer: number | undefined;
    let alive = true;
    const path = '/analyses/' + id + '/registration';
    async function read() {
      try {
        let value = await api<AnalysisRegistration>(path);
        if (!alive) return;
        if (value.repoId !== repoId) {
          setError('この解析は選択中のリポジトリに属していません。');
          return;
        }
        if (value.pendingRegistration) value = await api<AnalysisRegistration>(path, 'POST', {});
        if (!alive) return;
        setAnalysis(value);
        if (value.state === 'running') timer = window.setTimeout(read, 1300);
      } catch (problem) {
        if (alive) setError(errorMessage(problem));
      }
    }
    void read();
    return () => { alive = false; window.clearTimeout(timer); };
  }, [id, repoId]);

  async function startQuest() {
    if (!analysis?.setId) return;
    setBusy(true);
    setError('');
    try {
      const session = await api<SessionReference>('/sets/' + analysis.setId + '/start', 'POST');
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

  if (error && (!analysis || analysis.state === 'running')) return <ErrorNotice message={error} />;
  if (!analysis || analysis.state === 'running') return <section className="panel workspace-panel loading" role="status">
    <CircularProgress size={22} /><div><h2>資料を解析しています</h2><p>検証を通ったクイズを自動で登録します。</p></div>
  </section>;
  if (analysis.state === 'failed') return <section className="panel workspace-panel">
    <h2>解析を完了できませんでした</h2><ErrorNotice message={analysis.error} />
    <div className="button-row">
      <Button variant="contained" onClick={retry} disabled={busy}>同じ資料をCodexに再送して試す</Button>
      <Button variant="outlined" onClick={onBack}>解析の開始画面に戻る</Button>
    </div>
    <ErrorNotice message={error} />
  </section>;
  return <section className="panel workspace-panel">
    <div className="workspace-heading">
      <h2>クイズの登録結果</h2>
      <Tone>{analysis.registeredCount}件</Tone>
    </div>
    {analysis.setId && <Button variant="contained" onClick={startQuest} disabled={busy}>Questを始める</Button>}
    <ErrorNotice message={error} />
  </section>;
}
