import React, { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { CssBaseline, ThemeProvider, createTheme } from '@mui/material';
import { Quest } from './Quest';
import { Repositories } from './Repositories';
import { Discoveries } from './Discoveries';
import { Icon } from './ui';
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

const links = [
  { href: '/quest', label: 'Quest', icon: 'quest' },
  { href: '/discoveries', label: 'Discovery Log', icon: 'log' },
  { href: '/repositories', label: 'リポジトリ', icon: 'git' },
];
const currentUrl = () => window.location.pathname + window.location.search;

function App() {
  const [location, setLocation] = useState(currentUrl);
  useEffect(() => {
    const pop = () => setLocation(currentUrl());
    window.addEventListener('popstate', pop);
    return () => window.removeEventListener('popstate', pop);
  }, []);
  const go = useCallback((path, replace = false) => {
    if (path === currentUrl()) return;
    window.history[replace ? 'replaceState' : 'pushState'](null, '', path);
    setLocation(path);
    window.scrollTo(0, 0);
  }, []);
  const url = new URL(location, window.location.origin);
  const page = url.pathname.replace(/\/$/, '') || '/quest';
  const navigate = (event, href) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    event.preventDefault();
    go(href);
  };

  return <>
    <a className="skip-link" href="#main">本文へ移動</a>
    <header className="topbar">
      <div className="top-inner">
        <a href="/" className="identity" onClick={(event) => navigate(event, '/')} aria-label="SpecQuest ホーム">
          <span className="brand-mark"><Icon name="compass" size={25} /></span><span>Spec<span className="brand-word">Quest</span></span>
        </a>
        <nav className="tabs" aria-label="メインメニュー">
          {links.map(({ href, label, icon }) => <a href={href} key={href} className={page === href ? 'active' : ''}
            aria-current={page === href ? 'page' : undefined} onClick={(event) => navigate(event, href)}>
            <Icon name={icon} size={19} /><span>{label}</span>
          </a>)}
        </nav>
      </div>
    </header>
    <main className="wrap" id="main">
      {page === '/repositories' ? <Repositories repoId={url.searchParams.get('repo')} analysisId={url.searchParams.get('analysis')} go={go} />
        : page === '/discoveries' ? <Discoveries go={go} />
        : <Quest sid={url.searchParams.get('session')} go={go} initial={url.pathname === '/'} />}
    </main>
  </>;
}

createRoot(document.querySelector('#root')).render(<ThemeProvider theme={theme}><CssBaseline /><App /></ThemeProvider>);
