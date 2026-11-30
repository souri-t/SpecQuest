import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Alert, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, MenuItem, TextField } from '@mui/material';
import type { Discovery, DiscoveryIssues, IssueDraft, IssueProvider, IssueSettings, Repository } from '../shared/contracts';
import { issueProviders } from '../shared/contracts';
import { api, ErrorNotice, errorMessage } from './ui';

const providerLabels: Record<IssueProvider, string> = { github: 'GitHub', gitlab: 'GitLab', gitea: 'Gitea' };

export function RepositoryIssueSettings({ repo, onClose }: { repo: Repository; onClose: () => void }) {
  const [settings, setSettings] = useState<IssueSettings | null>(null);
  const [provider, setProvider] = useState<IssueProvider | ''>('');
  const [apiBase, setApiBase] = useState('');
  const [tokenEnv, setTokenEnv] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const path = '/repositories/' + repo.id + '/issue-settings';
  useEffect(() => {
    let alive = true;
    api<IssueSettings>(path).then((value) => {
      if (!alive) return;
      const host = new URL(repo.url).hostname;
      const suggested = host === 'github.com' ? 'github' : host === 'gitlab.com' ? 'gitlab' : '';
      setSettings(value);
      setProvider(value.connection?.provider ?? suggested);
      setApiBase(value.connection?.apiBase ?? '');
      setTokenEnv(value.connection?.tokenEnv ?? '');
    }).catch((problem: unknown) => alive && setError(errorMessage(problem)));
    return () => { alive = false; };
  }, [path, repo.url]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const value = await api<IssueSettings>(path, 'PUT', { provider: provider || null, apiBase, tokenEnv: tokenEnv.trim() });
      setSettings(value);
      setApiBase(value.connection?.apiBase ?? '');
      setTokenEnv(value.connection?.tokenEnv ?? '');
    } catch (problem) { setError(errorMessage(problem)); }
    finally { setBusy(false); }
  }

  return <Dialog open onClose={() => !busy && onClose()} fullWidth maxWidth="sm" aria-labelledby="issue-settings-title">
    <form onSubmit={save}>
      <DialogTitle id="issue-settings-title">Issue連携設定</DialogTitle>
      <DialogContent>
        <div className="form-stack dialog-fields">
          <p className="breakable">{repo.url}</p>
          {!settings && !error && <CircularProgress size={24} aria-label="設定を読み込み中" />}
          {settings && <>
            <TextField select label="Issueサービス" value={provider || 'off'} disabled={busy}
              onChange={(event) => { const next = event.target.value; setProvider(next === 'off' ? '' : next as IssueProvider); setApiBase(''); }}>
              <MenuItem value="off">連携しない</MenuItem>
              {issueProviders.map((value) => <MenuItem key={value} value={value}>{providerLabels[value]}</MenuItem>)}
            </TextField>
            {provider && <>
              <TextField label="Issue APIのベースURL" type="url" value={apiBase} onChange={(event) => setApiBase(event.target.value)}
                disabled={busy} helperText="空欄の場合は、登録URLとサービスから決めます。" />
              <TextField label="投稿用キーの環境変数名" value={tokenEnv} onChange={(event) => setTokenEnv(event.target.value)}
                placeholder="SPECQUEST_ISSUE_TOKEN_TEAM_REPO" disabled={busy} required
                helperText="サーバーに設定した変数名を入力します。Docker Composeでは .env.issues を使えます。" />
            </>}
            {settings.connection && <Alert severity={settings.tokenAvailable ? 'success' : 'warning'}>
              {settings.tokenAvailable ? '接続設定を保存済み。投稿用キーはサーバーにあります。'
                : '接続設定を保存済み。サーバーに投稿用キーを設定してください。'}
            </Alert>}
          </>}
        </div>
        <ErrorNotice message={error} />
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={busy}>閉じる</Button>
        <Button variant="contained" type="submit" disabled={!settings || busy}>設定を保存</Button>
      </DialogActions>
    </form>
  </Dialog>;
}

