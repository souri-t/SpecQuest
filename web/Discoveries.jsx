import React, { useEffect, useState } from 'react';
import { Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, MenuItem, TextField } from '@mui/material';
import { api, causeLabels, dateLabel, ErrorNotice, Evidence, findingTypeLabels, Heading, Icon, letters, statusLabels, Tone } from './ui';

export function Discoveries({ go }) {
  const [items, setItems] = useState(null);
  const [error, setError] = useState('');
  const [type, setType] = useState('');
  const [status, setStatus] = useState('');
  const [detail, setDetail] = useState(null);
  useEffect(() => {
    let alive = true;
    api('/discoveries').then((value) => alive && setItems(value)).catch((problem) => alive && setError(problem.message));
    return () => { alive = false; };
  }, []);
  const visible = items?.filter((item) => (!type || item.type === type) && (!status || item.status === status));

  return <>
    <Heading label="Discovery Log" title="発見事項台帳" description="Questで見つけた認識差異や違和感を確認し、対応を記録します。" />
    <ErrorNotice message={error} />
    {!items && !error && <CircularProgress size={25} aria-label="読み込み中" />}
    {items && <>
      <section className="metric-grid" aria-label="発見事項の件数">
        {[['認識差異', items.filter((item) => item.type === 'RecognitionMismatch').length, 'git'],
          ['違和感', items.filter((item) => item.type === 'Discomfort').length, 'light'],
          ['解消済み', items.filter((item) => item.status === 'Resolved').length, 'check']].map(([label, value, icon]) =>
          <div className="panel metric" key={label}><span className="tile-icon small"><Icon name={icon} size={19} /></span>
            <div><span>{label}</span><strong>{value}<small> 件</small></strong></div></div>)}
      </section>
      <section className="panel workspace-panel">
        <div className="workspace-heading"><div><h2>発見事項</h2><p>{visible.length}件を表示</p></div></div>
        <div className="revision-fields log-filters">
          <TextField select label="種別" value={type} onChange={(event) => setType(event.target.value)}>
            <MenuItem value="">すべての種別</MenuItem>
            {Object.entries(findingTypeLabels).map(([key, label]) => <MenuItem key={key} value={key}>{label}</MenuItem>)}
          </TextField>
          <TextField select label="対応状況" value={status} onChange={(event) => setStatus(event.target.value)}>
            <MenuItem value="">すべての対応状況</MenuItem>
            {Object.entries(statusLabels).map(([key, label]) => <MenuItem key={key} value={key}>{label}</MenuItem>)}
          </TextField>
        </div>
        {!visible.length && <div className="empty-state inline-empty">
          <span className="tile-icon"><Icon name="log" size={25} /></span>
          <h3>{items.length ? '条件に合う発見事項がありません' : '発見事項はまだありません'}</h3>
          <p>{items.length ? '種別や対応状況の条件を変えてください。' : 'Questの回答後に、認識差異や違和感を保存するとここに表示されます。'}</p>
          {!items.length && <Button variant="outlined" onClick={() => go('/quest')}>Questを開く</Button>}
        </div>}
        {visible.map((item) => <button type="button" className="log-row" onClick={() => setDetail(item)} key={item.id}>
          <div className="log-row-main"><div className="log-row-meta">
            <Tone tone={item.type === 'Discomfort' ? 'amber' : 'blue'}>{findingTypeLabels[item.type]}</Tone>
            <span>{item.title}</span><span>{dateLabel(item.createdAt)}</span></div>
          <strong>{item.question.prompt}</strong>
          <span className="log-comment">{item.recognition || item.detail || 'コメントなし'}</span></div>
          <Tone tone={item.status === 'Resolved' ? 'green' : 'neutral'}>{statusLabels[item.status]}</Tone>
          <Icon name="chevron" size={17} />
        </button>)}
      </section>
    </>}
    {detail && <DiscoveryDialog item={detail} onClose={() => setDetail(null)} onSave={(result) => {
      setItems((current) => current.map((item) => item.id === result.id ? result : item));
      setDetail(null);
    }} />}
  </>;
}

function DiscoveryDialog({ item, onClose, onSave }) {
  const [status, setStatus] = useState(item.status);
  const [cause, setCause] = useState(item.cause ?? '');
  const [note, setNote] = useState(item.resolutionNote ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const question = item.question;
  async function save(event) {
    event.preventDefault();
    setBusy(true); setError('');
    try { onSave(await api('/discoveries/' + item.id, 'PATCH', { status, cause, resolutionNote: note })); }
    catch (problem) { setError(problem.message); }
    finally { setBusy(false); }
  }

  return <Dialog open onClose={() => !busy && onClose()} fullWidth maxWidth="sm" aria-labelledby="discovery-title">
    <form onSubmit={save}>
      <DialogTitle id="discovery-title">発見事項の詳細</DialogTitle>
      <DialogContent>
        <div className="dialog-fields">
          <Tone tone={item.type === 'Discomfort' ? 'amber' : 'blue'}>{findingTypeLabels[item.type]}</Tone>
          <h3>{question.prompt}</h3>
          <div className="answer-summary"><span>自分の回答</span><strong>{letters[item.selected]}. {question.choices[item.selected]}</strong></div>
          <div className="answer-summary"><span>資料の回答</span><strong>{letters[question.correctIndex]}. {question.choices[question.correctIndex]}</strong></div>
          <Evidence evidence={question.evidence} commit={item.origin.commit} />
          <dl className="discovery-fields">
            <dt>認識していた仕様</dt><dd>{item.recognition || '入力なし'}</dd>
            <dt>違和感の詳細</dt><dd>{item.detail || '入力なし'}</dd>
            <dt>根拠・関連資料</dt><dd>{item.userEvidence || '入力なし'}</dd>
          </dl>
        </div>
        <div className="form-stack">
          <TextField select label="対応状況" value={status} onChange={(event) => setStatus(event.target.value)}>
            {Object.entries(statusLabels).map(([key, label]) => <MenuItem key={key} value={key}>{label}</MenuItem>)}
          </TextField>
          <TextField select label="原因" value={cause} onChange={(event) => setCause(event.target.value)} required={status === 'Resolved'}>
            <MenuItem value="">未確定</MenuItem>
            {Object.entries(causeLabels).map(([key, label]) => <MenuItem key={key} value={key}>{label}</MenuItem>)}
          </TextField>
          <TextField label="対応メモ" value={note} onChange={(event) => setNote(event.target.value)} required={status === 'Resolved'}
            multiline minRows={2} slotProps={{ htmlInput: { maxLength: 2500 } }} />
        </div>
        <ErrorNotice message={error} />
      </DialogContent>
      <DialogActions><Button onClick={onClose} disabled={busy}>閉じる</Button>
        <Button type="submit" variant="contained" disabled={busy || (status === 'Resolved' && (!cause || !note.trim()))}>対応を保存</Button></DialogActions>
    </form>
  </Dialog>;
}
