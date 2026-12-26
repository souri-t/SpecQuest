import { useEffect, useState } from 'react';
import { Alert, Button, Checkbox, LinearProgress, MenuItem, TextField } from '@mui/material';
import { levels } from '../shared/contracts';
import type { LiveHistory, LiveView, LiveSummary, Navigate, QuestionPrompt, FeedbackType } from '../shared/contracts';
import { api, dateLabel, Evidence, ErrorNotice, errorMessage, feedbackOptions, Heading, Icon, letters } from './ui';
import { DiagramFigure } from './Diagrams';

function score(q: LiveSummary) {
  return q.answered
    ? q.answered + '問回答 · 正答率 ' + Math.round((q.correct / q.answered) * 100) + '% · 発見 ' + q.discoveries + '件'
    : '未回答';
}
export function LiveList({ go, empty }: { go: Navigate; empty: boolean }) {
  const [items, setItems] = useState<LiveSummary[]>();
  const [error, setError] = useState('');
  useEffect(() => {
    api<LiveSummary[]>('/live')
      .then(setItems)
      .catch((e) => setError(errorMessage(e)));
  }, []);
  if (error) return <ErrorNotice message={error} />;
  if (!items?.length)
    return empty && items ? <section className="panel empty-state">情報源を選んでQuestを始めましょう。</section> : null;
  return (
    <div className="quest-list live-list">
      {items.map((q) => (
        <article className="panel set-row" key={q.id}>
          <span className="tile-icon">
            <Icon name="quest" size={24} />
          </span>
          <div className="set-title">
            <h2>{q.title}</h2>
            <p>
              対話型 · {dateLabel(q.updated)} · {score(q)} {q.status === 'paused' && ' · 中断中'}
            </p>
          </div>
          <Button variant={q.status === 'ended' ? 'outlined' : 'contained'} onClick={() => go('/quest?live=' + q.id)}>
            {q.status === 'ended' ? '振り返り' : '続きから'}
          </Button>
        </article>
      ))}
    </div>
  );
}

type Send = (action: string, body?: object) => Promise<boolean>;
function Prompt({ question, send, busy }: { question: QuestionPrompt; send: Send; busy: boolean }) {
  const [choice, choose] = useState<number>();
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (choice !== undefined) void send('answer', { selected: choice, questionId: question.id });
      }}
    >
      <h2>{question.prompt}</h2>
      {question.diagram && <DiagramFigure diagram={question.diagram} />}
      <fieldset disabled={busy}>
        <div className="answer-options">
          {question.choices.map((option, i) => (
            <label key={i} className={'answer-option' + (choice === i ? ' selected' : '')}>
              <input type="radio" name="answer" checked={choice === i} onChange={() => choose(i)} />
              <span className="letter">{letters[i]}</span>
              <span>{option}</span>
              <span className="radio-indicator" />
            </label>
          ))}
        </div>
      </fieldset>
      <div className="quest-actions">
        <Button disabled={busy} onClick={() => send('skip', { questionId: question.id })}>
          スキップ
        </Button>
        <Button variant="contained" type="submit" disabled={busy || choice === undefined}>
          回答を確定
        </Button>
      </div>
    </form>
  );
}

function Result({ item, go }: { item: LiveHistory; go: Navigate }) {
  const { question, selected } = item;
  const correct = selected === question.correctIndex;
  return (
    <div className={selected !== null && !correct ? 'result-block incorrect' : 'result-block'}>
      <strong className={'answer-verdict' + (correct ? ' answer-correct' : '')}>
        {selected === null ? 'スキップ' : correct ? '正解' : '不正解'}
      </strong>
      {selected !== null && <p>自分の回答　{question.choices[selected]}</p>}
      {!correct && <p>資料の回答　{question.choices[question.correctIndex]}</p>}
      <section className="spec-explanation">
        <h4>資料に基づく外部仕様</h4>
        <p>{question.explanation}</p>
      </section>
      <Evidence evidence={question.evidence} collapseCode />
      {item.discoveryId && <Button onClick={() => go('/discoveries?item=' + item.discoveryId)}>回答記録を開く</Button>}
    </div>
  );
}

