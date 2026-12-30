import { useEffect, useRef, useState } from 'react';
import { Button, Checkbox, CircularProgress, TextField, MenuItem, Dialog, DialogTitle, DialogContent, DialogActions, Alert } from '@mui/material';
import { Features } from './Features';
import { angles, levels, defaultOptions, defaultAnalysisSettings } from '../shared/contracts';
import type { LiveView, FeatureMapData, CachePreview, AnalysisJob, AnalysisMode, Navigate, Project, ProjectSource, Branch, SourceSet, SourceChoice, FileVersion } from '../shared/contracts';
import { AnalysisRegistrationPanel, AnalysisSettingsFields, RepositoryDialog } from './Repositories';
import { api, dateLabel, ErrorNotice, errorMessage, Heading, Icon, Tone } from './ui';

type Library = { sets: SourceSet[]; trash: {id:string; name:string}[]; branches: Record<string,Branch[]> };
type History = AnalysisJob & { title: string; count: number; createdAt: string };

export function Sources({ project, go, analysisId }: { project: Project; go: Navigate; analysisId: string | null }) {
  const [sources, setSources] = useState<ProjectSource[] | null>(null);
  const [history, setHistory] = useState<History[]>([]);
  const [disabled, setDisabled] = useState<string[]>([]);
  const [library, setLibrary] = useState<Library>({ sets:[], trash:[], branches:{} });
  const [refs, setRefs] = useState<Record<string,SourceChoice>>({});
  const [preset, setPreset] = useState('');
  const [warning, setWarning] = useState('');
  const [file, setFile] = useState<{source:ProjectSource; text:string; versions:FileVersion[]} | null>(null);
  const replace = useRef<ProjectSource | null>(null);
  const [adding, setAdding] = useState(false);
  const [mode, setMode] = useState<AnalysisMode>('normal');
  const [goal,setGoal] = useState('');
  const [prefetch,setPrefetch] = useState(false);
  const [restart,setRestart] = useState(()=>new URLSearchParams(location.search).get('restart'));
  const [settings, setSettings] = useState(defaultAnalysisSettings);
  const [options,setOptions] = useState(defaultOptions);
  const [choosing,setChoosing]=useState(false);
  const [featureIds,setFeatureIds]=useState(()=>new URLSearchParams(location.search).get('features')?.split(',').filter(Boolean)??[]);
  const [features,setFeatures]=useState<FeatureMapData>();
  useEffect(()=>{
    if(!analysisId&&featureIds.length&&!features) api<FeatureMapData>('/features').then(setFeatures).catch(e=>setError(errorMessage(e)));
  },[analysisId,featureIds,features]);
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [generationError, setGenerationError] = useState('');
  const [revision, reload] = useState(0);
  const picker = useRef<HTMLInputElement>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  useEffect(() => {
    let current = true;
    if (!analysisId) {
      Promise.all([api<ProjectSource[]>('/sources'), api<History[]>('/project-analyses'), api<Library>('/source-library')])
        .then(([list, jobs, data]) => { if (current) { setSources(list); setHistory(jobs); setLibrary(data); } })
        .catch(e => current && setError(errorMessage(e)));
    }
    return () => { current = false; };
  }, [revision, analysisId]);

  useEffect(()=>{
    if(!restart || !sources)return;
    let active=true;
    api<LiveView>('/live/'+encodeURIComponent(restart)).then(previous=>{
      if(!active)return;
      const ids=previous.inputs.map(i=>i.id);
      setDisabled(sources.filter(s=>!ids.includes(s.id)).map(s=>s.id));
      setRefs(Object.fromEntries(previous.inputs.filter(i=>i.branch).map(i=>[i.id,{id:i.id,branch:i.branch}])));
      setTitle(previous.title);
      setOptions({...previous.options,features:undefined,count:5});
      setGoal(previous.goal?String(previous.goal):'');
      setPrefetch(previous.prefetch);
      setFeatureIds(previous.options.features?.map(f=>f.id)??[]);
      setWarning('前回の情報源のうち利用可能な最新版を選択しました。対象とブランチを確認してください。');
      setRestart(null);
    }).catch(e=>{if(active){setError(errorMessage(e));setRestart(null);}});
    return ()=>{active=false;};
  },[restart,sources]);

  const running = history.find(job => job.state === 'running');
  useEffect(() => {
    if (analysisId || !running) return;
    setGenerationError('');
    let active = true;
    const timer = window.setTimeout(() => {
      api<History[]>('/project-analyses')
        .then(jobs => { if (active) { setHistory(jobs); setGenerationError(''); } })
        .catch(e => { if (active) setGenerationError(errorMessage(e)); });
    }, 3000);
    return () => { active = false; window.clearTimeout(timer); };
  }, [analysisId, running]);

  async function upload(files: File[]) {
    const failures: string[] = [];
    const replacement = replace.current;
    replace.current = null;
    for (const [index, file] of files.entries()) {
      if (!alive.current) break;
      setBusy('読み込み中 ' + (index + 1) + ' / ' + files.length);
      try {
        const same = sources?.find(s => s.kind === 'file' && s.name === file.name);
        const target = replacement ?? (same && confirm(file.name + ' を差し替えますか？ キャンセルすると別資料として追加します。') ? same : null);
        const query = new URLSearchParams({name:file.name});
        if (target) { query.set('replace',target.id); query.set('version',target.version); }
        await api('/uploads?' + query, 'POST', file, project.id);
      } catch (e) { failures.push(file.name + ' ・ ' + errorMessage(e)); }
    }
    setError(failures.join('　'));
    setBusy('');
    reload(n => n + 1);
  }

  const rowsWithRefs = (sources ?? []).map(s => {
    const ref = refs[s.id];
    if (!ref || s.kind !== 'git') return s;
    const head = library.branches[s.id]?.find(b => b.name === ref.branch);
    return {...s,branch:ref.branch,pin:ref.pin,version:head ? ref.pin || head.commit : ''};
  });
  const selected = rowsWithRefs.filter(s => !disabled.includes(s.id));
  const inputs = selected.map(({ id, version, branch, pin }) => ({ id, version, branch, pin }));
  const previewOptions = options.quick||options.note
    ? { ...defaultOptions, note:options.note, quick: !!options.quick, count: options.count || 1, refresh: options.refresh }
    : undefined;
  const previewKey = mode === 'precise' && !analysisId && inputs.length && inputs.every(i => i.version)
    ? JSON.stringify({ inputs, settings, featureIds, options: previewOptions }) : '';
  const currentSet = library.sets.find(s => s.id === preset);
  function applySet(id:string) {
    setPreset(id);
    const saved = library.sets.find(s => s.id === id);
    setDisabled(saved ? rowsWithRefs.filter(s => !saved.choices.some(c => c.id === s.id)).map(s => s.id) : []);
    setRefs(Object.fromEntries((saved?.choices ?? []).map(c => [c.id,c])));
    setWarning(saved?.choices.some(c => !sources?.some(s => c.id === s.id)) ? 'ゴミ箱にある情報源は選択されていません。必要なら復元してセットを選び直してください。' : '');
  }
  async function perform(work:()=>Promise<void>) {
    setError(''); setBusy('更新中…');
    try { await work(); reload(n=>n+1); }
    catch(e) { setError(errorMessage(e)); }
    finally { setBusy(''); }
  }
  function saveSet(action:'new'|'update'|'delete') {
    const remove = action === 'delete';
    if (remove && !confirm('セットを削除しますか？ 情報源は残ります。')) return;
    const name = remove ? '' : prompt('情報源セット名',action === 'update' ? currentSet?.name : '');
    if (!remove && !name?.trim()) return;
    void perform(async () => {
      const result = await api<{id:string}>('/source-sets','POST',{id:action === 'new' ? undefined : preset,name,remove,
        choices:selected.map(({id,branch,pin}) => ({id,branch,pin}))});
      setPreset(remove ? '' : result.id);
      setWarning('');
    });
  }
  function change(id:string, action:string, data:object={}) {
    if (action === 'trash' && !confirm('情報源をゴミ箱へ移動しますか？ 過去のQuestと元の資料は残ります。')) return;
    void perform(async () => {
      await api('/sources/'+id,'PATCH',{action,...data});
      setFile(null); setPreset('');
    });
  }
  function pick(source?:ProjectSource) {
    replace.current = source ?? null;
    if (picker.current) { picker.current.multiple = !source; picker.current.click(); }
  }
  async function inspect(source:ProjectSource) {
    setError('');
    try {
      const data = await api<{versions:FileVersion[];text:string}>('/sources/'+source.id+'/file');
      setFile({...data,source});
    } catch(e) { setError(errorMessage(e)); }
  }
  const showJob = (id: string | null) => go('/sources' + (id ? '?analysis=' + id : ''));
  async function generate() {
    setBusy('資料を準備中…');
    setGenerationError('');
    try {
      if(mode==='normal'){
        const live=await api<{id:string}>('/live','POST',{
          inputs,title,featureIds,options:{...options,count:1,quick:false,refresh:false},settings,
          goal:Number(goal),prefetch,confirmed:true,
        });
        if(alive.current)go('/quest?live='+live.id);
        return;
      }
      const generationOptions=options;
      const job = await api<AnalysisJob>('/project-analyses', 'POST', {
        inputs, title, featureIds, options: generationOptions, settings, mode, confirmed: true,
      });
      if (alive.current) {
        applySet('');
        setTitle('');
        setOptions(old=>({...old,refresh:false}));
        showJob(job.id);
      }
    } catch (e) {
      setGenerationError(errorMessage(e));
      reload(n => n + 1);
    } finally { setBusy(''); }
  }

  if (analysisId) return <div className="workspace-stack">
    <div><Button onClick={() => showJob(null)}>← {project.name} の情報源に戻る</Button></div>
    <AnalysisRegistrationPanel key={analysisId} id={analysisId} repoId={null} go={go}
      onBack={() => showJob(null)} onRetry={showJob} />
  </div>;

  return <>
    <Heading title={project.name} purpose="情報源を選んでQuestを作成">
      <div className="button-row">
        <Button variant="outlined" disabled={!!busy} startIcon={<Icon name="git" />} onClick={() => setAdding(true)}>リポジトリを追加</Button>
        <Button variant="outlined" disabled={!!busy} startIcon={<Icon name="plus" />} onClick={() => pick()}>ファイルを追加</Button>
        <input hidden type="file" ref={picker} onChange={e => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = '';
          if (files.length) void upload(files);
        }} />
      </div>
    </Heading>
    <ErrorNotice message={error} />
    <div className="source-layout">
      <section className="panel workspace-panel">
        <div className="preset-controls">
          <TextField select label="情報源セット" value={currentSet?.id ?? ''} disabled={!!busy}
            slotProps={{select:{ displayEmpty:true },inputLabel:{shrink:true}}} onChange={e => applySet(e.target.value)}>
            <MenuItem value="">個別選択（初期値は全件）</MenuItem>
            {library.sets.map(set => <MenuItem key={set.id} value={set.id}>{set.name}</MenuItem>)}
          </TextField>
          <div className="button-row">
            <Button size="small" disabled={!!busy || !selected.length} onClick={()=>saveSet('new')}>{currentSet ? '別名で保存' : '選択を保存'}</Button>
            {currentSet && <><Button size="small" disabled={!!busy || !selected.length} onClick={()=>saveSet('update')}>上書き</Button>
              <Button size="small" disabled={!!busy} onClick={()=>saveSet('delete')}>セット削除</Button></>}
          </div>
        </div>
        {warning && <Alert severity="warning">{warning}</Alert>}
        <div className="workspace-heading"><h2>情報源 {sources?.length ?? 0}件</h2>
          <div className="button-row">
            <Button size="small" disabled={!!busy || !disabled.length} onClick={() => applySet('')}>すべて選択</Button>
            <Button size="small" disabled={!!busy || !selected.length} onClick={() => setDisabled(sources?.map(s => s.id) ?? [])}>すべて解除</Button>
          </div>
        </div>
        {!sources && !error && <CircularProgress size={22} />}
        {sources?.length === 0 && <div className="empty-state">
          <span className="tile-icon"><Icon name="layers" /></span>
          <h3>最初の情報源を追加しましょう</h3>
          <p>ファイルだけでも始められます。後からGitリポジトリも追加できます。</p>
        </div>}
        {(['git', 'file'] as const).map(kind => {
          const rows = rowsWithRefs.filter(s => s.kind === kind);
          if (!rows?.length) return null;
          return <div key={kind} className="input-group">
            <h3>{kind === 'git' ? 'Gitリポジトリ' : 'ファイル'} · {rows.length}</h3>
            {rows.map(s => <div key={s.id} className="input-row">
              <label>
                <Checkbox disabled={!!busy} checked={!disabled.includes(s.id)}
                  onChange={(_, checked) => setDisabled(prev => checked ? prev.filter(id => id !== s.id) : [...prev, s.id])} />
                <span><strong>{s.name}</strong>
                  <small>{s.pin && '固定 · '}{s.branch ? s.branch + ' · ' : '版 '}{s.version.slice(0, 10) || 'Gitを更新してください'}</small></span>
              </label>
              <div className="input-tools">
                {kind === 'git' ? <>
                  <TextField select label="ブランチ" value={s.branch ?? ''} disabled={!!busy || disabled.includes(s.id)}
                    error={!s.version} onChange={e => setRefs({...refs,[s.id]:{id:s.id,branch:e.target.value}})}>
                    {!s.version && <MenuItem value={s.branch} disabled>再選択してください</MenuItem>}
                    {library.branches[s.id]?.map(b => <MenuItem key={b.name} value={b.name}>{b.name}</MenuItem>)}
                  </TextField>
                  <Button size="small" disabled={!!busy || disabled.includes(s.id)} onClick={()=>{
                    const pin = prompt('取得済みコミットの完全なSHA（空欄でブランチ先頭）',s.pin ?? '');
                    if(pin !== null) setRefs({...refs,[s.id]:{id:s.id,branch:s.branch,pin:pin.trim().toLowerCase() || undefined}});
                  }}>{s.pin ? '固定中' : 'SHA指定'}</Button>
                  <Button size="small" disabled={!!busy} onClick={() => go('/repositories?repo=' + s.id)}>Git管理</Button>
                </> : <>
                  <Button size="small" disabled={!!busy} onClick={()=>void inspect(s)}>内容・履歴</Button>
                  <Button size="small" disabled={!!busy} onClick={()=>pick(s)}>差し替え</Button>
                </>}
                <Button size="small" color="error" disabled={!!busy} onClick={()=>change(s.id,'trash')}>削除</Button>
              </div>
            </div>)}
          </div>;
        })}
        {!!library.trash.length && <details className="omitted"><summary>ゴミ箱（{library.trash.length}件）</summary>
          {library.trash.map(s=><div key={s.id}>{s.name} <Button disabled={!!busy} onClick={()=>change(s.id,'restore')}>復元</Button></div>)}
        </details>}
        <p className="source-hint">PDF・Word（.docx）・Excel（.xlsx）・Markdown・HTML・UTF-8テキストなど。各8 MiBまで複数選択できます。追加時はローカルで読み取ります。</p>
      </section>
      <aside className="workspace-stack">
        <section className="panel workspace-panel generation">
          <h2>新しいQuest</h2>
          <div>
            <strong>出題対象　{featureIds.length?featureIds.length+'機能':'全体'}</strong>
            <Button disabled={!!busy} onClick={()=>setChoosing(true)}>機能マップで選択</Button>
            {featureIds.map(id=><Button key={id} variant="outlined" size="small" disabled={!!busy}
              onClick={()=>setFeatureIds(ids=>ids.filter(v=>v!==id))}>{features?.items.find(f=>f.id===id)?.name??'選択した機能'} ×</Button>)}
            {!!featureIds.length&&features?.stale&&<Alert severity="warning">マップ作成後に情報源が変更されました。選択中の資料で検証します。</Alert>}
          </div>
          <TextField label="何について学びますか？（任意）" placeholder="例　注文キャンセル時の返金条件に限定して出題" multiline maxRows={4} value={options.note} disabled={!!busy}
            slotProps={{htmlInput:{maxLength:600}}} onChange={e=>setOptions({...options,note:e.target.value})}/>
          <TextField select label="学習方法" value={mode} disabled={!!busy} onChange={e=>setMode(e.target.value as AnalysisMode)}>
            <MenuItem value="normal">対話型Quest · 1問ずつ</MenuItem>
            <MenuItem value="precise">精密解析 · まとめて出題</MenuItem>
          </TextField>
          <details className="live-settings" key={mode} open={mode==='precise'}>
            <summary>詳細設定</summary>
            <div className="workspace-stack">
          <TextField label="Quest名（任意）" value={title} disabled={!!busy} placeholder={project.name + ' の仕様'}
            onChange={e => setTitle(e.target.value)} slotProps={{ htmlInput: { maxLength: 100 } }} />
          <div className="revision-fields">
            {mode==='normal'?<TextField label="目標（空欄で無制限）" type="number" value={goal} disabled={!!busy}
              slotProps={{htmlInput:{min:1,max:100}}} onChange={e=>setGoal(e.target.value)}/>:
            <TextField label="出題数（1〜20）" type="number" disabled={!!busy} value={options.count || ''}
              slotProps={{htmlInput:{min:1,max:20}}} onChange={e=>setOptions({...options,count:Number(e.target.value)})}/>}
          <TextField label="難易度" select disabled={!!busy} value={options.level}
              onChange={e=>setOptions({...options,level:e.target.value as typeof options.level})}>
              {levels.map(level=><MenuItem key={level} value={level}>{level}</MenuItem>)}
            </TextField>
          </div>
          <div><strong>出題観点</strong><p className="muted">未選択ならおまかせ</p>
            <div className="angle-list">{angles.map(a=><label key={a}><Checkbox size="small" disabled={!!busy} checked={options.angles.includes(a)}
              onChange={(_,v)=>setOptions({...options,angles:v ? [...options.angles,a] : options.angles.filter(x=>x!==a)})}/>{a}</label>)}</div>
          </div>
          <AnalysisSettingsFields settings={settings} setSettings={setSettings} busy={!!busy} />
          {mode === 'precise' && <>
            <div>
              <label><Checkbox disabled={!!busy} checked={!!options.quick}
                onChange={(_, quick) => setOptions({ ...options, quick })} />一部の資料で試す</label>
              <p className="muted">出題数を目安に各情報源から抽出済みの資料を優先します。仕様チェックも選んだ範囲に限ります。</p>
            </div>
            <label className="muted"><Checkbox disabled={!!busy} checked={options.refresh} onChange={(_,v)=>setOptions({...options,refresh:v})}/>キャッシュを使わず再解析</label>
          </>}
          {mode==='normal'&&<label><Checkbox checked={prefetch} disabled={!!busy} onChange={(_,v)=>setPrefetch(v)}/>回答後に次の1問を先行生成</label>}
            </div>
          </details>
          <strong>選択中 {selected.length} / {sources?.length ?? 0}件</strong>
          {previewKey && <CacheEstimate key={previewKey} selection={previewKey} refresh={options.refresh} />}
          <p className="muted">選択した資料をCodexに送ります。{mode==='normal'&&'回答や質問を次の出題に使い、会話を保存します。'}{mode === 'precise' && '全件再利用でも出題と検証は行います。'}</p>
          {running && mode==='precise' ? <>
            <Alert severity="info">「{running.title}」を解析中です。完了後に新しいQuestを生成できます。</Alert>
            <Button variant="contained" onClick={() => showJob(running.id)}>解析中のQuestを開く</Button>
          </> : <>
            <ErrorNotice message={generationError} />
            <Button variant="contained" disabled={!!busy || !!restart || (mode==='normal' ? !!goal && (!Number.isInteger(Number(goal)) || Number(goal)<1 || Number(goal)>100) : !Number.isInteger(options.count) || options.count < 1 || options.count > 20) || !selected.length || selected.some(s => !s.version)}
              onClick={generate}>{busy || (mode==='normal'?'Questを開始':'Questを生成する')}</Button>
          </>}
          <Button onClick={() => go('/quest')}>Quest一覧を見る</Button>
        </section>
        {history.length > 0 && <section className="panel workspace-panel">
          <h2>生成履歴・仕様チェック</h2>
          {history.map(h => <button key={h.id} className="input-history" onClick={() => showJob(h.id)}>
            <span>{h.title}<small>{dateLabel(h.createdAt)} · 情報源 {h.count}件</small></span>
            <Tone tone={h.state === 'failed' ? 'amber' : 'blue'}>{{ failed: '失敗', running: '解析中', succeeded: '完了', cancelled: '中断' }[h.state]}</Tone>
          </button>)}
        </section>}
      </aside>
    </div>
    {choosing&&<Dialog open maxWidth="lg" fullWidth onClose={()=>setChoosing(false)}>
      <DialogContent>
        <Features project={project.name} go={go} picker={{ids:featureIds,apply:ids=>{
          setFeatures(undefined);
          setFeatureIds(ids);
          setChoosing(false);
        }}}/>
      </DialogContent>
      <DialogActions><Button onClick={()=>setChoosing(false)}>閉じる</Button></DialogActions>
    </Dialog>}
    {file && <Dialog open fullWidth maxWidth="md" onClose={()=>setFile(null)}>
      <DialogTitle>{file.source.name}</DialogTitle>
      <DialogContent dividers>
        <ErrorNotice message={error} /><h3>過去の版</h3>
        {!file.versions.length && <p>過去の版はありません。</p>}
        {file.versions.map(v=><div key={v.version+v.name}>{v.name} · {v.version.slice(0,10)} · {dateLabel(v.saved)}
          <Button disabled={!!busy} onClick={()=>{if(confirm('この版に戻しますか？')) change(file.source.id,'revert',{...v,digest:v.version,version:file.source.version});}}>この版に戻す</Button></div>)}
        <h3>抽出した本文</h3><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{file.text}</pre>
      </DialogContent>
      <DialogActions><Button disabled={!!busy} onClick={()=>{
        const name=prompt('ファイル名',file.source.name);
        if(name) change(file.source.id,'rename',{name,version:file.source.version});
      }}>名前を変更</Button><Button onClick={()=>setFile(null)}>閉じる</Button></DialogActions>
    </Dialog>}
    {adding && <RepositoryDialog repo={null} onClose={() => setAdding(false)} onSave={() => {
      setAdding(false); setError(''); reload(n => n + 1);
    }} />}
  </>;
}

