import React, { useEffect, useRef, useState } from 'react';
import { Button, CircularProgress, TextField } from '@mui/material';
import { api, ErrorNotice, Evidence, feedbackOptions, Heading, Icon, letters, Tone } from './ui';

export function Quest({ sid, go, initial }) {
  const [session, setSession] = useState(null);
  const [sets, setSets] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    setError('');
    setSession(null);
    if (sid) {
      api('/sessions/' + sid).then((value) => alive && setSession(value))
        .catch((problem) => alive && setError(problem.message));
    } else {
      api('/sets').then((value) => {
        if (!alive) return;
        if (initial && value.length === 1 && value[0].activeSession) {
          go('/quest?session=' + value[0].activeSession, true);
          return;
        }
        setSets(value);
      }).catch((problem) => alive && setError(problem.message));
    }
    return () => { alive = false; };
  }, [sid, initial, go]);

  async function begin(id) {
    setBusy(true);
    setError('');
    try {
      const value = await api('/sets/' + id + '/start', 'POST');
      go('/quest?session=' + value.id);
    } catch (problem) { setError(problem.message); }
    finally { setBusy(false); }
  }

  if (sid) {
    return session ? <ActiveQuest session={session} setSession={setSession} go={go} /> : <>
      <Heading label="Quest" title="仕様を確かめる" /><ErrorNotice message={error} />
      {!error && <CircularProgress size={25} aria-label="読み込み中" />}
      {error && <Button onClick={() => go('/quest')}>Quest一覧に戻る</Button>}
    </>;
  }

  return <>
    <Heading label="Quest" title="仕様を確かめる" description="Questを選び、資料に沿ってシステムの挙動を確認します。">
      <Button variant="outlined" onClick={() => go('/repositories')} startIcon={<Icon name="git" />}>Gitから出題を作る</Button>
    </Heading>
    <ErrorNotice message={error} />
    {!sets && !error && <CircularProgress size={25} aria-label="読み込み中" />}
    <div className="quest-list">
      {sets?.map((set) => <article className="panel set-row" key={set.id}>
        <span className="tile-icon"><Icon name="quest" size={24} /></span>
        <div className="set-title"><h2>{set.title}</h2><p>{set.origin.name} <span aria-hidden="true">·</span> {set.count}問
          {set.origin.commit && <> <span aria-hidden="true">·</span> <code>{set.origin.commit.slice(0, 8)}</code></>}</p></div>
        <Button variant={set.activeSession ? 'contained' : 'outlined'} disabled={busy} onClick={() => begin(set.id)}>
          {set.activeSession ? '途中から再開' : 'Questを始める'}
        </Button>
      </article>)}
    </div>
  </>;
}

