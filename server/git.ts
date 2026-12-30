import { mkdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { run, cleaned, Problem, requireThat, fields } from './common.js';
import type { CommandOptions } from './common.js';
import type { AnalysisCoverage, Repository, RepositoryAnalysisScope, SourceFile, SourceKind, SourceTree, Preview, SelectedSource, Branch, CommitEntry } from '../shared/contracts.js';

const askpass = fileURLToPath(new URL('../../server/git-askpass.sh', import.meta.url));
const docxReader = fileURLToPath(new URL('./read-docx.js', import.meta.url));
const gitFlags = ['-c', 'credential.helper=', '-c', 'http.followRedirects=false', '-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always', '-c', 'core.hooksPath=/dev/null', '-c', 'fetch.fsckObjects=true', '-c', 'gc.auto=0'];
const fileLimit = 8 * 1024 * 1024;
const oversizedReason = '8 MiBを超えるファイル';
const customExclusionReason = '解析対象の除外設定に一致';
const excludedFolders = new Set(['.git', 'node_modules', 'vendor', 'dist', 'build', 'target', 'bin', 'obj', '.next', '.venv', '__pycache__', 'coverage', '.terraform']);
const formats: [SourceKind, RegExp][] = [
  ['document', /\.(md|markdown|mdx|txt|rst|adoc|pdf|docx|puml|plantuml|mmd|mermaid)$/i],
  ['code', /\.(tsx?|jsx?|mts|cts|mjs|cjs|vue|svelte|razor|py|rb|php|go|rs|java|kt|kts|cs|fs|vb|c|cpp|rc|cc|cxx|h|hpp|swift|scala|sql|sh|bash|zsh|ps1|dart|lua|exs?|clj|groovy|html|css|scss|less|erl|hrl|r|pl|hs|ipynb|htm)$/i],
  ['config', /\.(jsonc?|ya?ml|toml|ini|xml|properties|tf|proto|graphql|gql|conf|csproj|fsproj|vbproj)$/i],
];
type GitCredentials = { username: string; token: string };
type GitFile = SourceFile & { blob: string; previous?: GitFile };
type GitTree = Omit<SourceTree, 'included'> & { included: GitFile[] };
type ExtractedSource = Pick<SelectedSource, 'path' | 'kind' | 'unit' | 'values' | 'digest'>;

export function normalizeUrl(value: unknown) {
  let url: URL | undefined;
  try { url = new URL(cleaned(value, 2048)); } catch { /* reported below */ }
  requireThat(url?.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash &&
    url.pathname !== '/' && !/%(?:00|0a|0d)/i.test(url.pathname), '認証情報を含まないHTTPSのGit URLを入力してください。');
  return url.href;
}

const sensitiveName = /^\.env(?:\.|$)|^(id_(?:rsa|ed25519|ecdsa|dsa)(?:\.|$)|credentials(?:\.|$)|secrets?(?:\.|$)|\.npmrc$|\.netrc$)|\.(?:pem|key|p12|pfx|jks|kdbx)$/i;

function protectedPathReason(path: string) {
  const parts = path.toLowerCase().split('/');
  if (parts.slice(0, -1).some(part => excludedFolders.has(part))) return '生成物・依存関係などの対象外フォルダ';
  if (sensitiveName.test(parts.at(-1) ?? '')) return '機密情報を含む可能性のあるファイル';
  return null;
}

export function classify(path: string, documentFolders: readonly string[] = []): SourceKind | null {
  if (protectedPathReason(path)) return null;
  const name = path.split('/').at(-1) ?? '';
  if (/^(readme|license|changelog|contributing)$/i.test(name)) return 'document';
  if (isHtmlHelp(path, documentFolders)) return 'document';
  if (/^(dockerfile(?:\..+)?|containerfile|makefile|gemfile|procfile|\.gitignore|\.editorconfig)$/i.test(name)) return 'config';
  return formats.find(([, pattern]) => pattern.test(name))?.[0] ?? null;
}

export function isHtmlHelp(path: string, documentFolders: readonly string[] = []) {
  return /\.html?$/i.test(path) && (
    /(?:^|\/)(?:help|htmlhelp|docs?|manuals?|documentation|specifications?|specs?)\//i.test(path) ||
    documentFolders.some(folder => path.startsWith(folder))
  );
}

// Root-relative folder prefixes only. They never override secret, size, link or exclusion checks.
export function readDocumentFolders(value: unknown): string[] {
  requireThat(Array.isArray(value) && value.length <= 100, '文書フォルダは100件まで指定できます。');
  const folders = value.map((raw: unknown) => {
    requireThat(typeof raw === 'string' && raw.length <= 1024, '文書フォルダを確認してください。');
    const path = cleaned(raw, 1024).replace(/\/$/, '');
    requireThat(path && !/[\\*?\[\]\x00-\x1f\x7f]/.test(path) &&
      path.split('/').every(part => part && part !== '.' && part !== '..'), 'リポジトリのルートから文書フォルダを指定してください。');
    return path + '/';
  });
  return [...new Set(folders)];
}

export function readFeaturePaths(value: unknown): string[] {
  requireThat(Array.isArray(value) && value.length <= 8, '優先ファイルは8件まで指定できます。');
  const paths = value.map((raw: unknown) => {
    const path = cleaned(raw, 1024);
    requireThat(!path.endsWith('/'), '優先ファイルはファイルまでのパスを指定してください。');
    return readDocumentFolders([path])[0].slice(0,-1);
  });
  return [...new Set(paths)];
}

export function readSourceExclusions(value: unknown): string[] {
  requireThat(Array.isArray(value) && value.length <= 100, '除外ルールは100件まで入力できます。');
  const rules = value.map((raw: unknown) => {
    const rule = cleaned(raw, 1024);
    const segments = rule.replace(/\/$/, '').split('/');
    const validPath = !/[\\*?\[\]]/.test(rule)
      && segments.every((segment) => segment && segment !== '.' && segment !== '..');
    requireThat(!/[\x00-\x1f\x7f]/.test(rule) && (validPath || /^\*\.[^./\\*?\[\]]+(?:\.[^./\\*?\[\]]+)*$/.test(rule)),
      '除外ルールにはファイル名、拡張子（*.json）、リポジトリ内のパス、または末尾が / のフォルダを指定してください。');
    return rule;
  });
  return [...new Set(rules)];
}

export function sourceExclusionMatcher(rules: readonly string[]) {
  const names = new Set(rules.filter((rule) => !rule.includes('/') && !rule.startsWith('*.')));
  const paths = new Set(rules.filter((rule) => rule.includes('/') && !rule.endsWith('/')));
  const directories = rules.filter((rule) => rule.endsWith('/'));
  const extensions = rules.filter((rule) => rule.startsWith('*.')).map((rule) => rule.slice(1).toLowerCase());
  return (path: string) => {
    const name = path.slice(path.lastIndexOf('/') + 1);
    return names.has(name) || paths.has(path) || directories.some((directory) => path.startsWith(directory)) ||
      extensions.some((extension) => name.toLowerCase().endsWith(extension));
  };
}

export function requireIncludedSources(sources: readonly { path: string }[], rules: readonly string[]) {
  const isExcluded = sourceExclusionMatcher(rules);
  const excluded = sources.find(({ path }) => isExcluded(path));
  if (excluded) throw new Problem(422, '「' + excluded.path + '」は解析対象の除外設定の対象です。資料を選び直してください。');
}

function git(args: string[], options: CommandOptions & { credentials?: GitCredentials } = {}) {
  const { credentials, ...rest } = options;
  const env = {
    PATH: process.env.PATH, HOME: process.env.HOME, LANG: 'C', LC_ALL: 'C',
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: credentials ? askpass : '/bin/false',
    SPECQUEST_GIT_USERNAME: credentials?.username, SPECQUEST_GIT_TOKEN: credentials?.token,
    GIT_SSL_CAINFO: process.env.SSL_CERT_FILE,
  };
  return run('git', [...gitFlags, ...args], { ...rest, env });
}

export async function refreshRepository(root: string, repo: Pick<Repository, 'id' | 'url'>, credentials?: GitCredentials) {
  const cache = join(root, repo.id);
  await mkdir(cache, { recursive: true });
  try {
    const cwd = await realpath(cache);
    const opts = { cwd, credentials, timeout: 120000, maxBytes: 4 * 1024 * 1024 };
    const remote = (await git(['ls-remote', '--symref', '--', repo.url, 'HEAD'], opts)).toString('utf8');
    const defaultBranch = /^ref: refs\/heads\/([^\n\t]+)\tHEAD$/m.exec(remote)?.[1] ?? null;
    await git(['init', '--bare', '--template='], { cwd });
    await git(['fetch', '--no-tags', '--no-recurse-submodules', '--prune', '--', repo.url,
      '+refs/heads/*:refs/remotes/origin/*'], opts);
    const branches = await listBranches(root, repo.id);
    requireThat(branches.length > 0, 'このリポジトリには取得可能なブランチがありません。', 422);
    return defaultBranch && branches.some(({ name }) => name === defaultBranch) ? defaultBranch : branches[0].name;
  } catch (error) {
    if (error instanceof Problem) throw error;
    const { stderr, message } = fields(error);
    const reason = typeof stderr === 'string' ? stderr : '';
    if (/Authentication failed|could not read Username|403|401|access denied|invalid credentials/i.test(reason)) {
      throw new Problem(422, 'Gitの認証に失敗しました。ユーザー名と読み取り用トークンを確認してください。');
    }
    if (/certificate|SSL/i.test(reason)) throw new Problem(422, 'GitサーバーのTLS証明書を確認できませんでした。');
    if (message === 'timeout') throw new Problem(504, 'Gitリポジトリの取得がタイムアウトしました。');
    throw new Problem(422, 'Gitリポジトリを取得できませんでした。URL、アクセス権、接続を確認してください。');
  }
}

export async function listBranches(root: string, repoId: string): Promise<Branch[]> {
  const output = await git(['for-each-ref', '--format=%(refname:lstrip=3)%09%(objectname)', 'refs/remotes/origin/'],
    { cwd: join(root, repoId), maxBytes: 4 * 1024 * 1024 });
  return output.toString('utf8').trim().split('\n').filter(Boolean).map((line) => {
    const [name, commit] = line.split('\t');
    return { name, commit };
  });
}

export async function listHistory(root: string, repoId: string, requestedCommit: unknown): Promise<CommitEntry[]> {
  const commit = await verifyCommit(root, repoId, requestedCommit);
  const output = await git(['log', '-n', '40', '--format=%H%x00%s%x00', commit, '--'],
    { cwd: join(root, repoId) });
  const rows = output.toString('utf8').split('\0');
  const result = [];
  for (let index = 0; index + 1 < rows.length; index += 2) {
    result.push({ commit: rows[index].trim(), subject: rows[index + 1] });
  }
  return result;
}

async function verifyCommit(root: string, repoId: string, commit: unknown): Promise<string> {
  requireThat(typeof commit === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit), 'コミットSHAが不正です。');
  try {
    const type = await git(['cat-file', '-t', commit], { cwd: join(root, repoId) });
    requireThat(type.toString('utf8').trim() === 'commit', '取得済みのコミットを選んでください。', 404);
    return commit;
  } catch {
    throw new Problem(404, '取得済みのコミットが見つかりません。リポジトリを更新してください。');
  }
}

