import type { FeatureSourceScope, ProjectSource, SelectedSource, SourceKind } from '../shared/contracts.js';
import { Problem } from './common.js';
import { automaticTree, readSource } from './git.js';
import type { Store } from './store.js';

// Limit work before reading Git blobs. A map only needs user-facing entry points.
const limit = 16;
const perRepository = 8;
const probePerKind = 12;
const probeLimit = 64;
const omittedPreviewLimit = 100;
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

type SourceContent = Pick<SelectedSource, 'path' | 'kind' | 'unit' | 'values' | 'digest'>;
type Candidate = { input: ProjectSource; path: string; rank: number; kind?: SourceKind; content?: SourceContent; read: () => Promise<SourceContent> };

// Inspect a bounded sample of actual headings, navigation and user-facing text.
// Filename rank is only the initial shortlist, not the final decision.
function contentRank(source: SourceContent) {
  const sample = source.values.slice(0, 400).map(line => line.slice(0, 500)).join('\n').slice(0, 24000);
  const headings = sample.match(/<title\b|<h[1-3]\b|^#{1,3}\s|目次|操作説明|機能一覧/gim)?.length ?? 0;
  const navigation = sample.match(/<a\s|MENUITEM|NavLink|\b(?:menu|navigation|contents)\b/gim)?.length ?? 0;
  const operations = sample.match(/設定|選択|接続|転送|操作|画面|\b(?:select|click|open|connect|transfer|settings)\b/gim)?.length ?? 0;
  return Math.min(8, headings * 2) + Math.min(5, navigation) + Math.min(5, operations);
}

export async function overviewSources(
  store: Store,
  root: string,
  project: string,
  inputs: ProjectSource[],
  signal: AbortSignal,
) {
  const rules = store.sourceExclusions(project);
  const documentFolders = store.documentFolders(project);
  const preferred = new Set(store.featurePaths(project));
  const groups: Candidate[][] = [];
  const pending: { input: ProjectSource; index: number; probes: { file: Awaited<ReturnType<typeof automaticTree>>['included'][number]; rank: number }[]; examined: Candidate[] }[] = [];
  const scopes = new Map<string, { input: ProjectSource; files: Map<string, string> }>();
  const scopeFiles = (input: ProjectSource) => scopes.get(input.id)!.files;
  let unreadable = 0;
  let probes = 0;
  let probeBytes = 0;
  for (const input of inputs) {
    signal.throwIfAborted();
    const files = new Map<string, string>();
    scopes.set(input.id, { input, files });
    if (input.kind === 'file') {
      files.set(input.name, '機能マップの抽出上限');
      groups.push([{ input, path: input.name, rank: priority(input.name) || 4, read: async () => store.upload(project, input.id) }]);
      continue;
    }
    const tree = await automaticTree(root, input.id, input.version, rules, documentFolders);
    for (const item of tree.omitted) files.set(item.path, item.reason);
    const descriptors = tree.included.map(file => {
      const rank = preferred.has(file.path) ? 100 : priority(file.path);
      const genericDoc = /^(?:agents|claude|contributing|license|changelog|history)\b/i.test(file.path.split('/').at(-1)!);
      const docRank = file.kind === 'document' && !preferred.has(file.path)
        ? genericDoc ? 0 : Math.max(4, rank) : rank;
      files.set(file.path, docRank ? '機能マップの優先順位・抽出上限' : '機能マップの候補外');
      return { file, rank: docRank };
    }).filter(item => item.rank > 0).sort((a,b) => b.rank - a.rank || a.file.path.localeCompare(b.file.path));
    const documents = descriptors.filter(item => item.file.kind === 'document').slice(0, probePerKind);
    const implementation = descriptors.filter(item => item.file.kind !== 'document').slice(0, probePerKind);
    const probes = Array.from({length: probePerKind}, (_, i) => [documents[i], implementation[i]]).flat().filter(Boolean);
    pending.push({ input, index: groups.length, probes, examined: [] });
    groups.push([]);
  }
  // Round-robin across repositories as well as evidence types.
  for (let i = 0; i < probePerKind * 2; i++) {
    for (const group of pending) {
      const item = group.probes[i];
      if (!item) continue;
      const { file, rank } = item;
      if (probes >= probeLimit || probeBytes + file.size > 32 * 1024 * 1024) continue;
      probes++; probeBytes += file.size;
      signal.throwIfAborted();
      try {
        const content = await readSource(root, group.input.id, file);
        group.examined.push({ input: group.input, path: file.path, kind: file.kind, content,
          rank: rank + contentRank(content), read: async () => content });
      } catch (error) {
        if (!(error instanceof Problem)) throw error;
        unreadable++;
        scopeFiles(group.input).set(file.path, error.message);
      }
    }
  }
  for (const {index, examined} of pending) {
    examined.sort((a,b) => b.rank - a.rank || a.path.localeCompare(b.path));
    const docs = examined.filter(item => item.kind === 'document');
    const code = examined.filter(item => item.kind !== 'document');
    // Reserve up to half the slots for each evidence type, then fill any surplus.
    const pinned = examined.filter(item => preferred.has(item.path));
    const first = [...new Set([...pinned, ...Array.from({length: 4}, (_, i) => [docs[i], code[i]]).flat().filter(Boolean)])];
    groups[index] = [...first, ...examined.filter(item => !first.includes(item))].slice(0, perRepository);
  }
  const candidates = groups
    .flatMap((g) => g.map((f, index) => ({ ...f, index })))
    .sort((a, b) => Number(b.rank >= 100) - Number(a.rank >= 100) || a.index - b.index || b.rank - a.rank)
    .slice(0, limit);
  const sources: SelectedSource[] = [];
  for (const candidate of candidates) {
    signal.throwIfAborted();
    try {
      const file = candidate.content ?? await candidate.read();
      sources.push({
        ...file,
        id: 'S' + (sources.length + 1),
        input: candidate.input,
        start: 1,
        end: file.values.length,
        total: file.values.length,
      });
      scopeFiles(candidate.input).delete(candidate.path);
    } catch (e) {
      if (!(e instanceof Problem)) throw e;
      unreadable++;
      scopeFiles(candidate.input).set(candidate.path, e.message);
    }
  }
  const scope: FeatureSourceScope[] = [...scopes.values()].map(({ input, files }) => ({
    input,
    selected: sources.filter(source => source.input?.id === input.id).map(({ path, kind }) => ({ path, kind })),
    omittedCount: files.size,
    omitted: [...files].sort((a,b) => Number(b[1].startsWith('機能マップ')) - Number(a[1].startsWith('機能マップ'))).slice(0, omittedPreviewLimit).map(([path, reason]) => ({ path, reason })),
  }));
  return { sources, unreadable, scope };
}

function score(line: string) {
  if (/<(?:meta|script|style|link)\b/i.test(line)) return 0;
  if (/^(?:POPUP|MENUITEM|CAPTION)\s+"|<NavLink|@page\s+"|^#{1,2}\s|<title\b|<h1\b/i.test(line)) return 4;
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
      .filter((l) => l.text && score(l.text) > 0 && !/^\/\/|^import |^using |^#include /.test(l.text))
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
