import { useEffect, useState } from 'react';
import {
  Button,
  Checkbox,
  Alert,
  TextField,
  LinearProgress,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
} from '@mui/material';
import type { FeatureMapData, FeatureView, FeatureSourceScope, Navigate } from '../shared/contracts';
import { api, dateLabel, Evidence, Heading, ErrorNotice, errorMessage, kindLabels } from './ui';

const selectable = (f: FeatureView) => !f.excluded && f.status !== '削除候補';
const rate = (f: FeatureView) => (f.answers ? Math.round((100 * f.correct) / f.answers) + '%' : '未学習');
export function Features({
  go,
  project,
  picker,
}: {
  go: Navigate;
  project: string;
  picker?: { ids: string[]; apply: (ids: string[]) => void };
}) {
  const [data, setData] = useState<FeatureMapData>();
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<FeatureSourceScope[]>();
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const [tick, reload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState('');
  const [focus, setFocus] = useState('');
  const [selected, select] = useState<string[]>(() => picker?.ids ?? []);
  const [force, setForce] = useState(false);
  const [edit, setEdit] = useState('');
  const refresh = () => reload((n) => n + 1);
  useEffect(() => {
    if (edit) return;
    let live = true;
    let timer: number;
    api<FeatureMapData>('/features')
      .then((d) => {
        if (!live) return;
        setData(d);
        select((old) => old.filter((id) => d.items.some((f) => f.id === id && selectable(f))));
        if (d.progress || d.auto) timer = window.setTimeout(refresh, d.progress ? 1800 : 10000);
      })
      .catch((e) => live && setError(errorMessage(e)));
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [tick, edit]);
  async function act(method: 'POST' | 'PATCH', body: object) {
    setError('');
    setBusy(true);
    try {
      const r = await api<{ id?: string }>('/features', method, { revision: data?.revision, ...body });
      if (r.id) {
        setFocus(r.id);
        select([]);
      }
      setEdit('');
      refresh();
    } catch (e) {
      setError(errorMessage(e));
      refresh();
    } finally {
      setBusy(false);
    }
  }
  if (!data) return error ? <ErrorNotice message={error} /> : <LinearProgress />;
  const locked = !!data.progress || busy;
  async function checkScope() {
    setPreviewBusy(true); setPreviewError(''); setPreview(undefined);
    try { setPreview(await api<FeatureSourceScope[]>('/features/scope')); }
    catch (error) { setPreviewError(errorMessage(error)); }
    finally { setPreviewBusy(false); }
  }
  const items = data.items.filter((f) =>
    [f.name, f.category, f.description, ...f.facts.map((v) => v.spec)]
      .join(' ')
      .toLowerCase()
      .includes(search.trim().toLowerCase()),
  );
  const current = items.find((f) => f.id === focus) ?? items[0];
  const groups = [...new Set(items.map((f) => f.category))].sort((a, b) => a.localeCompare(b, 'ja'));
  function toggle(ids: string[], on: boolean) {
    select((old) => (on ? [...new Set([...old, ...ids])] : old.filter((id) => !ids.includes(id))));
  }
  function quest(ids: string[]) {
    if (picker) return picker.apply(ids);
    go('/sources?features=' + ids.join(','));
  }
  return (
    <>
      <Heading title="機能マップ" purpose={project}>
        <div className="button-row">
          <Button disabled={locked} variant="outlined" onClick={() => setEdit('add')}>
            機能を追加
          </Button>
          {data.progress ? (
            <Button onClick={() => act('POST', { cancel: true })}>解析を中断</Button>
          ) : (
            <Button
              variant="contained"
              disabled={busy || (!data.inputs.length && !data.updated)}
              onClick={() => act('POST', { confirmed: true, force })}
            >
              {data.updated ? (force ? '概要を再抽出' : 'マップを更新') : '機能を抽出'}
            </Button>
          )}
        </div>
      </Heading>
      <ErrorNotice message={error || data.error || ''} />
      <section className="panel workspace-panel fm-summary">
        <div className="button-row">
          <strong>{data.items.length} 機能</strong>
          {data.updated && <span>最終解析 {dateLabel(data.updated)}</span>}
          {data.updated && data.stale && <strong className="fm-warn">情報源が変更されています</strong>}
          {data.cache && (
            <span>
              抜粋 {data.cache.analyzed} · 再利用 {data.cache.reused} · 読取不可 {data.cache.unreadable} ファイル
            </span>
          )}
        </div>
        {!!data.items.length && (
          <div className="button-row">
            {[...new Set(data.items.map((i) => i.status))].map((s) => (
              <span key={s}>
                {s} {data.items.filter((i) => i.status === s).length}件
              </span>
            ))}
          </div>
        )}
        <p className="muted">メニュー・画面構成・目次から主要機能を最大20件抽出します。詳細な仕様はQuest生成時に確認します。</p>
        <details>
          <summary>{data.inputs.length} 件の情報源から抜粋をCodexに送信（Gitは既定ブランチ）</summary>
          {data.inputs.map((i) => (
            <div key={i.id}>
              {i.name} {i.branch}
            </div>
          ))}
        </details>
        <div className="button-row">
          <Button size="small" onClick={checkScope} disabled={locked || previewBusy}>{previewBusy ? '対象確認中…' : '解析範囲を確認（AI未使用）'}</Button>
        </div>
        <ErrorNotice message={previewError} />
        {preview && <details open><summary>現在の機能マップ候補（最大16件）</summary>
          <p className="muted">抽出候補と対象外の理由です。Gitの文書フォルダ・優先ファイル・除外設定を見直すにはプロジェクトの解析対象設定を開いてください。</p>
          {preview.map(({input, selected, omittedCount, omitted}) => <div key={input.id}>
            <h3>{input.name} · {input.version.slice(0,10)}</h3>
            <p>候補 {selected.length} 件 / 対象外 {omittedCount} 件</p>
            {selected.map(file => <p key={file.path}><code>{file.path}</code> · {kindLabels[file.kind]}</p>)}
            <details><summary>対象外と理由（{omitted.length}/{omittedCount} 件）</summary>
              {omitted.map(file => <p key={file.path}><code>{file.path}</code> · {file.reason}</p>)}
            </details>
          </div>)}
        </details>}
        {data.scope && <details><summary>前回の抽出範囲</summary>
          {data.scope.map(({input, selected, omittedCount}) => <div key={input.id}>
            <strong>{input.name} · {input.version.slice(0,10)}</strong>
            <p>対象外 {omittedCount} 件</p>
            {selected.map(file => <p key={file.path}><code>{file.path}</code> · {kindLabels[file.kind]}</p>)}
          </div>)}
        </details>}
        <div className="button-row">
          <label>
            <Checkbox
              disabled={locked}
              checked={data.auto}
              onChange={(_, auto) => act('PATCH', { action: 'auto', auto })}
            />
            情報源の変更時に自動更新（追加資料もCodexに送信）
          </label>
          {data.updated && (
            <label>
              <Checkbox disabled={locked} checked={force} onChange={(_, v) => setForce(v)} />
              キャッシュを使わない
            </label>
          )}
        </div>
        {data.progress && (
          <>
            <LinearProgress />
            {data.progress}
          </>
        )}
      </section>
      {!data.inputs.length && (
        <Alert severity="info" action={<Button onClick={() => go('/sources')}>情報源へ</Button>}>
          解析可能な情報源を追加してください。
        </Alert>
      )}
      {data.items.length === 0 ? (
        <p>{data.updated ? '機能を確認できませんでした。メニューや機能一覧の資料を追加してください。' : '「機能を抽出」で資料から機能と根拠を整理できます。'}</p>
      ) : (
        <div className="fm-layout">
          <section className="panel workspace-panel">
            <TextField
              type="search"
              label="機能・分類・仕様を検索"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <div className="button-row">
              <Button variant="contained" disabled={!selected.length} onClick={() => quest(selected)}>
                {selected.length}
                {picker ? '機能を選択' : '機能でQuestを作成'}
              </Button>
              <Button disabled={locked || selected.length < 2} onClick={() => setEdit('merge')}>
                統合
              </Button>
              <Button disabled={!selected.length} onClick={() => select([])}>
                選択解除
              </Button>
            </div>
            {!items.length && <p>一致する機能がありません。</p>}
            {groups.map((category) => {
              const rows = items.filter((f) => f.category === category);
              const ids = rows.filter(selectable).map((f) => f.id);
              const n = ids.filter((id) => selected.includes(id)).length;
              return (
                <details open key={category} className="fm-group">
                  <summary>
                    <Checkbox
                      inputProps={{ 'aria-label': category + 'を一括選択' }}
                      disabled={!ids.length}
                      checked={!!n && n === ids.length}
                      indeterminate={!!n && n < ids.length}
                      onChange={(_, v) => toggle(ids, v)}
                    />
                    {category}（{rows.length}）
                  </summary>
                  {rows.map((f) => (
                    <div className={'fm-row' + (f === current ? ' active' : '')} key={f.id}>
                      <Checkbox
                        inputProps={{ 'aria-label': f.name }}
                        disabled={!selectable(f)}
                        checked={selected.includes(f.id)}
                        onChange={(_, v) => toggle([f.id], v)}
                      />
                      <button onClick={() => setFocus(f.id)}>
                        {f.name}
                        <small>
                          {f.excluded ? '出題対象外' : f.status} · {f.answers}回答 · {rate(f)} · 発見{' '}
                          {f.discoveries.length}件
                        </small>
                      </button>
                    </div>
                  ))}
                </details>
              );
            })}
          </section>
          {current && (
            <section className="panel workspace-panel fm-detail">
              <div className="button-row">
                <h2>{current.name}</h2>
                <Button disabled={locked} onClick={() => setEdit('edit')}>
                  編集
                </Button>
                <Button disabled={locked} onClick={() => setEdit('split')}>
                  分割
                </Button>
                <Button disabled={!selectable(current)} onClick={() => quest([current.id])}>
                  {picker ? 'この機能を選択' : 'Questを作成'}
                </Button>
              </div>
              <p>{current.description}</p>
              <strong>
                回答 {current.answers}件　正答率 {rate(current)}　発見 {current.discoveries.length}件
              </strong>
              <small>機能指定で生成したQuestを集計。発見は誤答、認識差異、違和感、登録した仕様チェックです。</small>
              {current.discoveries.map((d) => (
                <Button key={d.id} onClick={() => go('/discoveries?item=' + d.id)}>
                  {d.title}
                </Button>
              ))}
              {!!current.related.length && <div>関連機能　{current.related.join('、')}</div>}
              <h3>機能の概要と根拠</h3>
              {!current.facts.length && <p>現在の根拠がありません。資料と機能の対応を確認してください。</p>}
              {current.facts.map((f) => (
                <div key={f.key}>
                  <p>{f.spec}</p>
                  <Evidence evidence={[f.evidence]} collapseCode />
                </div>
              ))}
            </section>
          )}
        </div>
      )}
      {edit && (
        <Editor
          action={edit}
          items={data.items}
          current={current}
          selected={selected}
          busy={busy}
          error={error}
          close={() => {
            setEdit('');
            setError('');
          }}
          save={(body) => act('PATCH', { action: edit, ...body })}
        />
      )}
    </>
  );
}

function Editor({
  action,
  current,
  items,
  selected,
  close,
  save,
  busy,
  error,
}: {
  action: string;
  current?: FeatureView;
  items: FeatureView[];
  selected: string[];
  close: () => void;
  save: (body: object) => void;
  busy: boolean;
  error: string;
}) {
  const group = selected.map((id) => items.find((i) => i.id === id)!);
  const base = action === 'merge' ? group[0] : current;
  const fresh = action === 'add' || action === 'split';
  const [name, setName] = useState(fresh ? '' : (base?.name ?? ''));
  const [category, setCategory] = useState(base?.category ?? '');
  const [description, setDescription] = useState(
    action === 'merge' ? group.map((f) => f.description).join('\n') : fresh ? '' : (base?.description ?? ''),
  );
  const [excluded, setExcluded] = useState(!fresh && !!base?.excluded);
  const [keys, setKeys] = useState<string[]>(action === 'edit' ? (base?.facts.map((f) => f.key) ?? []) : []);
  return (
    <Dialog open fullWidth onClose={close}>
      <DialogTitle>
        {{ add: '機能を追加', edit: '機能を編集', merge: '機能を統合', split: '分割先の機能を作成' }[action]}
      </DialogTitle>
      <DialogContent dividers>
        <ErrorNotice message={error} />
        {action === 'merge' && (
          <Alert severity="info">{group.map((f) => f.name).join('、')} の根拠と学習履歴をまとめます。</Alert>
        )}
        {action === 'split' && <p>過去の回答は「{base?.name}」に残ります。移す仕様を選択してください。</p>}
        <TextField margin="normal" label="分類" value={category} onChange={(e) => setCategory(e.target.value)} />
        <TextField margin="normal" label="機能名" value={name} onChange={(e) => setName(e.target.value)} />
        <TextField
          margin="normal"
          multiline
          minRows={2}
          label="概要"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
        <label>
          <Checkbox checked={excluded} onChange={(_, v) => setExcluded(v)} />
          機能選択の対象から除外
        </label>
        {action !== 'merge' && (
          <details open={action === 'split'}>
            <summary>仕様と根拠を移動（他の機能から移動します · {keys.length}件）</summary>
            {(action === 'split' && base ? [base] : items).map((i) =>
              i.facts.map((f) => (
                <div key={f.key}>
                  <label>
                    <Checkbox
                      checked={keys.includes(f.key)}
                      onChange={(_, v) => setKeys((old) => (v ? [...old, f.key] : old.filter((k) => k !== f.key)))}
                    />
                    {i.name} · {f.spec}（{f.evidence.path}）
                  </label>
                </div>
              )),
            )}
          </details>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={close}>キャンセル</Button>
        <Button
          variant="contained"
          disabled={busy || !name.trim() || !category.trim()}
          onClick={() => save({ id: base?.id, name, category, description, excluded, ids: selected, keys })}
        >
          保存
        </Button>
      </DialogActions>
    </Dialog>
  );
}