export async function listTree(root: string, repoId: string, requestedCommit: unknown, rules: readonly string[], documentFolders: readonly string[] = []): Promise<GitTree> {
  const commit = await verifyCommit(root, repoId, requestedCommit);
  let output;
  try {
    output = await git(['ls-tree', '-z', '-r', '-l', '--full-tree', commit],
      { cwd: join(root, repoId), maxBytes: 16 * 1024 * 1024 });
  } catch {
    throw new Problem(422, 'ファイル一覧を取得できませんでした。');
  }
  const included: GitFile[] = [];
  const omitted: SourceTree['omitted'] = [];
  const isExcluded = sourceExclusionMatcher(rules);
  for (const row of output.toString('utf8').split('\0').filter(Boolean)) {
    const tab = row.indexOf('\t');
    const [mode, type, blob, size] = row.slice(0, tab).trim().split(/\s+/);
    const path = row.slice(tab + 1);
    const excluded = isExcluded(path);
    const kind = excluded ? null : classify(path, documentFolders);
    if (type === 'blob' && /^100(?:644|755)$/.test(mode) && kind && Number(size) <= fileLimit && !path.includes('\uFFFD')) {
      included.push({ path, kind, size: Number(size), blob });
      continue;
    }
    const reason = mode === '120000' ? 'シンボリックリンク' : type === 'commit' ? 'サブモジュール'
      : Number(size) > fileLimit ? oversizedReason : excluded ? customExclusionReason : protectedPathReason(path) ?? '未対応のファイル形式またはパス';
    omitted.push({ path, reason });
  }
  return { included, omitted };
}