function Feedback({ item, send, busy }: { item: LiveHistory; send: Send; busy: boolean }) {
  const [type, setType] = useState<FeedbackType>();
  const [recognition, setRecognition] = useState('');
  const [detail, setDetail] = useState('');
  const [evidence, setEvidence] = useState('');
  if (item.feedback) return <p>保存済み · {feedbackOptions.find((o) => o[0] === item.feedback)?.[1]}</p>;
  const mismatch = type === 'RecognitionMismatch';
  const more = mismatch || type === 'Discomfort';
  return (
    <details className="live-settings">
      <summary>認識や違和感を記録（任意）</summary>
      <div className="workspace-stack">
        <div className="button-row">
          {feedbackOptions.map(([key, label]) => (
            <Button key={key} variant={type === key ? 'contained' : 'outlined'} onClick={() => setType(key)}>
              {label}
            </Button>
          ))}
        </div>
        {more && (
          <TextField
            label="認識していた仕様"
            required={mismatch}
            value={recognition}
            onChange={(e) => setRecognition(e.target.value)}
          />
        )}
        <TextField label="コメント" multiline value={detail} onChange={(e) => setDetail(e.target.value)} />
        {more && <TextField label="関連資料" value={evidence} onChange={(e) => setEvidence(e.target.value)} />}
        <Button
          variant="outlined"
          disabled={busy || !type || (mismatch && !recognition.trim())}
          onClick={() =>
            send('feedback', {
              type,
              recognition: more ? recognition : '',
              detail,
              evidence: more ? evidence : '',
              questionId: item.question.id,
            })
          }
        >
          保存して次の出題に反映
        </Button>
      </div>
    </details>
  );
}

