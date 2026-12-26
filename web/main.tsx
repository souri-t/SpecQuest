import { Features } from './Features';
import { LiveQuest } from './LiveQuest';
import { useCallback, useEffect, useState } from 'react';
import type { MouseEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { Alert, CircularProgress, CssBaseline, ThemeProvider, createTheme } from '@mui/material';
import { Quest } from './Quest';
import { Repositories } from './Repositories';
import { Discoveries } from './Discoveries';
import { Sources } from './Sources';
import { Projects } from './Projects';
import { api, ErrorNotice, errorMessage, Icon } from './ui';
import type { IconName } from './ui';
import { defaultProjectId } from '../shared/contracts';
import type { Project } from '../shared/contracts';
import './styles.css';

const theme = createTheme({
  typography: {
    fontFamily: 'Inter, -apple-system, BlinkMacSystemFont, "Hiragino Sans", "Yu Gothic", Meiryo, sans-serif',
    button: { textTransform: 'none', fontWeight: 700 },
  },
  palette: {
    primary: { main: '#2456d8', dark: '#1944b5' },
    text: { primary: '#18243a', secondary: '#566175' },
    background: { default: '#f8f9fc', paper: '#ffffff' },
  },
  shape: { borderRadius: 10 },
  components: {
    MuiButton: { defaultProps: { disableElevation: true }, styleOverrides: {
      root: { borderRadius: 9, padding: '9px 16px', minHeight: 42 },
      outlined: { borderColor: '#ccd5e4', background: 'white' },
      sizeSmall: { minHeight: 36, padding: '6px 12px' },
    } },
    MuiTextField: { defaultProps: { size: 'small', fullWidth: true } },
    MuiDialogActions: { styleOverrides: { root: { padding: '14px 24px 20px' } } },
  },
});

const links: { href: string; label: string; icon: IconName }[] = [
  { href: '/', label: 'プロジェクト', icon: 'folder' },
  { href: '/sources', label: '情報源', icon: 'layers' },
  { href: '/features', label: '機能マップ', icon: 'git' },
  { href: '/quest', label: 'Quest', icon: 'quest' },
  { href: '/discoveries', label: 'Discovery Log', icon: 'log' },

];
const currentUrl = () => window.location.pathname + window.location.search;

function projectPath(path: string, projectId: string) {
  const url = new URL(path, window.location.origin);
  if (url.pathname === '/' || projectId === defaultProjectId) url.searchParams.delete('project');
  else url.searchParams.set('project', projectId);
  return url.pathname + url.search;
}

function App() {
  const [location, setLocation] = useState(currentUrl);
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [error, setError] = useState('');
  const url = new URL(location, window.location.origin);
  const page = url.pathname.replace(/\/$/, '') || '/';
  const requestedProject = url.searchParams.get('project') ?? defaultProjectId;
  const activeProject = projects?.find((project) => project.id === requestedProject);
  const onAdmin = page === '/admin' || page === '/';

  useEffect(() => {
    const pop = () => setLocation(currentUrl());
    window.addEventListener('popstate', pop);
    return () => window.removeEventListener('popstate', pop);
  }, []);
  useEffect(() => {
    let alive = true;
    api<Project[]>('/projects').then((data) => {
      if (alive) { setProjects(data); setError(''); }
    }).catch((problem: unknown) => { if (alive) setError(errorMessage(problem)); });
    return () => { alive = false; };
  }, [onAdmin]);

  const visit = useCallback((path: string, replace = false) => {
    if (path === currentUrl()) return;
    window.history[replace ? 'replaceState' : 'pushState'](null, '', path);
    setLocation(path);
    window.scrollTo(0, 0);
  }, []);
  const go = useCallback((path: string, replace = false) => visit(projectPath(path, requestedProject), replace),
    [requestedProject, visit]);
  const navigate = (event: MouseEvent<HTMLAnchorElement>, href: string) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    event.preventDefault();
    go(href);
  };
  function saveProject(saved: Project) {
    setProjects((current) => {
      const updated = (current ?? []).filter(({ id }) => id !== saved.id);
      updated.push(saved);
      return updated.sort((first, second) => Number(second.id === defaultProjectId) - Number(first.id === defaultProjectId)
        || first.name.localeCompare(second.name, 'ja'));
    });
  }

  return <>
    <a className="skip-link" href="#main">本文へ移動</a>
    <header className="topbar">
      <div className="top-inner">
        <a href={projectPath('/', requestedProject)} className="identity" onClick={(event) => navigate(event, '/')} aria-label="SpecQuest ホーム">
          <span className="brand-mark"><Icon name="compass" size={25} /></span><span>Spec<span className="brand-word">Quest</span></span>
        </a>
        <nav className="tabs" aria-label="メインメニュー">
          {!onAdmin && links.map(({ href, label, icon }) => <a href={projectPath(href, requestedProject)} key={href} className={page === href ? 'active' : ''}
            aria-current={page === href ? 'page' : undefined} onClick={(event) => navigate(event, href)}>
            <Icon name={icon} size={19} /><span>{label}</span>
          </a>)}
        </nav>
        {!onAdmin && projects && <label className="project-switch">
          <span>プロジェクト</span>
          <select value={activeProject?.id ?? ''} onChange={(event) => visit(projectPath('/sources', event.target.value))}>
            {!activeProject && <option value="" disabled>選択してください</option>}
            {projects.map(({ id, name }) => <option value={id} key={id}>{name}</option>)}
          </select>
        </label>}
      </div>
    </header>
    <main className="wrap" id="main">
      <ErrorNotice message={error} />
      {!projects ? !error && <CircularProgress size={24} aria-label="プロジェクトを読み込み中" />
        : onAdmin ? <Projects projects={projects}
          onOpen={(id) => visit(projectPath('/sources', id))} onSave={saveProject} />
        : !activeProject ? <Alert severity="warning">プロジェクトが見つかりません。上のメニューから選択してください。</Alert>
        : page === '/features' ? <Features key={activeProject.id} go={go} project={activeProject.name}/>
        : page === '/sources' ? <Sources key={activeProject.id} project={activeProject} go={go} analysisId={url.searchParams.get('analysis')} />
        : page === '/repositories' ? <Repositories key={activeProject.id} projectId={activeProject.id}
          repoId={url.searchParams.get('repo')} analysisId={url.searchParams.get('analysis')} go={go} />
        : page === '/discoveries' ? <Discoveries itemId={url.searchParams.get('item')} key={activeProject.id} go={go} />
        : page === '/quest' && url.searchParams.get('live') ? <LiveQuest key={location} id={url.searchParams.get('live')!} go={go} />
        : <Quest key={activeProject.id} sid={url.searchParams.get('session')} go={go} initial={url.pathname === '/'} />}
    </main>
  </>;
}

const root = document.querySelector('#root');
if (!root) throw new Error('SpecQuest root is missing');
createRoot(root).render(<ThemeProvider theme={theme}><CssBaseline /><App /></ThemeProvider>);