export async function readSource(root: string, repoId: string, file: GitFile): Promise<ExtractedSource> {
  const buffer = await git(['cat-file', 'blob', file.blob], { cwd: join(root, repoId), maxBytes: fileLimit })
    .catch(() => { throw new Problem(422, 'Gitから本文を読み取れませんでした。'); });
  return extractSource(file, buffer);
}

export async function extractSource(file: Pick<SourceFile, 'path' | 'kind'>, buffer: Buffer): Promise<ExtractedSource> {
  const env = { PATH: process.env.PATH, LANG: process.env.LANG, LC_ALL: process.env.LC_ALL, TMPDIR: process.env.TMPDIR };
  try {
    const digest = createHash('sha256').update(buffer).digest('hex');
    if (/\.pdf$/i.test(file.path)) {
      const text = await run('pdftotext', ['-enc', 'UTF-8', '-layout', '-', '-'], { env, input: buffer, maxBytes: fileLimit, timeout: 20000 });
      const pages = text.toString('utf8').replace(/\f$/, '').split('\f').map(normalizeText);
      requireThat(pages.some((page) => page.trim()), 'PDFからテキストを抽出できません。画像のみのPDFは対象外です。', 422);
      return { path: file.path, kind: file.kind, unit: 'page', values: pages, digest };
    }
    const text = /\.(docx|xlsx)$/i.test(file.path)
      ? await run(process.execPath, ['--max-old-space-size=96', docxReader, /\.xlsx$/i.test(file.path) ? 'xlsx' : 'docx'], {
        env, input: buffer, maxBytes: fileLimit, timeout: 12000,
      })
      : buffer;
    const decoded = decodeText(file.path, text);
    const content = normalizeText(decoded);
    requireThat(content.trim() && !content.includes('\0'), '有効なテキストを読み取れません。', 422);
    requireThat(!/^version https:\/\/git-lfs\.github\.com\/spec\/v1\n/.test(content), 'Git LFSで管理されたファイルは対象外です。', 422);
    return { path: file.path, kind: file.kind, unit: 'line', values: content.split('\n'), digest };
  } catch (error) {
    if (error instanceof Problem) throw error;
    throw new Problem(422, 'テキストを抽出できません。UTF-8テキスト、対応する文字コード指定のHTML、テキスト付きPDF、Word（.docx）、Excel（.xlsx）を読み取れます。');
  }
}

