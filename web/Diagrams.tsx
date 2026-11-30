import { useEffect, useState } from 'react';
import { Alert, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, MenuItem, TextField } from '@mui/material';
import type { Diagram, DiagramLanguage } from '../shared/contracts';
import { diagramDescriptionLimit, diagramSourceError, diagramSourceLimit } from '../shared/diagram';
import { renderDiagramImage } from './diagram-image';
import { errorMessage, Tone } from './ui';

const labels: Record<DiagramLanguage, string> = { mermaid: 'Mermaid', plantuml: 'PlantUML' };
type SvgStatus = 'loading' | 'ready' | 'error';

interface DiagramFigureProps {
  diagram: Diagram;
  onStatus?: (status: SvgStatus) => void;
}

export function DiagramFigure({ diagram, onStatus }: DiagramFigureProps) {
  const [image, setImage] = useState('');
  const [error, setError] = useState('');
  const { language, description, source } = diagram;

  useEffect(() => {
    const request = new AbortController();
    let imageUrl: string | undefined;
    setImage('');
    setError('');
    onStatus?.('loading');
    void renderDiagramImage({ language, description, source }, request.signal)
      .then((blob) => {
        if (request.signal.aborted) return;
        imageUrl = URL.createObjectURL(blob);
        setImage(imageUrl);
      })
      .catch((problem: unknown) => {
        if (request.signal.aborted) return;
        setError(errorMessage(problem));
        onStatus?.('error');
      });
    return () => {
      request.abort();
      if (imageUrl) URL.revokeObjectURL(imageUrl);
    };
  }, [language, description, source, onStatus]);

  return <figure className="question-diagram">
    <figcaption><Tone tone="neutral">{labels[language]}</Tone><span>{description}</span></figcaption>
    {error ? <Alert severity="warning">{error}</Alert>
      : image ? <img src={image} alt={description} onLoad={() => onStatus?.('ready')} onError={() => {
        setError('生成した図を表示できませんでした。');
        onStatus?.('error');
      }} />
      : <div className="diagram-loading" role="status"><CircularProgress size={17} />図を生成中…</div>}
  </figure>;
}

interface DiagramEditorProps {
  diagram?: Diagram;
  onClose: () => void;
  onSave: (diagram: Diagram | null) => void;
}

export function DiagramEditor({ diagram, onClose, onSave }: DiagramEditorProps) {
  const [language, setLanguage] = useState<DiagramLanguage>(diagram?.language ?? 'mermaid');
  const [description, setDescription] = useState(diagram?.description ?? '');
  const [source, setSource] = useState(diagram?.source ?? '');
  const [preview, setPreview] = useState<Diagram | null>(null);
  const [status, setStatus] = useState<SvgStatus>('loading');
  const [error, setError] = useState('');

  function resetPreview() {
    setPreview(null);
    setStatus('loading');
    setError('');
  }

  function showPreview() {
    const candidate = { language, description: description.trim(), source: source.trim().replace(/\r\n?/g, '\n') };
    const problem = diagramSourceError(language, candidate.source);
    if (problem) {
      setError(problem);
      return;
    }
    setError('');
    setPreview(candidate);
  }

  return <Dialog open onClose={onClose} maxWidth="md" fullWidth aria-labelledby="diagram-dialog-title">
    <DialogTitle id="diagram-dialog-title">{diagram ? '図を編集' : '図を追加'}</DialogTitle>
    <DialogContent>
      <div className="form-stack dialog-fields">
        <TextField select label="図の種類" value={language} onChange={(event) => {
          setLanguage(event.target.value as DiagramLanguage); resetPreview();
        }}>
          {Object.entries(labels).map(([value, label]) => <MenuItem value={value} key={value}>{label}</MenuItem>)}
        </TextField>
        <TextField label="図の説明" value={description} onChange={(event) => {
          setDescription(event.target.value); resetPreview();
        }} slotProps={{ htmlInput: { maxLength: diagramDescriptionLimit } }}
        helperText="図が伝える状況を書きます。回答を示す記述は省いてください。" />
        <TextField label="UML・図の記述" multiline minRows={8} maxRows={14} value={source}
          onChange={(event) => { setSource(event.target.value); resetPreview(); }}
          slotProps={{ htmlInput: { maxLength: diagramSourceLimit, className: 'diagram-source' } }}
          placeholder={language === 'mermaid' ? 'flowchart LR\n  A[開始] --> B[処理]' : '@startuml\n利用者 -> システム: 操作\n@enduml'} />
      </div>
      {error && <Alert severity="warning" className="error-notice">{error}</Alert>}
      <div className="button-row diagram-editor-actions">
        <Button variant="outlined" onClick={showPreview} disabled={!source.trim() || !description.trim()}>プレビュー</Button>
        {diagram && <Button onClick={() => onSave(null)}>図を外す</Button>}
      </div>
      {preview && <DiagramFigure diagram={preview} onStatus={setStatus} />}
    </DialogContent>
    <DialogActions>
      <Button onClick={onClose}>キャンセル</Button>
      <Button variant="contained" disabled={!preview || status !== 'ready'} onClick={() => preview && onSave(preview)}>図を反映</Button>
    </DialogActions>
  </Dialog>;
}
