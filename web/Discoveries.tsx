import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, MenuItem, TextField, useMediaQuery } from '@mui/material';
import { api, causeLabels, dateLabel, ErrorNotice, errorMessage, Evidence, findingTypeLabels, Heading, Icon, letters, statusLabels, Tone } from './ui';
import { discoveryPriorities } from '../shared/contracts';
import type { Discovery, DiscoveryFeedbackType, DiscoveryPriority, DiscoveryStatus, Navigate, ResolutionCause } from '../shared/contracts';
import { DiagramFigure } from './Diagrams';
import { DiscoveryIssueDialog } from './Issues';

type PrioritySelection = DiscoveryPriority | 'unset';
const priorityLabels: Record<PrioritySelection, string> = { High: '高', Medium: '中', Low: '低', unset: '未設定' };
const priorityOrder = [...discoveryPriorities, null];

export function Discoveries({ go }: { go: Navigate }) {
  const [items, setItems] = useState<Discovery[] | null>(null);
  const [error, setError] = useState('');
  const [type, setType] = useState<DiscoveryFeedbackType | ''>('');
  const [status, setStatus] = useState<DiscoveryStatus | ''>('');
  const [priority, setPriority] = useState<PrioritySelection | 'all'>('all');
  const [sort, setSort] = useState<'newest' | 'priority'>('newest');
  const [detail, setDetail] = useState<Discovery | null>(null);
  useEffect(() => {
    let alive = true;
    api<Discovery[]>('/discoveries').then((value) => alive && setItems(value))
      .catch((problem: unknown) => alive && setError(errorMessage(problem)));
    return () => { alive = false; };
  }, []);
  const visible = (items ?? []).filter((item) => (!type || item.type === type) && (!status || item.status === status) &&
    (priority === 'all' || (item.priority ?? 'unset') === priority));
  if (sort === 'priority') {
    visible.sort((first, second) => priorityOrder.indexOf(first.priority) - priorityOrder.indexOf(second.priority));
  }

  return <>
    <Heading title="Discovery Log" purpose="回答で見つかった認識のずれを記録し、対応を追う" />
    <ErrorNotice message={error} />
    {!items && !error && <CircularProgress size={25} aria-label="読み込み中" />}
    {items && <>
      <section className="metric-grid" aria-label="発見事項の件数">
        {([['認識差異', items.filter((item) => item.type === 'RecognitionMismatch').length, 'git'],
          ['違和感', items.filter((item) => item.type === 'Discomfort').length, 'light'],
          ['不正解', items.filter((item) => item.type === 'IncorrectAnswer').length, 'log'],
          ['解消済み', items.filter((item) => item.status === 'Resolved').length, 'check']] as const).map(([label, value, icon]) =>
          <div className="panel metric" key={label}><span className="tile-icon small"><Icon name={icon} size={19} /></span>
            <div><span>{label}</span><strong>{value}<small> 件</small></strong></div></div>)}
      </section>
      <section className="panel workspace-panel">
        <div className="workspace-heading"><div><h2>発見事項</h2><p>{visible.length}件を表示</p></div></div>
        <div className="revision-fields log-filters">
          <TextField select label="種別" value={type} onChange={(event) => setType(event.target.value as DiscoveryFeedbackType | '')}>
            <MenuItem value="">すべての種別</MenuItem>
            {Object.entries(findingTypeLabels).map(([key, label]) => <MenuItem key={key} value={key}>{label}</MenuItem>)}
          </TextField>
          <TextField select label="対応状況" value={status} onChange={(event) => setStatus(event.target.value as DiscoveryStatus | '')}>
            <MenuItem value="">すべての対応状況</MenuItem>
            {Object.entries(statusLabels).map(([key, label]) => <MenuItem key={key} value={key}>{label}</MenuItem>)}
          </TextField>
          <TextField select label="優先度" value={priority} onChange={(event) => setPriority(event.target.value as PrioritySelection | 'all')}>
            <MenuItem value="all">すべての優先度</MenuItem>
            {discoveryPriorities.map((value) => <MenuItem key={value} value={value}>{priorityLabels[value]}</MenuItem>)}
            <MenuItem value="unset">{priorityLabels.unset}</MenuItem>
          </TextField>
          <TextField select label="並べ替え" value={sort} onChange={(event) => setSort(event.target.value as 'newest' | 'priority')}>
            <MenuItem value="newest">新しい順</MenuItem>
            <MenuItem value="priority">優先度が高い順</MenuItem>
          </TextField>
        </div>
        {!visible.length && <div className="empty-state inline-empty">
          <span className="tile-icon"><Icon name="log" size={25} /></span>
          <h3>{items.length ? '条件に合う発見事項がありません' : '発見事項はまだありません'}</h3>
          <p>{items.length ? '絞り込みの条件を変えてください。' : 'Questの振り返りを保存すると、不正解、認識差異、違和感がここに表示されます。'}</p>
          {!items.length && <Button variant="outlined" onClick={() => go('/quest')}>Questを開く</Button>}
        </div>}
        {visible.map((item) => <button type="button" className="log-row" onClick={() => setDetail(item)} key={item.id}>
          <div className="log-row-main"><div className="log-row-meta">
            <Tone tone={item.type === 'Discomfort' ? 'amber' : 'blue'}>{findingTypeLabels[item.type]}</Tone>
            <Tone tone={item.priority === 'High' ? 'amber' : 'neutral'}>優先度 {priorityLabels[item.priority ?? 'unset']}</Tone>
            <span>{item.title}</span><span>{dateLabel(item.createdAt)}</span></div>
          <strong>{item.question.prompt}</strong>
          <span className="log-comment">{item.recognition || item.detail || 'コメントなし'}</span></div>
          <Tone tone={item.status === 'Resolved' ? 'green' : 'neutral'}>{statusLabels[item.status]}</Tone>
          <Icon name="chevron" size={17} />
        </button>)}
      </section>
    </>}
    {detail && <DiscoveryDialog item={detail} onClose={() => setDetail(null)} onSettings={(id) => go('/repositories?repo=' + id)} onSave={(result) => {
      setItems((current) => current?.map((item) => item.id === result.id ? result : item) ?? null);
      setDetail(null);
    }} />}
  </>;
}