// Keep the original decoded text and line numbering for exact citations.
function decodeText(path: string, text: Buffer) {
  const decode = (encoding: string) => new TextDecoder(encoding, { fatal: true }).decode(text);
  if (/\.html?$/i.test(path)) {
    if (text.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))) return decode('utf-8');
    // Only inspect declarations in actual meta tags near the beginning of the HTML.
    const head = text.subarray(0, 4096).toString('latin1').replace(/<!--[\s\S]*?-->/g, '');
    const tags = head.match(/<meta\b[^>]*>/gi) ?? [];
    const label = tags.map(tag => /\bcharset\s*=\s*["']?([a-z0-9_.-]+)/i.exec(tag)?.[1]).find(Boolean)?.toLowerCase();
    if (label) {
      const encodings: Record<string, string> = {
        'utf-8': 'utf-8', utf8: 'utf-8', 'shift_jis': 'shift_jis', 'shift-jis': 'shift_jis',
        sjis: 'shift_jis', 'windows-31j': 'shift_jis', cp932: 'shift_jis',
        'euc-jp': 'euc-jp', 'iso-2022-jp': 'iso-2022-jp',
      };
      requireThat(Object.hasOwn(encodings, label), 'HTMLの文字コード指定が未対応です。', 422);
      return decode(encodings[label]);
    }
  }
  try { return decode('utf-8'); }
  catch (error) {
    if (!/\.rc$/i.test(path)) throw error;
    return decode('shift_jis');
  }
}

function normalizeText(text: string) {
  return text.replace(/\r\n?/g, '\n');
}

