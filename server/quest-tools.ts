import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import type { ExplorationProgress, SelectedSource } from '../shared/contracts.js';
import { fields } from './common.js';

// The parent supplies a snapshot. Tool arguments never address the filesystem.
const sources: SelectedSource[] = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const text = { type: 'string' };
const number = { type: 'integer', minimum: 1 };
const tools = [
  { name: 'list_files', description: 'List selected files. Optional case-insensitive path substring and 1-based result offset.',
    inputSchema: { type: 'object', properties: { path: text, offset: number } } },
  { name: 'search_text', description: 'Find a literal substring in the selected sources, ignoring case. Optional path substring and 1-based result offset.',
    inputSchema: { type: 'object', properties: { query: text, path: text, offset: number }, required: ['query'] } },
  { name: 'read_file', description: 'Read up to 60 numbered lines or one PDF page by sourceId. start is a line/page number, column is a 1-based character offset for long lines.',
    inputSchema: { type: 'object', properties: { sourceId: text, start: number, column: number }, required: ['sourceId'] } },
];

function positive(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 1;
}

function explore(name: unknown, args: Record<string, unknown>) {
  const path = String(args.path ?? '').toLowerCase();
  const query = String(args.query ?? '').toLowerCase();
  const offset = positive(args.offset);
  const results: object[] = [];
  let matches = 0;
  for (const source of sources) {
    const { id: sourceId, kind, unit, start, end, values } = source;
    const file = { sourceId, path: source.path, input: source.input?.name, kind, unit, start, end };
    if (name === 'read_file') {
      if (args.sourceId !== sourceId) continue;
      const first = Math.max(start, positive(args.start));
      const lines = [];
      let remaining = 12000;
      for (let n = first; n <= end && n < first + (unit === 'page' ? 1 : 60) && remaining > 0; n++) {
        const value = values[n - start];
        const column = n === first ? positive(args.column) - 1 : 0;
        const part = value.slice(column, column + remaining);
        lines.push({ n, text: part, truncated: column + part.length < value.length });
        remaining -= part.length;
      }
      return { ...file, lines };
    }
    if (!source.path.toLowerCase().includes(path)) continue;
    if (name === 'list_files') {
      if (++matches >= offset) results.push(file);
      if (results.length === 80) break;
    } else if (name === 'search_text' && query) {
      for (const [i, value] of values.entries()) {
        const index = value.toLowerCase().indexOf(query);
        if (index < 0 || ++matches < offset) continue;
        results.push({ ...file, n: start + i, column: index + 1, excerpt: value.slice(Math.max(0, index - 100), index + 220) });
        if (results.length === 30) return results;
      }
    }
  }
  return results;
}

const progressFile = process.argv[2] + '.explored';
const readFiles = new Set<string>();
const progress: ExplorationProgress = { searches: 0, filesRead: 0 };

function recordProgress(name: unknown, result: unknown) {
  if (name === 'list_files') progress.lastAction = name;
  else if (name === 'search_text') {
    progress.searches++;
    progress.lastAction = name;
  } else if (name === 'read_file') {
    const { sourceId, path, lines } = fields(result);
    if (typeof sourceId !== 'string' || typeof path !== 'string' || !Array.isArray(lines) || !lines.length) return;
    readFiles.add(sourceId);
    progress.filesRead = readFiles.size;
    progress.lastPath = path;
    progress.lastAction = name;
  } else return;

  // Publish a complete snapshot without exposing search terms or document text.
  writeFileSync(progressFile + '.tmp', JSON.stringify(progress), { mode: 0o600 });
  renameSync(progressFile + '.tmp', progressFile);
}

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  const reply = { jsonrpc: '2.0', id };
  let result: unknown;
  switch (method) {
    case 'initialize':
      result = { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'specquest', version: '1' } };
      break;
    case 'ping': result = {}; break;
    case 'tools/list':
      result = { tools: tools.map(tool => ({ ...tool, annotations: { readOnlyHint: true, openWorldHint: false } })) };
      break;
    case 'tools/call':
      const data = explore(params.name, fields(params.arguments));
      recordProgress(params.name, data);
      result = { content: [{ type: 'text', text: JSON.stringify(data) }] };
      break;
    default:
      console.log(JSON.stringify({ ...reply, error: { code: -32601, message: 'Method not found' } }));
      continue;
  }
  console.log(JSON.stringify({ ...reply, result }));
}