function DiscoveryDialog({ item, onClose, onSave, onSettings }: {
  item: Discovery; onClose: () => void; onSave: (item: Discovery) => void; onSettings: (id: string) => void;
}) {
  const [status, setStatus] = useState(item.status);
  const [priority, setPriority] = useState<PrioritySelection>(item.priority ?? 'unset');
  const [cause, setCause] = useState<ResolutionCause | ''>(item.cause ?? '');
  const [note, setNote] = useState(item.resolutionNote ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [issue, setIssue] = useState(false);
  const fullScreen = useMediaQuery('(max-width:600px)');
  const question = item.question;
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true); setError('');
    const nextPriority = priority === 'unset' ? null : priority;
    try {
      onSave(await api<Discovery>('/discoveries/' + item.id, 'PATCH', {
        status, cause, resolutionNote: note, priority: nextPriority === item.priority ? undefined : nextPriority,
      }));
    }
    catch (problem) { setError(errorMessage(problem)); }
    finally { setBusy(false); }
  }

  return <><Dialog open onClose={() => !busy && onClose()} fullWidth fullScreen={fullScreen} maxWidth="lg"
    slotProps={{ paper: { className: 'discovery-detail-paper' } }} aria-labelledby="discovery-title">
    <form className="discovery-detail-form" onSubmit={save}>
      <DialogTitle id="discovery-title">発見事項の詳細</DialogTitle>
      <DialogContent dividers>
        <div className="discovery-detail-grid">
          <div className="dialog-fields">
            <Tone tone={item.type === 'Discomfort' ? 'amber' : 'blue'}>{findingTypeLabels[item.type]}</Tone>
            <h3>{question.prompt}</h3>
            {question.diagram && <DiagramFigure diagram={question.diagram} />}
            <div className="answer-summary"><span>自分の回答</span><strong>{letters[item.selected]}. {question.choices[item.selected]}</strong></div>
            <div className="answer-summary"><span>資料の回答</span><strong>{letters[question.correctIndex]}. {question.choices[question.correctIndex]}</strong></div>
            <Evidence evidence={question.evidence} commit={item.origin.commit} />
            <dl className="discovery-fields">
              <dt>認識していた仕様</dt><dd>{item.recognition || '入力なし'}</dd>
              <dt>コメント</dt><dd>{item.detail || '入力なし'}</dd>
              <dt>根拠・関連資料</dt><dd>{item.userEvidence || '入力なし'}</dd>
            </dl>
          </div>
          <div className="form-stack">
            <div className="button-row"><Button variant="outlined" type="button" disabled={busy}
              onClick={() => setIssue(true)}>Issueに書き込む</Button></div>
            <TextField select label="対応状況" value={status} onChange={(event) => setStatus(event.target.value as DiscoveryStatus)}>
              {Object.entries(statusLabels).map(([key, label]) => <MenuItem key={key} value={key}>{label}</MenuItem>)}
            </TextField>
            <TextField select label="優先度" value={priority} onChange={(event) => setPriority(event.target.value as PrioritySelection)}>
              <MenuItem value="unset">{priorityLabels.unset}</MenuItem>
              {discoveryPriorities.map((value) => <MenuItem key={value} value={value}>{priorityLabels[value]}</MenuItem>)}
            </TextField>
            <TextField select label="原因" value={cause} onChange={(event) => setCause(event.target.value as ResolutionCause | '')} required={status === 'Resolved'}>
              <MenuItem value="">未確定</MenuItem>
              {Object.entries(causeLabels).map(([key, label]) => <MenuItem key={key} value={key}>{label}</MenuItem>)}
            </TextField>
            <TextField label="対応メモ" value={note} onChange={(event) => setNote(event.target.value)} required={status === 'Resolved'}
              multiline minRows={7} slotProps={{ htmlInput: { maxLength: 2500 } }} />
          </div>
        </div>
        <ErrorNotice message={error} />
      </DialogContent>
      <DialogActions><Button onClick={onClose} disabled={busy}>閉じる</Button>
        <Button type="submit" variant="contained" disabled={busy || (status === 'Resolved' && (!cause || !note.trim()))}>対応を保存</Button></DialogActions>
    </form>
  </Dialog>
    {issue && <DiscoveryIssueDialog item={item} onClose={() => setIssue(false)} onSettings={onSettings} />}
  </>;
}
