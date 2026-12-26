import { useEffect, useRef, useState } from 'react';
import { Alert, Button, CircularProgress, TextField } from '@mui/material';
import { api, ErrorNotice, errorMessage, Evidence, feedbackOptions, Heading, Icon, letters, Tone } from './ui';
import { DiagramFigure } from './Diagrams';
import type { FeedbackType, Navigate, QuestSet, Reflection, Session, SessionReference } from '../shared/contracts';

export function Quest({ sid, go, initial }: { sid: string | null; go: Navigate; initial: boolean }) {
  const [session, setSession] = useState<Session | null>(null);
  const [sets, setSets] = useState<QuestSet[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    setError('');
    setSession(null);
    if (sid) {
      api<Session>('/sessions/' + sid).then((value) => alive && setSession(value))
        .catch((problem: unknown) => alive && setError(errorMessage(problem)));
    } else {
      api<QuestSet[]>('/sets').then((value) => {
        if (!alive) return;
        if (initial && value.length === 1 && value[0].activeSession) {
          go('/quest?session=' + value[0].activeSession, true);
          return;
        }
        setSets(value);
      }).catch((problem: unknown) => alive && setError(errorMessage(problem)));
    }
    return () => { alive = false; };
  }, [sid, initial, go]);

  async function begin(id: string) {
    setBusy(true);
    setError('');
    try {
      const value = await api<SessionReference>('/sets/' + id + '/start', 'POST');
      go('/quest?session=' + value.id);
    } catch (problem) { setError(errorMessage(problem)); }
    finally { setBusy(false); }
  }

  if (sid) {
    return session ? <ActiveQuest session={session} setSession={setSession} go={go} /> : <>
      <Heading title="Quest" purpose="クイズに答えて仕様の理解を確かめる" /><ErrorNotice message={error} />
      {!error && <CircularProgress size={25} aria-label="読み込み中" />}
      {error && <Button onClick={() => go('/quest')}>Quest一覧に戻る</Button>}
    </>;
  }

  return <>
    <Heading title="Quest" purpose="クイズに答えて仕様の理解を確かめる">
      <Button variant="outlined" onClick={() => go('/sources')} startIcon={<Icon name="git" />}>Questを作成</Button>
    </Heading>
    <ErrorNotice message={error} />
    {!sets && !error && <CircularProgress size={25} aria-label="読み込み中" />}
    {sets?.length === 0 && <section className="panel empty-state">
      <span className="tile-icon"><Icon name="quest" size={25} /></span>
      <h2>このプロジェクトにはまだQuestがありません</h2>
      <p>情報源を追加して「Questを作成」から出題に使う資料を選んでください。</p>
    </section>}
    <div className="quest-list">
      {sets?.map((set) => <article className="panel set-row" key={set.id}>
        <span className="tile-icon"><Icon name="quest" size={24} /></span>
        <div className="set-title"><h2>{set.title}</h2><p>{set.origin.name} <span aria-hidden="true">·</span> {set.count}問
          {set.origin.commit && <> <span aria-hidden="true">·</span> <code>{set.origin.commit.slice(0, 8)}</code></>}</p></div>
        <div className="button-row set-actions">
          {set.completedSession && <Button onClick={() => go('/quest?session=' + set.completedSession)}>前回の振り返り</Button>}
          <Button variant={set.activeSession ? 'contained' : 'outlined'} disabled={busy} onClick={() => begin(set.id)}>
            {set.activeSession ? '途中から再開' : 'Questを始める'}
          </Button>
        </div>
      </article>)}
    </div>
  </>;
}

