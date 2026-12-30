import type { AnalysisCoverage, ProjectSource, SelectedSource } from '../shared/contracts.js';
import { fields, requireThat, cleaned } from './common.js';
import { classify, collectRepositorySources, extractSource, listBranches, requireIncludedSources } from './git.js';
import type { Store } from './store.js';

export async function saveFile(store: Store, project: string, filename: unknown, buffer: unknown, replace?: unknown, version?: unknown) {
  const path = cleaned(filename, 255);
  requireThat(path && !/[\\/\u0000-\u001f]/.test(path), 'ファイル名を確認してください。');
  requireThat(Buffer.isBuffer(buffer) && buffer.length > 0, '空のファイルは登録できません。');
  const kind = classify(path.replace(/\.(xlsx|csv|html?)$/i, '.txt'));
  requireThat(kind, '対応していない形式、または対象外のファイルです。', 422);
  const source = await extractSource({ path, kind }, buffer);
  const file = { ...source, id: '', start: 1, end: source.values.length, total: source.values.length };
  if (replace === undefined) store.saveUpload(project, file);
  else store.replaceUpload(project, cleaned(replace,100), version, file);
}

export async function projectSources(store: Store, root: string, project: string): Promise<ProjectSource[]> {
  const repos = await Promise.all(store.repositories(project).map(async repo => {
    const branches = await listBranches(root, repo.id).catch(() => []);
    const version = branches.find(b => b.name === repo.defaultBranch)?.commit ?? '';
    return { id: repo.id, kind: 'git' as const, name: repo.url.replace(/^https:\/\//, '').replace(/\.git$/, ''),
      branch: repo.defaultBranch, version };
  }));
  return [...repos, ...store.uploads(project).filter(file => !store.archived(project,file.id))];
}

export async function collectInputs(store: Store, root: string, project: string, raw: unknown, title: string) {
  requireThat(Array.isArray(raw) && raw.length, '情報源を1件以上選択してください。');
  const available = new Map((await projectSources(store, root, project)).map(i => [i.id, i]));
  const inputs = await Promise.all(raw.map(async value => {
    const { id, version } = fields(value);
    const input = typeof id === 'string' && available.get(id);
    requireThat(input, '情報源が見つからないか、重複しています。', 404);
    available.delete(input.id);
    const { branch, pin } = fields(value);
    if (input.kind === 'git' && branch !== undefined) {
      const head = branch === input.branch && input.version ? {name:input.branch,commit:input.version}
        : (await listBranches(root,input.id)).find(b => b.name === branch);
      requireThat(head, 'ブランチが見つかりません。選び直してください。',409);
      input.branch = head.name;
      input.version = head.commit;
      if (pin) {
        requireThat(typeof pin === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(pin), 'コミットSHAを確認してください。');
        input.version = input.pin = pin;
      }
    }
    requireThat(input.version && version === input.version, '情報源が変更されました。画面を再読み込みしてください。', 409);
    return input;
  }));
  const rules = store.sourceExclusions(project);
  const sources: SelectedSource[] = [];
  const coverage: AnalysisCoverage = { title, inputs, files: 0, testFiles: 0, excludedFiles: 0, unreadable: [] };
  for (const input of inputs) {
    const append = (source: SelectedSource) => sources.push({ ...source, id: 'S' + (sources.length + 1), input });
    if (input.kind === 'file') {
      append(store.upload(project, input.id));
    } else {
      const repo = await collectRepositorySources(root, input.id, input.version, rules, undefined, store.documentFolders(project));
      repo.sources.forEach(append);
      coverage.testFiles += repo.coverage.testFiles;
      coverage.excludedFiles += repo.coverage.excludedFiles;
      coverage.unreadable.push(...repo.coverage.unreadable.map(item => ({ ...item, path: input.name + '/' + item.path })));
    }
  }
  requireIncludedSources(sources, rules);
  coverage.files = sources.length;
  return { sources, coverage };
}