export function LiveQuest({ id, go }: { id: string; go: Navigate }) {
  const [data, setData] = useState<LiveView>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [text, setText] = useState('');
  const [reload, refresh] = useState(0);
  const path = '/live/' + encodeURIComponent(id);
  useEffect(() => {
    if (busy) return;
    let alive = true;
    let timer: number;
    async function poll(initial: boolean) {
      try {
        const value = await api<LiveView>(path + (initial ? '' : '?poll=1'));
        if (!alive) return;
        setData((old) => (initial ? value : { ...value, changed: old?.changed ?? false }));
        if (value.job) timer = window.setTimeout(() => poll(false), 1300);
      } catch (e) {
        if (alive) setError(errorMessage(e));
      }
    }
    void poll(true);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [path, busy, reload]);
  const send: Send = async (action, body = {}) => {
    if (!data || busy) return false;
    setBusy(true);
    setError('');
    try {
      const value = await api<LiveView>(path, 'POST', { action, revision: data.revision, ...body });
      setData({ ...value, changed: data.changed });
      if (action === 'chat' || action === 'topic') setText('');
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  if (!data)
    return error ? (
      <>
        <ErrorNotice message={error} />
        <Button onClick={() => go('/quest')}>Quest一覧</Button>
      </>
    ) : (
      <LinearProgress />
    );
  const { history, current, job, status, options } = data;
  const ended = status === 'ended';
  const active = status === 'active';
  const last = history.at(-1);
  const reached = !!data.goal && history.length >= data.goal;
  const locked = busy || (!!job && job.kind !== 'prefetch');
  const changeSources = () => go('/sources?restart=' + id);
  const progress = job?.progress?.exploration;
  return (
    <>
      <Heading title={data.title} purpose={'対話型Quest · ' + score(data)}>
        <div className="button-row">
          <Button onClick={() => go('/quest')}>Quest一覧</Button>
          {active && (
            <Button disabled={busy} onClick={() => send('pause')}>
              中断
            </Button>
          )}
          {!ended && (
            <Button
              variant="outlined"
              disabled={busy}
              onClick={() => {
                if (confirm('このQuestを終了し、振り返りに移りますか？')) void send('end');
              }}
            >
              終了
            </Button>
          )}
        </div>
      </Heading>
      <div className="quest-layout live-layout">
        <div className="workspace-stack">
          {error && (
            <Alert
              severity="warning"
              action={
                <Button
                  onClick={() => {
                    setError('');
                    refresh((n) => n + 1);
                  }}
                >
                  再読込
                </Button>
              }
            >
              {error}
            </Alert>
          )}
          {data.changed && (
            <Alert severity="info" action={<Button onClick={changeSources}>最新版で新規作成</Button>}>
              情報源に変更があります。このQuestは開始時の版を参照します。
            </Alert>
          )}
          {status === 'paused' && (
            <Alert
              severity="info"
              action={
                <Button disabled={busy} onClick={() => send('resume')}>
                  再開する
                </Button>
              }
            >
              中断中です。回答と会話を保存しました。
            </Alert>
          )}
          {ended && (
            <section className="panel workspace-panel">
              <h2>振り返り</h2>
              <p>
                正解 {data.correct}問 · 不正解 {data.answered - data.correct}問 · スキップ{' '}
                {history.length - data.answered}問
              </p>
            </section>
          )}
          {active && (
            <section className="panel quest-card workspace-stack">
              <strong>
                {current
                  ? '第' + (history.length + 1) + '問'
                  : last
                    ? '第' + history.length + '問の振り返り'
                    : '最初の問題'}
                {data.goal ? ' · 目標 ' + data.goal + '問' : ''}
              </strong>
              {current ? (
                <Prompt key={current.id} question={current} send={send} busy={busy} />
              ) : (
                last && (
                  <>
                    <h2>{last.question.prompt}</h2>
                    <Result item={last} go={go} />
                    {last.selected !== null && (
                      <Feedback key={last.question.id} item={last} send={send} busy={locked} />
                    )}
                  </>
                )
              )}
              {job && (
                <div role="status">
                  <LinearProgress />
                  <p>
                    {job.progress?.stage === 'reviewing'
                      ? '根拠を検証中'
                      : job.kind === 'chat'
                        ? '質問を調査中'
                        : job.kind === 'prefetch'
                          ? '次の問題を先行生成中'
                          : '問題を生成中'}
                    {' · 経過 ' + Math.max(0, Math.floor((Date.now() - job.started) / 1000)) + '秒'}
                  </p>
                  {progress && (
                    <p className="muted breakable">
                      本文 {progress.filesRead}件 · 検索 {progress.searches}回 {progress.lastPath}
                    </p>
                  )}
                  <Button disabled={busy} onClick={() => send('cancel')}>
                    生成を中止
                  </Button>
                </div>
              )}
              <ErrorNotice message={data.error || ''} />
              {data.notice && <Alert severity="info">{data.notice}</Alert>}
              {!current && (
                <>
                  {reached ? (
                    <Button variant="contained" disabled={busy} onClick={() => send('end')}>
                      目標達成 · 終了して振り返る
                    </Button>
                  ) : (
                    <div className="button-row">
                      <Button disabled={locked} variant="contained" onClick={() => send('next')}>
                        {data.ready ? '次の問題へ（準備完了）' : last ? '次の問題へ' : '出題する'}
                      </Button>
                      {last && (
                        <Button disabled={locked} onClick={() => send('deep')}>
                          深掘り
                        </Button>
                      )}
                      <Button disabled={locked} onClick={() => send('investigate')}>
                        追加調査
                      </Button>
                      {data.error && (
                        <Button disabled={locked} onClick={() => send('reset')}>
                          保存履歴から会話を再建
                        </Button>
                      )}
                    </div>
                  )}
                </>
              )}
            </section>
          )}
          {data.messages.map((m, index) => (
            <section className="panel workspace-panel" key={index}>
              <h3>{m.question}</h3>
              <p className="live-answer">{m.answer}</p>
              <Evidence evidence={m.evidence} collapseCode />
              {m.discoveryId ? (
                <Button onClick={() => go('/discoveries?item=' + m.discoveryId)}>発見事項を開く</Button>
              ) : (
                !!m.evidence.length &&
                status !== 'paused' && (
                  <Button disabled={busy || !!job} onClick={() => send('log', { index })}>
                    要確認としてDiscovery Logに登録
                  </Button>
                )
              )}
            </section>
          ))}
          {active && !current && (
            <section className="panel workspace-panel workspace-stack">
              <TextField
                label="仕様について質問・次のテーマ"
                placeholder="例　管理者の場合はどうなる？"
                value={text}
                multiline
                maxRows={5}
                slotProps={{ htmlInput: { maxLength: 600 } }}
                onChange={(e) => setText(e.target.value)}
              />
              <div className="button-row">
                <Button disabled={locked || !text.trim()} variant="contained" onClick={() => send('chat', { text })}>
                  質問する
                </Button>
                {!reached && (
                  <Button disabled={locked || !text.trim()} onClick={() => send('topic', { text })}>
                    このテーマに変更して出題
                  </Button>
                )}
              </div>
            </section>
          )}
          {!!history.length && (
            <section className="panel workspace-panel workspace-stack">
              <h2>出題履歴</h2>
              {history.map((h, i) => (
                <details key={h.question.id}>
                  <summary>
                    第{i + 1}問　{h.question.prompt}
                  </summary>
                  {h.question.diagram && <DiagramFigure diagram={h.question.diagram} />}
                  <Result item={h} go={go} />
                </details>
              ))}
            </section>
          )}
        </div>
        <aside className="quest-aside">
          <section className="panel workspace-panel workspace-stack">
            <h2>出題条件</h2>
            <div>{options.features?.map((f) => f.name).join('、') || '選択した資料全体'}</div>
            {options.note && <div>{options.note}</div>}
            {active && !current && !reached ? (
              <TextField
                select
                label="難易度を変えて出題"
                value={options.level}
                disabled={locked}
                onChange={(e) => send('level', { level: e.target.value })}
              >
                {levels.map((value) => (
                  <MenuItem key={value} value={value}>
                    {value}
                  </MenuItem>
                ))}
              </TextField>
            ) : (
              <div>難易度　{options.level}</div>
            )}
            {active && (
              <label>
                <Checkbox
                  disabled={locked}
                  checked={data.prefetch}
                  onChange={(_, value) => send('prefetch', { value })}
                />
                次の1問を先行生成
              </label>
            )}
            <h2>使用中の情報源</h2>
            {data.inputs.map((i) => (
              <div key={i.id}>
                {i.name}
                <br />
                <small>
                  {i.branch} · {i.version.slice(0, 10)}
                </small>
              </div>
            ))}
            <Button variant="outlined" onClick={changeSources}>
              情報源を選び直して新規作成
            </Button>
            <Button onClick={() => go('/discoveries')}>Discovery Log</Button>
          </section>
        </aside>
      </div>
    </>
  );
}
