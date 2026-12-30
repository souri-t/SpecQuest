import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Alert, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle,
  LinearProgress, MenuItem, TextField } from '@mui/material';
import { api, dateLabel, ErrorNotice, errorMessage, Evidence, findingLabels, Heading, Icon, Tone, kindLabels } from './ui';
import { RepositoryIssueSettings } from './Issues';
import { SourceExclusionsDialog } from './SourceExclusions';
import { analysisModels, defaultAnalysisSettings, reasoningLabels } from '../shared/contracts';
import type {
  Analysis, AnalysisJob, AnalysisMode, AnalysisProgress, AnalysisRegistration, AnalysisSettings, AnalysisSummary, Branch, Branches, CommitEntry, Navigate,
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
    <Button size="small" onClick={() => go('/sources')}>← 情報源に戻る</Button>
    <Heading title="リポジトリ" purpose="仕様書と実装を解析してクイズを作る">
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

export function RepositoryDialog({ repo, onClose, onSave }: {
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
  const [baseCommit, setBaseCommit] = useState('');
  const [commitInput, setCommitInput] = useState('');
  const [scopeForCommit, setScope] = useState<{ commit: string; baseCommit: string; scope: RepositoryAnalysisScope } | null>(null);
  const scope = scopeForCommit?.commit === commit && scopeForCommit.baseCommit === baseCommit ? scopeForCommit.scope : null;
  const [analyses, setAnalyses] = useState<AnalysisSummary[] | null>(null);
  const [error, setError] = useState('');
  const [issueSettings, setIssueSettings] = useState(false);
  const [showExclusions, setShowExclusions] = useState(false);
  const [exclusionsRevision, setExclusionsRevision] = useState(0);
  const base = '/repositories/' + repo.id;
  const comparisons = new Map(branches.map(b => [b.commit, b.name]));
  for (const entry of history) {
    if (!comparisons.has(entry.commit)) comparisons.set(entry.commit, entry.subject);
  }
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
      api<RepositoryAnalysisScope>(base + '/analysis-scope?commit=' + commit + (baseCommit ? '&baseCommit=' + baseCommit : ''))
        .then((value) => { if (alive) setScope({ commit, baseCommit, scope: value }); })
        .catch((problem: unknown) => alive && setError(errorMessage(problem)));
    }
    return () => { alive = false; };
  }, [base, commit, baseCommit, exclusionsRevision]);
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
          <TextField select label={baseCommit ? "比較先コミット" : "コミット"} value={commit} disabled={!history.length} onChange={(event) => setCommit(event.target.value)}>
            {head && !history.some((item) => item.commit === head) && <MenuItem value={head}>{head.slice(0, 10)} · 最新</MenuItem>}
            {commit && commit !== head && !history.some((item) => item.commit === commit) &&
              <MenuItem value={commit}>{commit.slice(0, 10)} · SHA指定</MenuItem>}
            {history.map((item) => <MenuItem key={item.commit} value={item.commit}>{item.commit.slice(0, 10)} · {item.subject}</MenuItem>)}
          </TextField>
        </div>
        <TextField select label="比較元（差分Quest）" value={baseCommit} sx={{ mt: 2 }}
          onChange={event => setBaseCommit(event.target.value)} slotProps={{ select: { displayEmpty: true }, inputLabel: { shrink: true } }}>
          <MenuItem value="">比較しない</MenuItem>
          {Array.from(comparisons).map(([sha, label]) =>
              <MenuItem key={sha} value={sha} disabled={sha === commit}>{sha.slice(0, 10)} · {label}</MenuItem>)}
          {baseCommit && !comparisons.has(baseCommit) &&
            <MenuItem value={baseCommit}>{baseCommit.slice(0, 10)} · SHA指定</MenuItem>}
        </TextField>
        <details className="omitted">
          <summary>コミットSHAを指定する</summary>
          <form className="approve-row" onSubmit={(event) => { event.preventDefault(); setCommit(commitInput.trim().toLowerCase()); }}>
            <TextField label="コミットSHA" value={commitInput} onChange={(event) => setCommitInput(event.target.value)}
              slotProps={{ htmlInput: { maxLength: 64 } }} />
            <Button type="submit" variant="outlined" disabled={!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(commitInput.trim())}>
              このコミットを表示
            </Button>
            <Button type="button" disabled={!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(commitInput.trim())}
              onClick={() => setBaseCommit(commitInput.trim().toLowerCase())}>比較元に指定</Button>
          </form>
        </details></>}
    </section>
    <ErrorNotice message={error} />
    {analysisId ? <AnalysisRegistrationPanel key={analysisId} id={analysisId} repoId={repo.id} go={go}
      onBack={() => selectAnalysis(null)} onRetry={selectAnalysis} /> : <>
      {commit && !scope && !error && <CircularProgress size={24} aria-label="解析対象を確認中" />}
      {scope && <RepositoryAnalysisStart key={commit + baseCommit} baseCommit={baseCommit} scope={scope} commit={commit} base={base}
        go={go} branch={branch} repoId={repo.id}
        selectAnalysis={selectAnalysis} onExclusions={() => setShowExclusions(true)} />}
      {analyses && analyses.length > 0 && <section className="panel workspace-panel analysis-history">
        <h2>解析履歴・仕様チェック</h2>
        {analyses.map((item) => <button key={item.id} type="button" className="history-row" onClick={() => selectAnalysis(item.id)}>
          <span>{dateLabel(item.createdAt)}{!!item.checkCount && <Tone tone="amber">要確認 {item.checkCount}件</Tone>}</span><code>{item.baseCommit && '差分 ' + item.baseCommit.slice(0, 8) + ' → '}{item.commit.slice(0, 10)}</code>
          <Tone tone={item.state === 'failed' ? 'amber' : 'blue'}>{item.setId ? '登録済み' : { failed: '失敗', running: '解析中', succeeded: '解析完了', cancelled: '中断' }[item.state]}</Tone>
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

export function AnalysisSettingsFields({ settings, setSettings, busy }: {
  settings: AnalysisSettings;
  setSettings: (settings: AnalysisSettings) => void;
  busy: boolean;
}) {
  return <div className="source-model-settings">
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
  </div>;
}

export function AnalysisModeField({ mode, onChange, disabled }: {
  mode: AnalysisMode; onChange: (mode: AnalysisMode) => void; disabled: boolean;
}) {
  return <TextField select fullWidth size="small" label="解析方式" value={mode} disabled={disabled}
    onChange={event => onChange(event.target.value as AnalysisMode)}
    helperText={mode === 'normal' ? 'このコミットを使い、回答と質問を保存しながら1問ずつ出題します。'
      : '対象資料を分割して仕様を抽出し、全体を照合して出題します。'}>
    <MenuItem value="normal">対話型Quest</MenuItem>
    <MenuItem value="precise">精密解析</MenuItem>
  </TextField>;
}

function RepositoryAnalysisStart({ baseCommit, scope, commit, base, selectAnalysis, onExclusions, go, branch, repoId }: {
  go: Navigate; branch: string; repoId: string;
  baseCommit: string; scope: RepositoryAnalysisScope; commit: string; base: string; selectAnalysis: SelectAnalysis; onExclusions: () => void;
}) {
  const [settings, setSettings] = useState(defaultAnalysisSettings);
  const [mode, setMode] = useState<AnalysisMode>('normal');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function analyze() {
    setBusy(true);
    setError('');
    try {
      if (!baseCommit && mode === 'normal') {
        const session = await api<{ id: string }>('/live', 'POST', {
          inputs: [{ id: repoId, version: commit, pin: commit, branch }], settings, confirmed: true,
        });
        go('/quest?live=' + session.id);
        return;
      }
      const value = await api<AnalysisJob>(base + '/analyses', 'POST', { commit, baseCommit: baseCommit || undefined, mode: baseCommit ? 'precise' : mode, confirmed: true, settings });
      selectAnalysis(value.id);
    } catch (problem) { setError(errorMessage(problem)); }
    finally { setBusy(false); }
  }

  const changes = scope.included.filter(file => file.change);
  const canAnalyze = baseCommit ? changes.length : scope.included.length;
  const labels = { added: '追加', modified: '変更', deleted: '削除' };
  return <section className="panel workspace-panel repository-analysis-start">
    <h2>{baseCommit ? '差分Quest' : '仕様解析'}</h2>
    {!baseCommit && <AnalysisModeField mode={mode} onChange={setMode} disabled={busy} />}
    {baseCommit && <><p><code>{baseCommit.slice(0, 10)} → {commit.slice(0, 10)}</code></p>
      <div className="button-row">{(['added', 'modified', 'deleted'] as const).map(kind =>
        <Tone key={kind}>{labels[kind]} {changes.filter(f => f.change === kind).length}ファイル</Tone>)}</div></>}
    <p>{baseCommit ? changes.length ? `変更前後の資料と共通の資料 ${scope.included.length - changes.length} 件をCodexに送り、外部仕様の変更を出題します。`
      : '対象ファイルに差分がありません。別の比較元を選んでください。' : scope.included.length ? `テストコードを除いた資料 ${scope.included.length} 件を対象に、検証を通ったクイズを登録します。`
      : 'このコミットに解析対象の資料はありません。'}</p>
    <div className="button-row">
      <Button variant="contained" onClick={analyze} disabled={busy || !canAnalyze}>
        {busy ? '解析資料を読み取り中…' : baseCommit ? '差分Questを作る' : mode === 'normal' ? 'Questを開始' : '仕様を解析してクイズを作る'}
      </Button>
    </div>
    <ErrorNotice message={error} />
    <details className="omitted">
      <summary>解析設定</summary>
      <AnalysisSettingsFields settings={settings} setSettings={setSettings} busy={busy} />
      <Button size="small" onClick={onExclusions} disabled={busy}>解析対象・文書フォルダ設定</Button>
    </details>
    <details className="omitted">
      <summary>対象 {scope.included.length} 件・除外 {scope.omitted.length} 件（テスト {scope.testFiles} 件）</summary>
      <div className="repository-analysis-file-list">
        {[...changes, ...scope.included.filter(f => !f.change)].map(({ path, change, kind }) => <p key={path}>{change ? labels[change] + ' · ' : baseCommit ? '共通 · ' : ''}<code>{path}</code> · {kindLabels[kind]}</p>)}
        <h3>対象外</h3>
        {scope.omitted.map(({ path, reason }) => <p key={path}><code>{path}</code> · {reason}</p>)}
      </div>
      <Button size="small" onClick={onExclusions} disabled={busy}>対象を見直す</Button>
    </details>
  </section>;
}

const stageLabels: Record<AnalysisProgress['stage'], string> = {
  exploring: '資料を探索して問題を生成しています',
  retrying: '別の手がかりで資料を再確認し、問題を作り直しています',
  extracting: '仕様を抽出しています',
  combining: '仕様を統合しています',
  generating: '問題を生成しています',
  reviewing: '問題と根拠を検証しています',
};

function durationLabel(ms: number) {
  const seconds = Math.floor(ms / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  return (hours ? hours + '時間' : '') + (hours || minutes ? minutes + '分' : '') + seconds % 60 + '秒';
}

function AnalysisStatus({ progress, elapsedMs, cancelling, onCancel }: {
  progress?: AnalysisProgress; elapsedMs?: number; cancelling: boolean; onCancel?: () => void;
}) {
  const extraction = progress?.extraction;
  const exploration = progress?.exploration;
  const activity = exploration?.lastAction && {
    list_files: 'ファイル一覧を確認',
    search_text: '本文を検索',
    read_file: '本文を読み取り',
  }[exploration.lastAction];
  const completed = extraction ? extraction.analyzed + extraction.reused : 0;
  const percent = extraction ? Math.floor(100 * completed / extraction.total) : 0;
  const remaining = extraction?.estimatedRemainingMs;
  return <section className="panel workspace-panel loading" role="status">
    <CircularProgress size={22} aria-hidden="true" />
    <div style={{ flex: 1, minWidth: 0 }}>
      <h2>{cancelling ? '解析を中断しています' : progress ? stageLabels[progress.stage] : '資料を解析しています'}</h2>
      {exploration && <>
        <LinearProgress aria-label="簡易解析を実行中" sx={{ my: 1, borderRadius: 2 }} />
        <p>本文を読んだファイル {exploration.filesRead}件 ・ 検索 {exploration.searches}回</p>
        {activity && progress.stage !== 'reviewing' && <p>直近の操作　{activity}</p>}
        {exploration.lastPath && <p style={{ overflowWrap: 'anywhere' }}>最後に読んだファイル　{exploration.lastPath}</p>}
      </>}
      {!extraction && elapsedMs !== undefined && <p>経過 {durationLabel(elapsedMs)}</p>}
      {extraction && <>
        <p>仕様抽出 {completed} / {extraction.total}件（{percent}%）</p>
        <LinearProgress variant="determinate" value={percent} aria-label="仕様抽出の進捗" sx={{ my: 1, borderRadius: 2 }} />
        <p>新規解析 {extraction.analyzed} / {extraction.toAnalyze}件 ・ キャッシュ再利用 {extraction.reused}件</p>
        <p>経過 {durationLabel(elapsedMs ?? 0)} ・ 仕様抽出の推定残り {remaining === undefined ? '計算中' : durationLabel(remaining)}</p>
      </>}
      {onCancel && <Button sx={{ mt: 2 }} variant="outlined" disabled={cancelling} onClick={onCancel}>解析を中断</Button>}
    </div>
  </section>;
}

export function AnalysisRegistrationPanel({ id, repoId, go, onBack, onRetry }: {
  id: string; repoId: string | null; go: Navigate; onBack: () => void; onRetry: SelectAnalysis;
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
        setError('');
        if (value.state === 'running') timer = window.setTimeout(read, 1300);
      } catch (problem) {
        if (alive) {
          setError(errorMessage(problem));
          timer = window.setTimeout(read, 3000);
        }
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

  async function cancel() {
    setBusy(true);
    setError('');
    try {
      const result = await api<AnalysisRegistration>('/analyses/' + id + '/cancel', 'POST', {});
      setAnalysis(result);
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

  if (!analysis || analysis.state === 'running') return <>
    <AnalysisStatus progress={analysis?.progress} elapsedMs={analysis?.elapsedMs} cancelling={busy || Boolean(analysis?.cancelling)} onCancel={analysis?.cancelling === undefined ? undefined : cancel} />
    <ErrorNotice message={error} />
  </>;
  if (analysis.state === 'cancelled') return <section className="panel workspace-panel">
    <h2>解析を中断しました</h2>
    <div className="button-row">
      <Button variant="contained" onClick={retry} disabled={busy}>同じ資料で再開</Button>
      <Button variant="outlined" onClick={onBack}>解析の開始画面に戻る</Button>
    </div>
    <ErrorNotice message={error} />
  </section>;
  if (analysis.state === 'failed') return <section className="panel workspace-panel">
    <h2>解析を完了できませんでした</h2><ErrorNotice message={analysis.error} />
    <div className="button-row">
      <Button variant="contained" onClick={retry} disabled={busy}>同じ資料をCodexに再送して試す</Button>
      <Button variant="outlined" onClick={onBack}>解析の開始画面に戻る</Button>
    </div>
    <ErrorNotice message={error} />
  </section>;
  return <><section className="panel workspace-panel">
    <div className="workspace-heading">
      <h2>クイズの登録結果</h2>
      <Tone>{analysis.registeredCount}件</Tone>
    </div>
    {!analysis.setId && <Button variant="outlined" onClick={onBack}>出題条件を見直す</Button>}
    {analysis.setId && <Button variant="contained" onClick={startQuest} disabled={busy}>Questを始める</Button>}
    <ErrorNotice message={error} />
  </section><SpecificationChecks id={id} go={go} retry={retry} retrying={busy} /></>;
}

function SpecificationChecks({ id, go, retry, retrying }: { id: string; go: Navigate; retry: () => void; retrying: boolean }) {
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    api<Analysis>('/analyses/' + id).then(value => alive && setAnalysis(value))
      .catch(problem => alive && setError(errorMessage(problem)));
    return () => { alive = false; };
  }, [id]);

  async function record(findingId: string) {
    setBusy(true);
    try {
      const item = await api<{ id: string }>('/analyses/' + id + '/checks', 'POST', { findingId });
      go('/discoveries?item=' + item.id);
    } catch (problem) { setError(errorMessage(problem)); }
    finally { setBusy(false); }
  }

  if (!analysis) return error ? <ErrorNotice message={error} /> : <CircularProgress size={24} />;
  const coverage = analysis.result?.coverage;
  const findings = analysis.result?.findings ?? [];
  const checks = findings.filter(f => f.kind === 'Discrepancy' || f.kind === 'Undetermined');
  return <section className="panel workspace-panel">
    <div className="workspace-heading"><div><h2>仕様チェック</h2>
      <p>{coverage?.title}{coverage?.baseCommit && '差分Quest · ' + coverage.baseCommit.slice(0, 10) + ' → '}{analysis.commit.slice(0, 10)}</p>
    </div><Tone tone={checks.length ? 'amber' : 'neutral'}>確認候補 {checks.length}件</Tone></div>
    {coverage && !coverage.baseCommit && <p className="muted">{coverage.mode === 'normal' ? '簡易解析 · 探索した範囲で確認' : '精密解析'}</p>}
    {coverage?.options && <p className="muted">指定 {coverage.options.count}問 · {coverage.options.level} · {coverage.options.angles.join('、') || '観点おまかせ'}
      {coverage.options.features?.length ? ' · 対象機能 ' + coverage.options.features.map(f=>f.name).join('、') : ''}
      {coverage.options.note && ' · ' + coverage.options.note}</p>}
    {coverage?.options?.quick && <p className="muted">一部の資料から生成 · 対象外の解析単位 {coverage.cache?.skipped ?? 0}件</p>}
    {coverage?.cache && <p className="muted">資料解析（分割単位）　再利用 {coverage.cache.reused}件 / 新規解析 {coverage.cache.analyzed}件</p>}
    {analysis.result?.questions.length === 0 && <Alert severity="warning">
      {analysis.result.omitted?.questions
        ? `出題案${analysis.result.omitted.questions}問は、根拠や出題範囲の検証で除外されました。`
        : '今回確認した資料から、正答が一つに決まる出題案を作れませんでした。'}
      {coverage?.mode === 'normal' && <div><Button disabled={retrying} onClick={retry}>同じ資料・条件で再探索</Button></div>}
    </Alert>}
    {coverage?.options && !!analysis.result?.questions.length && analysis.result.questions.length < coverage.options.count &&
      <Alert severity="info">指定数のうち、出題条件と根拠の検証を通った問題のみ登録しました。{analysis.result?.omitted?.questions ?? 0}問が検証で除外されました。</Alert>}
    {coverage?.inputs && <details className="omitted"><summary>使用した情報源 {coverage.inputs.length}件</summary>
      {coverage.inputs.map(i => <p key={i.id}>{i.name} · <code>{i.version}</code></p>)}</details>}
    <p>AIによる確認候補です。引用を比較して、調査したい項目を登録してください。</p>
    {!!coverage?.unreadable.length && <details className="omitted"><summary>読み取れなかった資料 {coverage.unreadable.length}件</summary>
      {coverage.unreadable.map(file => <p key={file.path}>{file.path} · {file.reason}</p>)}</details>}
    {(['Discrepancy', 'Undetermined'] as const).map(kind => {
      const group = checks.filter(f => f.kind === kind);
      return <div className="check-group" key={kind}><h3>{findingLabels[kind]} · {group.length}件</h3>
        {group.map(f => <details key={f.id} className="check-item">
          <summary>{f.title}</summary><p>{f.detail}</p>
          <Evidence evidence={f.evidence} commit={analysis.commit} />
          <Button disabled={busy} variant="outlined" size="small" onClick={() => record(f.id)}>Discovery Logに登録して開く</Button>
        </details>)}</div>;
    })}
    <ErrorNotice message={error} />
  </section>;
}
