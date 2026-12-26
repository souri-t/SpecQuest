import type { ProjectSource, SelectedSource } from '../shared/contracts.js';
import { Problem } from './common.js';
import { automaticTree, readSource } from './git.js';
import type { Store } from './store.js';

// Limit work before reading Git blobs. A map only needs user-facing entry points.
const limit = 16;
export function priority(path: string) {
  const name = path.split('/').at(-1)!;
  if (/^(?:readme(?:\.\w+)?|機能一覧\.\w+)$/i.test(path)) return 12;
  if (
    /^(?:agents|claude|contributing|license|changelog)\b|_[a-z]{2}-[a-z]{2}\.rc$|menu\d+\./i.test(name) ||
    /(?:^|\/)(?:externals|installer|tools)\//i.test(path)
  )
    return 0;
  if (/\.(css|less|scss|map)$|\.min\.|\.lock\.|^_|\.generated\./i.test(name)) return 0;
  if (/\.rc$|navmenu|mainmenu|mainlayout|メニュー|機能一覧|画面一覧/i.test(name)) return 10;
  if (/menu|sidebar|navbar|navigation|sidenav|drawer|routes?|^nav\./i.test(name)) return 9;
  if (/^readme\b|目次|概要|操作説明|openapi|swagger|sitemap/i.test(name)) return 8;
  if (/^(app|layout|home|index|dashboard|main)\./i.test(name)) return 7;
  if (/\/(?:pages?|views?|screens?|routes?)\/|(?:page|screen|view|controller)\./i.test('/' + path)) return 6;
  if (/\.(md|mdx|rst|adoc|razor|vue|svelte|html|tsx|jsx|pdf|docx)$/i.test(name)) return 3;
  return 0;
}

export async function overviewSources(
  store: Store,
  root: string,
  project: string,
  inputs: ProjectSource[],
  signal: AbortSignal,
) {
  const rules = store.sourceExclusions(project);
  const groups = [];
  for (const input of inputs) {
    signal.throwIfAborted();
    if (input.kind === 'file') {
      groups.push([{ input, rank: priority(input.name) || 4, read: async () => store.upload(project, input.id) }]);
      continue;
    }
    const tree = await automaticTree(root, input.id, input.version, rules);
    groups.push(
      tree.included
        .map((file) => ({
          input,
          rank: priority(file.path),
          read: () => readSource(root, input.id, file),
        }))
        .filter((f) => f.rank)
        .sort((a, b) => b.rank - a.rank)
        .slice(0, 8),
    );
  }
  const candidates = groups
    .flatMap((g) => g.map((f, index) => ({ ...f, index })))
    .sort((a, b) => a.index - b.index || b.rank - a.rank)
    .slice(0, limit);
  const sources: SelectedSource[] = [];
  let unreadable = 0;
  for (const candidate of candidates) {
    signal.throwIfAborted();
    try {
      const file = await candidate.read();
      sources.push({
        ...file,
        id: 'S' + (sources.length + 1),
        input: candidate.input,
        start: 1,
        end: file.values.length,
        total: file.values.length,
      });
    } catch (e) {
      if (!(e instanceof Problem)) throw e;
      unreadable++;
    }
  }
  return { sources, unreadable };
}

function score(line: string) {
  if (/^(?:POPUP|MENUITEM|CAPTION)\s+"|<NavLink|@page\s+"|^#{1,2}\s|<h1\b/i.test(line)) return 4;
  if (
    /\bPOPUP\s+"|\bMENUITEM\s+"|NavLink|\bhref\s*=|\broute\s+path|@page\s+"|<a\s|(?:label|title|path)\s*[:=]|メニュー|機能一覧|目次/i.test(
      line,
    )
  )
    return 3;
  if (/^#{1,4}\s|<h[1-3]\b|<button|^[-*]\s|^\d+[.、]|画面|機能/i.test(line)) return 2;
  return 1;
}

// Preserve exact line/page references, even when selected lines are far apart.
export function overviewPassages(sources: SelectedSource[]) {
  const passages: { id: string; source: SelectedSource; start: number; end: number; text: string }[] = [];
  for (const source of sources) {
    let remaining = Math.min(3600, Math.floor(12000 / sources.length));
    const lines = source.values
      .slice(0, source.unit === 'page' ? 6 : 4000)
      .map((line, i) => ({ start: i + 1, text: line.trim().slice(0, source.unit === 'page' ? 900 : 260) }))
      .filter((l) => l.text && !/^\/\/|^import |^using |^#include /.test(l.text))
      .sort((a, b) => score(b.text) - score(a.text));
    const selected = [];
    for (const line of lines) {
      if (remaining < 12 || selected.length >= 24) break;
      if (score(line.text) === 1 && selected.length >= 6) break;
      const text = line.text.slice(0, remaining).replace(/[\uD800-\uDBFF]$/, '');
      remaining -= text.length;
      selected.push({ ...line, text });
    }
    for (const line of selected.sort((a, b) => a.start - b.start)) {
      passages.push({ id: 'P' + (passages.length + 1), source, ...line, end: line.start });
    }
  }
  return passages;
}
