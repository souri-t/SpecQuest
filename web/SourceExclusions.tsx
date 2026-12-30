import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, TextField } from '@mui/material';
import { api, ErrorNotice, errorMessage } from './ui';

interface SourceExclusionSettings {
  rules: string[];
  documentFolders: string[];
  featurePaths: string[];
}

function parseSourceExclusionText(text: string) {
  return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

export function SourceExclusionsDialog({ projectId, onClose, onSave }: {
  projectId: string; onClose: () => void; onSave: () => void;
}) {
  const [text, setText] = useState<string | null>(null);
  const [folders, setFolders] = useState('');
  const [featurePaths, setFeaturePaths] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const path = '/projects/' + projectId + '/source-exclusions';
  useEffect(() => {
    let alive = true;
    api<SourceExclusionSettings>(path).then(({ rules, documentFolders, featurePaths }) => { if (alive) { setText(rules.join('\n')); setFolders((documentFolders ?? []).join('\n')); setFeaturePaths((featurePaths ?? []).join('\n')); } })
      .catch((problem: unknown) => alive && setError(errorMessage(problem)));
    return () => { alive = false; };
  }, [path]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (text === null || busy) return;
    setBusy(true);
    setError('');
    try {
      await api(path, 'PUT', { rules: parseSourceExclusionText(text), documentFolders: parseSourceExclusionText(folders), featurePaths: parseSourceExclusionText(featurePaths) });
      onSave();
    } catch (problem) { setError(errorMessage(problem)); }
    finally { setBusy(false); }
  }

  return <Dialog open fullWidth maxWidth="sm" onClose={() => !busy && onClose()} aria-labelledby="source-exclusions-title">
    <form onSubmit={submit}>
      <DialogTitle id="source-exclusions-title">解析対象・文書フォルダ設定</DialogTitle>
      <DialogContent>
        <div className="form-stack dialog-fields">
          <p>このプロジェクトの全リポジトリで、資料の選択・プレビュー・解析に適用されます。</p>
          {text === null && !error && <CircularProgress size={24} aria-label="設定を読み込み中" />}
          {text !== null && <TextField multiline minRows={8} maxRows={14} label="除外ルール" value={text}
            disabled={busy} onChange={(event) => setText(event.target.value)} autoFocus
            helperText="1行に1件入力します。ルートのテストフォルダは test/ と指定します。ファイル名と *.拡張子 は全フォルダに適用されます。" />}
          {text !== null && <TextField multiline minRows={3} maxRows={8} label="追加の文書フォルダ" value={folders}
            disabled={busy} onChange={(event) => setFolders(event.target.value)}
            helperText="1行に1件、ルートからのパス（例: reference/manual/）。配下の HTML・HTM を文書として扱います。除外ルールや機密ファイルの保護は優先されます。" />}
          {text !== null && <TextField multiline minRows={3} maxRows={8} label="機能マップの優先ファイル" value={featurePaths}
            disabled={busy} onChange={(event) => setFeaturePaths(event.target.value)}
            helperText="最大8件。除外理由を確認して、対象に追加したいファイルのルート相対パスを1行ずつ指定します（全リポジトリ共通）。安全上の除外と抽出上限は維持します。" />}
        </div>
        <ErrorNotice message={error} />
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={busy}>キャンセル</Button>
        <Button variant="contained" type="submit" disabled={text === null || busy}>保存</Button>
      </DialogActions>
    </form>
  </Dialog>;
}