function ActiveQuest({ session, setSession, go }: { session: Session; setSession: (session: Session) => void; go: Navigate }) {
  const { question, position, selected, total, title, complete, origin } = session;
  const [choice, setChoice] = useState<number | null>(null);
  const [type, setType] = useState<FeedbackType | ''>('');
  const [recognition, setRecognition] = useState('');
  const [comment, setComment] = useState('');
  const [evidence, setEvidence] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [discoverySaved, setDiscoverySaved] = useState(false);
  const focus = useRef<HTMLElement | null>(null);
  const rememberFocus = (element: HTMLElement | null) => { focus.current = element; };
  const actionTaken = useRef(false);
  const revealed = selected !== null;
  const correct = revealed && selected === question.correctIndex;
  const needsDetail = ['RecognitionMismatch', 'Discomfort'].includes(type);

  useEffect(() => {
    if (actionTaken.current) focus.current?.focus();
  }, [question?.id, revealed, complete]);

  function submit(stage: 'answer' | 'feedback' | 'skip', body: object) {
    if (!question || busy) return;
    setBusy(true);
    setError('');
    setDiscoverySaved(false);
    actionTaken.current = true;
    return api<Session>('/sessions/' + session.id + '/questions/' + question.id + '/' + stage, 'PUT', body)
      .then((value) => {
        if (stage === 'feedback' && value.discoveries > session.discoveries) setDiscoverySaved(true);
        if (stage !== 'answer') {
          setChoice(null); setType(''); setRecognition(''); setComment(''); setEvidence('');
        }
        setSession(value);
      })
      .catch((problem: unknown) => setError(errorMessage(problem)))
      .finally(() => setBusy(false));
  }

  return <>
    <Heading title="Quest" purpose="クイズに答えて仕様の理解を確かめる">
      <Button variant="outlined" size="small" startIcon={<Icon name="layers" size={17} />} onClick={() => go('/quest')}>Quest一覧</Button>
    </Heading>
    {discoverySaved && <Alert severity="success" className="discovery-saved"
      action={<Button color="inherit" size="small" onClick={() => go('/discoveries')}>台帳を開く</Button>}>
      発見事項台帳に登録しました。
    </Alert>}
    {complete ? <section className="panel completion">
      <span className="tile-icon"><Icon name="check" size={27} /></span>
      <h2 tabIndex={-1} ref={rememberFocus}>{title}の確認が完了しました</h2>
      <p>{total - session.skipped}問の認識を確認しました。{session.skipped > 0 && <>スキップ {session.skipped}問。 </>}
        発見事項 {session.discoveries}件。</p>
      <div className="button-row"><Button variant="contained" onClick={() => go('/discoveries')}>Discovery Logを開く</Button>
        <Button variant="outlined" onClick={() => go('/quest')}>Quest一覧に戻る</Button></div>
    </section> : <div className="quest-layout">
      <section className="panel quest-card" aria-label="クイズ">
        <div className="quest-top">
          <div className="quest-path"><Icon name="folder" size={17} /><span>{title}</span>
            {origin.kind === 'sample' && <><Icon name="chevron" size={14} /><span>{question.topic}</span></>}</div>
          <span className="question-count">{position + 1} <span>/ {total} 問</span></span>
        </div>
        <div className="segments" role="progressbar" aria-label="Questの進捗" aria-valuenow={position} aria-valuemin={0} aria-valuemax={total}>
          {Array.from({ length: total }, (_, i) => <span className={i < position ? 'is-done' : i === position ? 'is-current' : ''} key={i} />)}
        </div>
        <h2 id="question-heading" tabIndex={-1} ref={revealed ? undefined : rememberFocus}>{question.prompt}</h2>
        {question.diagram && <DiagramFigure diagram={question.diagram} />}
        {!revealed ? <form onSubmit={(event) => { event.preventDefault(); if (choice !== null && !busy) void submit('answer', { selected: choice }); }}>
          <fieldset aria-labelledby="question-heading">
            <div className="answer-options">
              {question.choices.map((option, index) => <label className={'answer-option' + (choice === index ? ' selected' : '')} key={option}>
                <input type="radio" name="answer" checked={choice === index} onChange={() => setChoice(index)} disabled={busy} />
                <span className="letter" aria-hidden="true">{letters[index]}</span><span>{option}</span><span className="radio-indicator" aria-hidden="true" />
              </label>)}
            </div>
          </fieldset>
          <ErrorNotice message={error} />
          <div className="quest-actions">
            <Button type="button" onClick={() => void submit('skip', {})} disabled={busy}>スキップ</Button>
            <Button type="submit" variant="contained" disabled={choice === null || busy}>回答を確定</Button>
          </div>
        </form> : <>
          <div className="result-block">
            <h3 className={correct ? 'answer-verdict answer-correct' : 'answer-verdict'} tabIndex={-1} ref={rememberFocus}>
              {correct && <Icon name="check" />}
              {correct ? '正解' : '不正解'}
            </h3>
            <div className="answer-summary"><span>自分の回答</span><strong>{letters[selected]}. {question.choices[selected]}</strong></div>
            {!correct && <div className="answer-summary"><span>資料の回答</span>
              <strong>{letters[question.correctIndex]}. {question.choices[question.correctIndex]}</strong>
            </div>}
            <section className="spec-explanation">
              <h4>資料に基づく外部仕様</h4>
              <p>{question.explanation}</p>
            </section>
            <h4>根拠資料（{question.evidence.length}件）</h4>
            <Evidence key={question.id} evidence={question.evidence} commit={origin.commit} collapseCode />
          </div>
          <form onSubmit={(event) => {
            event.preventDefault();
            if (type && !busy) void submit('feedback', {
              type, recognition: needsDetail ? recognition : '', detail: comment, evidence: needsDetail ? evidence : '',
            });
          }}>
            <fieldset>
              <legend className="feedback-title">自分の認識と比べてどうでしたか？</legend>
              <p className="muted feedback-registration-note">{correct
                ? '「認識と異なっている」「何か違う気がする」を保存すると、発見事項台帳に登録されます。'
                : '振り返りを保存すると、この不正解が発見事項台帳に登録されます。'}</p>
              <div className="feedback-options">
                {feedbackOptions.map(([value, label, description]) => <label className={'feedback-option' + (type === value ? ' selected' : '')} key={value}>
                  <input type="radio" name="feedback" checked={type === value} onChange={() => setType(value)} disabled={busy} />
                  <span><strong>{label}</strong><small>{description}</small></span>
                </label>)}
              </div>
            </fieldset>
            <div className="form-stack feedback-fields">
              {needsDetail && <TextField label="自分が認識していた仕様" value={recognition} onChange={(event) => setRecognition(event.target.value)}
                required={type === 'RecognitionMismatch'} multiline minRows={4} slotProps={{ htmlInput: { maxLength: 2500 } }} />}
              <TextField label="コメント（任意）" value={comment} onChange={(event) => setComment(event.target.value)} multiline minRows={4}
                slotProps={{ htmlInput: { maxLength: 2500 } }} />
              {needsDetail && <TextField label="根拠・関連資料（任意）" value={evidence} onChange={(event) => setEvidence(event.target.value)}
                slotProps={{ htmlInput: { maxLength: 2500 } }} />}
            </div>
            <ErrorNotice message={error} />
            <div className="quest-actions"><Button type="submit" variant="contained"
              disabled={!type || busy || (type === 'RecognitionMismatch' && !recognition.trim())}>
              {(!correct || needsDetail) ? (position + 1 === total ? '発見事項を登録して完了' : '発見事項を登録して次へ')
                : (position + 1 === total ? '保存して完了' : '保存して次の問題へ')}
            </Button></div>
          </form>
        </>}
      </section>
      <aside className="quest-aside" aria-label="クエスト情報">
        <section className="panel sidebar-panel">
          <div className="aside-title"><span className="tile-icon small"><Icon name="source" size={19} /></span><h2>出題のもと</h2></div>
          {origin.kind !== 'project' && <strong>{origin.name}</strong>}
          {origin.kind === 'project' ? origin.inputs.map(i => <p key={i.id} className="breakable">{i.name} · <code>{i.version.slice(0, 10)}</code></p>) : origin.commit ? <div className="aside-metadata"><Icon name="git" size={15} /><code>{origin.commit.slice(0, 10)}</code></div>
            : <p>注文のキャンセル、在庫引当、返品など、5つの業務ルールを確認します。</p>}
          <div className="aside-tokens"><Tone>{origin.kind === 'sample' ? 'サンプル資料' : origin.kind === 'project' ? '情報源 ' + origin.inputs.length + '件' : 'Gitリポジトリ'}</Tone></div>
        </section>
        <section className="note-panel">
          <span className="note-icon"><Icon name="light" size={20} /></span>
          <div><h2>小さな違和感も記録できます</h2><p>回答を確認したら、根拠が思い当たらなくても、気づいたことを台帳に残せます。</p></div>
        </section>
        <Button className="aside-link" onClick={() => go('/discoveries')} endIcon={<Icon name="chevron" size={16} />}>Discovery Logを見る</Button>
      </aside>
    </div>}
    {session.reflections.length > 0 && <Reflections items={session.reflections} />}
  </>;
}

function Reflections({ items }: { items: Reflection[] }) {
  return <section className="panel workspace-panel reflections" aria-label="Questの振り返り">
    <h2>Questの振り返り</h2>
    {items.map((item) => <article key={item.questionId}>
      <Tone tone="neutral">{feedbackOptions.find(([value]) => value === item.type)?.[1]}</Tone>
      <h3>{item.prompt}</h3>
      <p>{item.comment}</p>
    </article>)}
  </section>;
}
