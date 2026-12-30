import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Button, Dialog, DialogActions, DialogContent, DialogTitle, TextField } from '@mui/material';
import type { Project } from '../shared/contracts';
import { api, ErrorNotice, errorMessage, Heading, Icon } from './ui';
import { SourceExclusionsDialog } from './SourceExclusions';

interface ProjectsProps {
  projects: Project[];

  onOpen: (id: string) => void;
  onSave: (project: Project) => void;
}

export function Projects({ projects, onOpen, onSave }: ProjectsProps) {
  const [editing, setEditing] = useState<Project | 'new' | null>(null);
  const [exclusionsProject, setExclusionsProject] = useState<Project | null>(null);

  return <>
    <Heading title="プロジェクト" purpose="資料を集めて、仕様の理解を確かめる">
      <Button variant="contained" startIcon={<Icon name="plus" />} onClick={() => setEditing('new')}>プロジェクトを作成</Button>
    </Heading>
    <section className="project-grid" aria-label="プロジェクト一覧">
      {projects.map((project) => <article className="panel project-card" key={project.id}>
        <header>
          <span className="tile-icon"><Icon name="layers" size={23} /></span>
          <span className="muted">情報源 {project.fileCount + project.repositoryCount}件</span>
        </header>
        <h2>{project.name}</h2>
        <p><Icon name="git" size={16} />リポジトリ {project.repositoryCount}件　ファイル {project.fileCount}件</p>
        <div className="button-row">
          <Button variant="outlined" onClick={() => onOpen(project.id)}>開く</Button>
          <Button onClick={() => setExclusionsProject(project)}>解析対象設定</Button>
          <Button onClick={() => setEditing(project)} aria-label={project.name + ' の名前を変更'}>名前を変更</Button>
        </div>
      </article>)}
    </section>
    {exclusionsProject && <SourceExclusionsDialog projectId={exclusionsProject.id}
      onClose={() => setExclusionsProject(null)} onSave={() => setExclusionsProject(null)} />}
    {editing && <ProjectDialog project={editing === 'new' ? null : editing} onClose={() => setEditing(null)}
      onSave={(project) => { onSave(project); setEditing(null); if (editing === 'new') onOpen(project.id); }} />}
  </>;
}

function ProjectDialog({ project, onClose, onSave }: {
  project: Project | null; onClose: () => void; onSave: (project: Project) => void;
}) {
  const [name, setName] = useState(project?.name ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      const saved = await api<Project>(project ? '/projects/' + project.id : '/projects', project ? 'PATCH' : 'POST', { name });
      onSave(saved);
    } catch (problem) {
      setError(errorMessage(problem));
    } finally {
      setBusy(false);
    }
  }

  return <Dialog open fullWidth maxWidth="sm" onClose={() => !busy && onClose()} aria-labelledby="project-dialog-title">
    <form onSubmit={submit}>
      <DialogTitle id="project-dialog-title">{project ? 'プロジェクト名を変更' : 'プロジェクトを作成'}</DialogTitle>
      <DialogContent>
        <div className="dialog-fields">
          <TextField label="プロジェクト名" required autoFocus value={name} disabled={busy}
            onChange={(event) => setName(event.target.value)} slotProps={{ htmlInput: { maxLength: 80 } }} />
        </div>
        <ErrorNotice message={error} />
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={busy}>キャンセル</Button>
        <Button variant="contained" type="submit" disabled={!name.trim() || busy}>{project ? '保存' : '作成'}</Button>
      </DialogActions>
    </form>
  </Dialog>;
}