const testReason = 'テストコード';
const testDirectories = /^(?:tests?|__tests__|__mocks__|e2e|testdata|testfixtures|test[_-](?:fixtures|helpers|utils)|(?:unit|integration|functional|acceptance|smoke|e2e)[_.-]?tests?|.+[._-](?:tests?|testproject|unittests|integrationtests|specs))$/i;
const testFile = /(?:^test_[^/]+\.py$|_test\.(?:py|go|rb|dart|exs?|rs|zig|php)$|_spec\.rb$|\.(?:test|spec|cy)\.[cm]?[jt]sx?$|(?:Tests?|TestCase|Spec)\.(?:cs|fs|vb|java|kt|scala|swift|php)$|^(?:tests?\.py|conftest\.py|(?:pytest|vitest|jest|playwright|cypress|karma)(?:\.config)?\.[cm]?[jt]s)$)/;
const dotnetProject = /\.(?:cs|fs|vb)proj$/i;

function isTestPath(path: string) {
  const parts = path.split('/');
  const name = parts.pop() ?? '';
  return parts.some((part) => testDirectories.test(part)) || testFile.test(name) ||
    (dotnetProject.test(name) && /(?:^|[._-])(?:tests?|unittests|integrationtests|testproject)\./i.test(name));
}

export async function automaticTree(root: string, repoId: string, commit: unknown, rules: readonly string[], documentFolders: readonly string[] = []) {
  const { included, omitted } = await listTree(root, repoId, commit, [], documentFolders);
  const projectFolders = new Map<string, boolean>();
  for (const file of included) {
    if (!dotnetProject.test(file.path)) continue;
    const directory = file.path.slice(0, file.path.lastIndexOf('/') + 1);
    const project = await readSource(root, repoId, file).catch((error) => {
      if (!(error instanceof Problem)) throw error;
      return null;
    });
    const manifest = project?.values.join('\n').replace(/<!--[\s\S]*?-->/g, '') ?? '';
    const isTestProject = isTestPath(file.path) || /<IsTestProject>\s*true\s*<\/IsTestProject>|<PackageReference\b[^>]*\b(?:Include|Update)\s*=\s*["'](?:Microsoft\.NET\.Test\.Sdk|Microsoft\.Testing\.Platform[.\w]*|xunit(?:[.\w]*)?|NUnit|MSTest(?:[.\w]*)?)["']|<Project\b[^>]*\bSdk\s*=\s*["']MSTest\.Sdk(?:\/[^"']+)?["']/i.test(manifest);
    projectFolders.set(directory, Boolean(projectFolders.get(directory) || isTestProject));
  }
  const isTest = (path: string) => {
    if (isTestPath(path)) return true;
    let directory = path.slice(0, path.lastIndexOf('/') + 1);
    while (true) {
      const testProject = projectFolders.get(directory);
      if (testProject !== undefined) return testProject;
      if (!directory) return false;
      directory = directory.slice(0, directory.lastIndexOf('/', directory.length - 2) + 1);
    }
  };
  const sources: GitFile[] = [];
  const isExcluded = sourceExclusionMatcher(rules);
  const excluded = omitted.map((item) => isTest(item.path) ? { path: item.path, reason: testReason }
    : isExcluded(item.path) ? { path: item.path, reason: customExclusionReason } : item);
  for (const file of included) {
    if (isTest(file.path)) excluded.push({ path: file.path, reason: testReason });
    else if (isExcluded(file.path)) excluded.push({ path: file.path, reason: customExclusionReason });
    else sources.push(file);
  }
  return { included: sources, omitted: excluded };
}

async function comparisonTree(root: string, repoId: string, commit: unknown, rules: readonly string[], base?: unknown, documentFolders: readonly string[] = []) {
  const target = await automaticTree(root, repoId, commit, rules, documentFolders);
  if (base === undefined) return target;
  requireThat(base !== commit, '比較元と比較先に異なるコミットを選んでください。');
  const before = await automaticTree(root, repoId, base, rules, documentFolders);
  const previous = new Map(before.included.map(file => [file.path, file]));
  // A path excluded on either side must not appear as an addition or deletion.
  const excluded = new Set([...before.omitted, ...target.omitted].map(file => file.path));
  const included: GitFile[] = [];
  for (const file of target.included) {
    if (excluded.has(file.path)) continue;
    const old = previous.get(file.path);
    previous.delete(file.path);
    if (!old) included.push({ ...file, change: 'added' });
    else if (old.blob !== file.blob) included.push({ ...file, change: 'modified', previous: old });
    else included.push(file);
  }
  for (const file of previous.values()) {
    if (!excluded.has(file.path)) included.push({ ...file, change: 'deleted' });
  }
  const omitted = [...new Map([...before.omitted, ...target.omitted].map(file => [file.path, file])).values()];
  return { included, omitted };
}

export async function repositoryAnalysisScope(root: string, repoId: string, commit: unknown, rules: readonly string[], base?: unknown, documentFolders: readonly string[] = []): Promise<RepositoryAnalysisScope> {
  const { included, omitted } = await comparisonTree(root, repoId, commit, rules, base, documentFolders);
  return { included: included.map(({ path, kind, size, change }) => ({ path, kind, size, change })), omitted,
    testFiles: omitted.filter(({ reason }) => reason === testReason).length };
}

export async function collectRepositorySources(root: string, repoId: string, commit: string, rules: readonly string[], baseCommit?: string, documentFolders: readonly string[] = []) {
  const { included, omitted } = await comparisonTree(root, repoId, commit, rules, baseCommit, documentFolders);
  const sources: SelectedSource[] = [];
  const unreadable = omitted.filter(({ path, reason }) => reason === oversizedReason && classify(path, documentFolders));
  const oversizedFiles = unreadable.length;
  for (const file of included) {
    try {
      const versions = file.previous ? [file.previous, file] : [file];
      const data = await Promise.all(versions.map(version => readSource(root, repoId, version)));
      for (const [index, source] of data.entries()) {
        const before = file.change === 'deleted' || versions[index] === file.previous;
        const revision: SelectedSource['revision'] = baseCommit ? { commit: before ? baseCommit : commit,
          side: before ? 'before' : file.change ? 'after' : 'context', change: file.change } : undefined;
        sources.push({ ...source, revision, id: 'S' + (sources.length + 1), start: 1, end: source.values.length, total: source.values.length });
      }
    } catch (error) {
      if (!(error instanceof Problem)) throw error;
      unreadable.push({ path: file.path, reason: error.message });
    }
  }
  requireThat(sources.length > 0, 'このコミットには、テストを除いて読み取れる資料がありません。', 422);
  const testFiles = omitted.filter(({ reason }) => reason === testReason).length;
  requireThat(!baseCommit || sources.some(source => source.revision?.change), '読み取れる対象ファイルに差分がありません。', 422);
  const coverage: AnalysisCoverage = { baseCommit, files: sources.length, testFiles, excludedFiles: omitted.length - testFiles - oversizedFiles, unreadable };
  return { sources, coverage };
}

export async function selectSources(root: string, repoId: string, commit: unknown, selections: unknown, rules: readonly string[], documentFolders: readonly string[] = []): Promise<Preview> {
  requireThat(Array.isArray(selections) && selections.length > 0, '解析するファイルを1件以上選択してください。');
  const { included } = await listTree(root, repoId, commit, rules, documentFolders);
  const files = new Map(included.map((file) => [file.path, file]));
  const unique = new Set<string>();
  const sources: SelectedSource[] = [];
  let bytes = 0;
  for (const rawSelection of selections as unknown[]) {
    const selection = fields(rawSelection);
    const file = typeof selection.path === 'string' ? files.get(selection.path) : undefined;
    if (!file && typeof selection.path === 'string') requireIncludedSources([{ path: selection.path }], rules);
    requireThat(file && !unique.has(file.path), '解析できるファイルを重複なく選択してください。');
    unique.add(file.path);
    let data: ExtractedSource;
    try {
      data = await readSource(root, repoId, file);
    } catch (error) {
      if (error instanceof Problem) throw new Problem(error.status, `「${file.path}」を読み取れません。 ${error.message}`);
      throw error;
    }
    const start = selection.start ?? 1;
    const end = selection.end ?? data.values.length;
    requireThat(typeof start === 'number' && typeof end === 'number' &&
      Number.isInteger(start) && Number.isInteger(end) && start >= 1 && end >= start && end <= data.values.length,
      `${file.path} の範囲は1〜${data.values.length}で指定してください。`);
    const values = data.values.slice(start - 1, end);
    bytes += Buffer.byteLength(values.join(data.unit === 'page' ? '\f' : '\n'));
    sources.push({ id: `S${sources.length + 1}`, path: data.path, kind: data.kind, unit: data.unit,
      start, end, total: data.values.length, values, digest: data.digest });
  }
  return { sources, bytes };
}