function CacheEstimate({ selection, refresh }: { selection: string; refresh: boolean }) {
  const [counts, setCounts] = useState<CachePreview>();
  const [error, setError] = useState('');
  const [revision, retry] = useState(0);
  useEffect(() => {
    let current = true;
    setError('');
    setCounts(undefined);
    const timer = window.setTimeout(() => {
      api<CachePreview>('/project-analyses/preview', 'POST', JSON.parse(selection))
        .then(value => { if (current) setCounts(value); })
        .catch(e => { if (current) setError(errorMessage(e)); });
    }, 350);
    return () => { current = false; window.clearTimeout(timer); };
  }, [selection, revision]);

  const reused = refresh ? 0 : counts?.reused ?? 0;
  const total = counts ? counts.reused + counts.analyzed : 0;
  const missing = counts && refresh ? counts.files : counts?.missing ?? 0;
  return <section className="cache-estimate" aria-live="polite">
    <div><strong>解析前の見積もり</strong>
      {(counts || error) && <Button size="small" onClick={() => retry(n => n + 1)}>再確認</Button>}</div>
    {error ? <p>{error}</p> : !counts ? <p>キャッシュを確認中…</p> : <>
      <div className="cache-numbers">
        <span>再利用予定<b>{reused}件</b></span>
        <span>解析が必要<b>{total - reused}件</b></span>
      </div>
      <p>資料を分割した解析単位で集計。対象{counts.files}ファイルのうち、{missing}ファイルに解析が必要です。</p>
      {counts.skipped !== undefined && <p>一部の資料で試す設定で、全{total + counts.skipped}件のうち{total}件を使用します。</p>}
      {refresh && <p>再解析を指定中です。再利用可能な{counts.reused}件も解析します。</p>}
      {counts.unreadable > 0 && <p>読み取れない資料{counts.unreadable}件は対象外です。</p>}
    </>}
  </section>;
}