function ActiveQuest({ session, setSession, go }) {
  const { question, position, selected, total, title, complete, origin } = session;
  const [choice, setChoice] = useState(null);
  const [type, setType] = useState('');
  const [recognition, setRecognition] = useState('');
  const [detail, setDetail] = useState('');
  const [evidence, setEvidence] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const focus = useRef(null);
  const actionTaken = useRef(false);
  const revealed = selected !== null;
  const needsDetail = ['RecognitionMismatch', 'Discomfort'].includes(type);

  useEffect(() => {
    if (actionTaken.current) focus.current?.focus();
  }, [question?.id, revealed, complete]);

  function submit(stage, body) {
    setBusy(true);
    setError('');
    actionTaken.current = true;
    return api('/sessions/' + session.id + '/questions/' + question.id + '/' + stage, 'PUT', body)
      .then((value) => {
        if (stage === 'feedback') {
          setChoice(null); setType(''); setRecognition(''); setDetail(''); setEvidence('');
        }
        setSession(value);
      })
      .catch((problem) => setError(problem.message))
      .finally(() => setBusy(false));
  }

  return <>
    <Heading label="Quest" title="仕様を確かめる" description="回答のあとに、自分の認識と資料の内容を照らし合わせます。">
      <Button variant="outlined" size="small" startIcon={<Icon name="layers" size={17} />} onClick={() => go('/quest')}>Quest一覧</Button>
    </Heading>
    {complete ? <section className="panel completion">
      <span className="tile-icon"><Icon name="check" size={27} /></span>
      <h2 tabIndex={-1} ref={focus}>{title}の確認が完了しました</h2>
      <p>{total}問の認識を確認し、{session.discoveries}件の発見事項を記録しました。</p>
      <div className="button-row"><Button variant="contained" onClick={() => go('/discoveries')}>Discovery Logを開く</Button>
        <Button variant="outlined" onClick={() => go('/quest')}>Quest一覧に戻る</Button></div>
    </section> : <div className="quest-layout">
      <section className="panel quest-card" aria-label="クイズ">
        <div className="quest-top">
          <div className="quest-path"><Icon name="folder" size={17} /><span>{title}</span>
            {origin.kind === 'sample' && <><Icon name="chevron" size={14} /><span>{question.topic}</span></>}</div>
          <span className="question-count">{position + 1} <span>/ {total} 問</span></span>
        </div>
        <div className="segments" role="progressbar" aria-label="確認済みの問題" aria-valuenow={position} aria-valuemin={0} aria-valuemax={total}>
          {Array.from({ length: total }, (_, i) => <span className={i < position ? 'is-done' : i === position ? 'is-current' : ''} key={i} />)}
        </div>
        {!revealed ? <form onSubmit={(event) => { event.preventDefault(); if (choice !== null && !busy) void submit('answer', { selected: choice }); }}>
          <fieldset>
            <legend id="question-heading" tabIndex={-1} ref={focus}>{question.prompt}</legend>
            <div className="answer-options">
              {question.choices.map((option, index) => <label className={'answer-option' + (choice === index ? ' selected' : '')} key={option}>
                <input type="radio" name="answer" checked={choice === index} onChange={() => setChoice(index)} disabled={busy} />
                <span className="letter" aria-hidden="true">{letters[index]}</span><span>{option}</span><span className="radio-indicator" aria-hidden="true" />
              </label>)}
            </div>
          </fieldset>
          <ErrorNotice message={error} />
          <div className="quest-actions"><Button type="submit" variant="contained" disabled={choice === null || busy}>回答を確定</Button></div>
        </form> : <>
          <h2 className="question-title">{question.prompt}</h2>
          <div className="result-block">
            <h3 tabIndex={-1} ref={focus}>資料に基づく回答</h3>
            <div className="answer-summary"><span>自分の回答</span><strong>{letters[selected]}. {question.choices[selected]}</strong></div>
            <div className="answer-summary"><span>資料の回答</span><strong>{letters[question.correctIndex]}. {question.choices[question.correctIndex]}</strong></div>
            <p>{question.explanation}</p>
            <Evidence evidence={question.evidence} commit={origin.commit} />
          </div>
          <form onSubmit={(event) => {
            event.preventDefault();
            if (type && !busy) void submit('feedback', {
              type, recognition: needsDetail ? recognition : '', detail: needsDetail ? detail : '', evidence: needsDetail ? evidence : '',
            });
          }}>
            <fieldset>
              <legend className="feedback-title">自分の認識と比べてどうでしたか？</legend>
              <div className="feedback-options">
                {feedbackOptions.map(([value, label, description]) => <label className={'feedback-option' + (type === value ? ' selected' : '')} key={value}>
                  <input type="radio" name="feedback" checked={type === value} onChange={() => setType(value)} disabled={busy} />
                  <span><strong>{label}</strong><small>{description}</small></span>
                </label>)}
              </div>
            </fieldset>
            {needsDetail && <div className="form-stack feedback-fields">
              <TextField label="自分が認識していた仕様" value={recognition} onChange={(event) => setRecognition(event.target.value)}
                required={type === 'RecognitionMismatch'} multiline minRows={2} slotProps={{ htmlInput: { maxLength: 2500 } }} />
              <TextField label="違和感の詳細（任意）" value={detail} onChange={(event) => setDetail(event.target.value)} multiline minRows={2}
                slotProps={{ htmlInput: { maxLength: 2500 } }} />
              <TextField label="根拠・関連資料（任意）" value={evidence} onChange={(event) => setEvidence(event.target.value)}
                slotProps={{ htmlInput: { maxLength: 2500 } }} />
            </div>}
            <ErrorNotice message={error} />
            <div className="quest-actions"><Button type="submit" variant="contained"
              disabled={!type || busy || (type === 'RecognitionMismatch' && !recognition.trim())}>
              {position + 1 === total ? '保存して完了' : '保存して次の問題へ'}
            </Button></div>
          </form>
        </>}
      </section>
      <aside className="quest-aside" aria-label="クエスト情報">
        <section className="panel sidebar-panel">
          <div className="aside-title"><span className="tile-icon small"><Icon name="source" size={19} /></span><h2>出題のもと</h2></div>
          <strong>{origin.name}</strong>
          {origin.commit ? <div className="aside-metadata"><Icon name="git" size={15} /><code>{origin.commit.slice(0, 10)}</code></div>
            : <p>注文のキャンセル、在庫引当、返品など、5つの業務ルールを確認します。</p>}
          <div className="aside-tokens"><Tone>{origin.kind === 'sample' ? 'サンプル資料' : 'Gitリポジトリ'}</Tone></div>
        </section>
        <section className="note-panel">
          <span className="note-icon"><Icon name="light" size={20} /></span>
          <div><h2>小さな違和感も記録できます</h2><p>回答を確認したら、根拠が思い当たらなくても、気づいたことを台帳に残せます。</p></div>
        </section>
        <Button className="aside-link" onClick={() => go('/discoveries')} endIcon={<Icon name="chevron" size={16} />}>Discovery Logを見る</Button>
      </aside>
    </div>}
  </>;
}