function initialDraft(item: Discovery): IssueDraft {
  const refs = item.question.evidence.map(({ path, unit, start, end }) =>
    '- ' + path + ' ' + (unit === 'page' ? 'ページ' : '行') + ' ' + start + (end === start ? '' : '–' + end));
  return {
    title: ('調査依頼 ' + item.question.prompt.replace(/\s+/g, ' ')).slice(0, 200),
    body: [
      '## 確認したいこと', item.question.prompt, '',
      '## 記録された認識・コメント', item.recognition || item.question.choices[item.selected], item.detail, item.userEvidence, '',
      '## 出題時の資料に基づく回答', item.question.choices[item.question.correctIndex], '',
      '## 根拠', item.origin.commit ? 'コミット `' + item.origin.commit + '`' : '', ...refs, '',
      '## 次に確認すること', '対象バージョンで実際の挙動を確認する。', '',
    ].join('\n').slice(0, 12000),
  };
}

export function DiscoveryIssueDialog({ item, onClose, onSettings }: { item: Discovery; onClose: () => void; onSettings: (id: string) => void }) {
  const [result, setResult] = useState<DiscoveryIssues | null>(null);
  const [draft, setDraft] = useState<IssueDraft>(() => initialDraft(item));
  const [mode, setMode] = useState<'create' | 'comment'>('create');
  const [number, setNumber] = useState('');
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [discard, setDiscard] = useState(false);
  const path = '/discoveries/' + item.id + '/issue';
  useEffect(() => {
    let alive = true;
    api<DiscoveryIssues>(path).then((value) => {
      if (!alive) return;
      setResult(value);
      if (value.link && value.linkedToCurrentConnection) {
        setMode('comment');
        setNumber(String(value.link.number));
      }
    }).catch((problem: unknown) => alive && setError(errorMessage(problem)));
    return () => { alive = false; };
  }, [path]);

  const connection = result?.settings.connection;
  const validNumber = /^\d+$/.test(number) && Number.isSafeInteger(Number(number)) && Number(number) > 0;
  const canPost = result?.settings.tokenAvailable && !result.pending && !busy && draft.body.trim() &&
    (mode === 'create' ? draft.title.trim() && !result.linkedToCurrentConnection : validNumber);

  async function generate() {
    setBusy('draft'); setError(''); setNotice('');
    try { setDraft(await api<IssueDraft>(path + '/draft', 'POST', { confirmed: true })); }
    catch (problem) { setError(errorMessage(problem)); }
    finally { setBusy(''); }
  }

  function showPosted(value: DiscoveryIssues) {
    setResult(value);
    if (value.link && value.linkedToCurrentConnection) {
      setMode('comment');
      setNumber(String(value.link.number));
    }
  }

  async function submit() {
    if (!canPost) return;
    setBusy('post'); setError(''); setNotice('');
    try {
      showPosted(await api<DiscoveryIssues>(path, 'POST', {
        ...draft, connectionId: result.connectionId, requestId: crypto.randomUUID(),
        issueNumber: mode === 'comment' ? Number(number) : null, confirmed: true,
      }));
      setDraft({ title: draft.title, body: '' });
      setNotice(mode === 'create' ? 'Issueを作成しました。' : 'Issueにコメントを追加しました。');
    } catch (problem) {
      setError(errorMessage(problem));
      try { showPosted(await api<DiscoveryIssues>(path)); } catch {}
    } finally { setBusy(''); }
  }

  async function reconcile() {
    setBusy('check'); setError(''); setNotice('');
    try {
      const value = await api<DiscoveryIssues>(path + '/reconcile', 'POST', { discard });
      showPosted(value);
      if (!value.pending && !discard) setDraft({ title: draft.title, body: '' });
      setNotice(value.pending ? '対象のIssueで投稿を確認してください。' : '投稿結果を更新しました。');
      setDiscard(false);
    } catch (problem) { setError(errorMessage(problem)); }
    finally { setBusy(''); }
  }

  async function copy() {
    setError(''); setNotice('');
    try {
      await navigator.clipboard.writeText(mode === 'create' ? draft.title + '\n\n' + draft.body : draft.body);
      setNotice('下書きをコピーしました。');
    } catch (problem) { setError(errorMessage(problem)); }
  }

  return <Dialog open onClose={() => !busy && onClose()} fullWidth maxWidth="md" aria-labelledby="discovery-issue-title">
      <DialogTitle id="discovery-issue-title">Issueに書き込む</DialogTitle>
      <DialogContent>
        <div className="form-stack dialog-fields">
          {result?.link && <div><a href={result.link.url} target="_blank" rel="noreferrer">連携したIssue #{result.link.number}を開く</a></div>}
          {!result && !error && <CircularProgress size={24} aria-label="接続先を読み込み中" />}
          {connection && <div className="breakable">
            <strong>{providerLabels[connection.provider]} · {connection.projectPath}</strong>
            <p className="muted compact">{connection.apiBase}</p>
          </div>}
          {result && !result.settings.tokenAvailable && <Alert severity="info">
            {result.repository ? '投稿にはリポジトリのIssue連携設定とサーバーの投稿用キーが必要です。' : 'この発見事項はサンプルです。下書きはコピーできます。'}
            {result.repository && <Button type="button" size="small" onClick={() => onSettings(result.repository!.id)} disabled={Boolean(busy)}>連携設定へ</Button>}
          </Alert>}
          {result?.pending && <Alert severity="warning">
            前回の投稿結果が確認待ちです。
            <div className="button-row">
              <Button type="button" size="small" onClick={reconcile} disabled={Boolean(busy) || !result.settings.tokenAvailable}>
                {discard ? '未投稿を確認済みとして解除する' : '投稿結果を確認'}
              </Button>
              {!discard && <Button type="button" size="small" onClick={() => setDiscard(true)} disabled={Boolean(busy)}>
                未投稿を確認済み
              </Button>}
            </div>
            {discard && <p>接続先に投稿されていないことを確認してください。解除後は新しい投稿を送信できます。</p>}
          </Alert>}
          <TextField select label="投稿方法" value={mode} onChange={(event) => setMode(event.target.value as 'create' | 'comment')} disabled={Boolean(busy)}>
            <MenuItem value="create" disabled={result?.linkedToCurrentConnection}>新規Issue</MenuItem>
            <MenuItem value="comment">既存Issueに追記</MenuItem>
          </TextField>
          {mode === 'comment' && <TextField label="Issue番号" value={number} onChange={(event) => setNumber(event.target.value)}
            disabled={Boolean(busy)} slotProps={{ htmlInput: { inputMode: 'numeric' } }} />}
          {mode === 'create' && <TextField label="タイトル" value={draft.title} onChange={(event) => setDraft({ ...draft, title: event.target.value })}
            disabled={Boolean(busy)} slotProps={{ htmlInput: { maxLength: 200 } }} />}
          <TextField label="投稿本文（Markdown）" value={draft.body} onChange={(event) => setDraft({ ...draft, body: event.target.value })}
            multiline minRows={10} maxRows={16} disabled={Boolean(busy)} slotProps={{ htmlInput: { maxLength: 12000 } }} />
          <div className="button-row">
            <Button type="button" variant="outlined" onClick={generate} disabled={Boolean(busy)}>
              {busy === 'draft' ? '下書きを生成中…' : '発見事項と根拠をCodexに送って下書き'}
            </Button>
            <Button type="button" onClick={copy} disabled={Boolean(busy) || !draft.body.trim()}>下書きをコピー</Button>
          </div>
          {notice && <Alert severity="success">{notice}</Alert>}
        </div>
        <ErrorNotice message={error} />
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={Boolean(busy)}>閉じる</Button>
        <Button variant="contained" type="button" onClick={submit} disabled={!canPost}>{mode === 'create' ? 'Issueを作成' : 'コメントを投稿'}</Button>
      </DialogActions>
  </Dialog>;
}
