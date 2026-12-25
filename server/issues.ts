import { createHash } from 'node:crypto';
import { cleaned, fields, includes, missing, Problem, requireThat } from './common.js';
import { issueProviders } from '../shared/contracts.js';
import type { Discovery, DiscoveryIssues, IssueConnection, IssueLink, IssueSettings, Repository } from '../shared/contracts.js';
import type { Store } from './store.js';

const apiPaths = { github: '/api/v3', gitlab: '/api/v4', gitea: '/api/v1' };
const tokenName = /^SPECQUEST_ISSUE_TOKEN_[A-Z0-9_]{1,80}$/;
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const marker = (id: string) => '<!-- specquest-issue:' + id + ' -->';

interface Publication {
  id: string;
  discoveryId: string;
  connectionId: string;
  payloadHash: string;
  targetNumber: number | null;
  number: number | null;
  url: string | null;
  abandoned: number;
}

function settings(connection: IssueConnection | null): IssueSettings {
  return { connection, tokenAvailable: Boolean(connection && process.env[connection.tokenEnv]?.trim()) };
}

function readConnection(repo: Repository, raw: unknown): IssueConnection | null {
  const { provider, apiBase, tokenEnv } = fields(raw);
  if (provider === null) return null;
  requireThat(includes(issueProviders, provider), 'Issueサービスを選択してください。');
  requireThat(typeof tokenEnv === 'string' && tokenName.test(tokenEnv), '投稿用キーの環境変数名を確認してください。');
  const origin = new URL(repo.url);
  const onGitHub = origin.origin === 'https://github.com' && provider === 'github';
  const value = cleaned(apiBase ?? '', 1000);
  const base = URL.parse(value || (onGitHub ? 'https://api.github.com' : origin.origin + apiPaths[provider]));
  requireThat(base?.protocol === 'https:' && !base.username && !base.password && !base.search && !base.hash,
    'Issue APIの接続先には認証情報、クエリ、フラグメントを含まないHTTPS URLを指定してください。');
  requireThat(base.origin === origin.origin || (onGitHub && base.origin === 'https://api.github.com'),
    'Issue APIのホストは登録リポジトリに対応するホストを指定してください。');
  const basePath = base.pathname.replace(/\/$/, '');
  const suffix = apiPaths[provider];
  const prefix = basePath.endsWith(suffix) ? basePath.slice(0, -suffix.length) : '';
  let projectPath: string;
  try {
    const path = prefix && origin.pathname.startsWith(prefix + '/') ? origin.pathname.slice(prefix.length) : origin.pathname;
    projectPath = decodeURIComponent(path).replace(/^\/+|\/+$/g, '').replace(/\.git$/, '');
  } catch {
    throw new Problem(400, 'リポジトリのパスを確認してください。');
  }
  const segments = projectPath.split('/');
  requireThat(segments.length >= 2 && (provider === 'gitlab' || segments.length === 2) &&
    segments.every((part) => /^[A-Za-z0-9_.-]+$/.test(part) && part !== '.' && part !== '..'),
  'Issue投稿に使うリポジトリのパスを確認してください。');
  return { provider, apiBase: base.origin + basePath, projectPath, tokenEnv };
}

function destinationId({ provider, apiBase, projectPath }: IssueConnection) {
  return hash({ provider, apiBase, projectPath });
}

class RemoteIssueError extends Problem {
  constructor(message: string, readonly definitive: boolean) {
    super(definitive ? 422 : 502, message);
  }
}

class IssueApi {
  private readonly root: string;
  private readonly headers: Record<string, string>;
  private readonly gitlab: boolean;

  constructor(private readonly repo: Repository, private readonly connection: IssueConnection,
    private readonly request: typeof fetch) {
    const token = process.env[connection.tokenEnv]?.trim();
    requireThat(token && !/[\r\n]/.test(token), 'このリポジトリのIssue投稿用キーを設定してください。', 409);
    this.gitlab = connection.provider === 'gitlab';
    const project = this.gitlab ? encodeURIComponent(connection.projectPath)
      : connection.projectPath.split('/').map(encodeURIComponent).join('/');
    this.root = connection.apiBase + (this.gitlab ? '/projects/' : '/repos/') + project + '/issues';
    this.headers = { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': 'SpecQuest' };
    if (this.gitlab) this.headers['PRIVATE-TOKEN'] = token;
    else this.headers.Authorization = (connection.provider === 'github' ? 'Bearer ' : 'token ') + token;
  }

  private async call(path: string, payload?: object): Promise<unknown> {
    try {
      const response = await this.request(this.root + path, {
        method: payload ? 'POST' : 'GET', headers: this.headers, redirect: 'error',
        signal: AbortSignal.timeout(15000), body: payload ? JSON.stringify(payload) : undefined,
      });
      if (!response.ok) {
        const definitive = [400, 401, 403, 404, 405, 410, 422, 429].includes(response.status);
        throw new RemoteIssueError('Issue APIがHTTP ' + response.status + 'を返しました。接続先・キー・書き込み権限を確認してください。', definitive);
      }
      return await response.json();
    } catch (error) {
      if (error instanceof RemoteIssueError) throw error;
      throw new RemoteIssueError('Issue APIの応答を確認できませんでした。', !payload);
    }
  }

  private link(raw: unknown): IssueLink | null {
    const row = fields(raw);
    const number = this.gitlab ? row.iid : row.number;
    const link = this.gitlab ? row.web_url : row.html_url;
    const url = typeof link === 'string' ? URL.parse(link) : null;
    if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 1 || row.pull_request ||
      !url || url.origin !== new URL(this.repo.url).origin || url.username || url.password) return null;
    return { number, url: url.href };
  }

  private notes(number: number) {
    return '/' + number + (this.gitlab ? '/notes' : '/comments');
  }

  async publish(target: number | null, title: string, body: string): Promise<IssueLink> {
    if (target === null) {
      const link = this.link(await this.call('', this.gitlab ? { title, description: body } : { title, body }));
      if (!link) throw new RemoteIssueError('作成したIssueのURLを確認できませんでした。', false);
      return link;
    }
    let link: IssueLink | null;
    try {
      link = this.link(await this.call('/' + target));
    } catch (error) {
      if (error instanceof RemoteIssueError) throw new RemoteIssueError(error.message, true);
      throw error;
    }
    if (!link || link.number !== target) throw new RemoteIssueError('指定した番号のIssueを確認できませんでした。', true);
    await this.call(this.notes(target), { body });
    return link;
  }

  async findPost(post: Publication): Promise<IssueLink | null> {
    const path = post.targetNumber === null ? '' : this.notes(post.targetNumber);
    const size = this.connection.provider === 'gitea' ? 'limit' : 'per_page';
    const state = post.targetNumber === null ? '&state=all' : '';
    for (let page = 1; page <= 10; page += 1) {
      const rows = await this.call(path + '?' + size + '=50&page=' + page + state);
      requireThat(Array.isArray(rows), 'Issueの投稿結果を確認できませんでした。', 502);
      const row = rows.find((entry) => {
        const { body, description } = fields(entry);
        const content = this.gitlab && post.targetNumber === null ? description : body;
        return typeof content === 'string' && content.includes(marker(post.id));
      });
      if (row) {
        const link = this.link(post.targetNumber === null ? row : await this.call('/' + post.targetNumber));
        requireThat(link, '投稿されたIssueのURLを確認できませんでした。', 502);
        return link;
      }
      if (rows.length < 50) break;
    }
    return null;
  }
}

export class Issues {
  private readonly active = new Set<string>();

  constructor(private readonly store: Store, private readonly request: typeof fetch = fetch) {}

  repositorySettings(repo: Repository) {
    return settings(this.store.issueConnection(repo.id));
  }

  configure(repo: Repository, input: unknown) {
    const connection = readConnection(repo, input);
    this.store.saveIssueConnection(repo.id, connection);
    return settings(connection);
  }

  private context(item: Discovery, projectId: string, target?: unknown) {
    const cited = new Set(item.question.evidence.map(e => e.input?.id));
    const targets = item.origin.kind === 'project' ? this.store.repositories(projectId)
      .sort((a,b) => Number(cited.has(b.id)) - Number(cited.has(a.id))) : undefined;
    const preferred = String(this.store.db.prepare('SELECT repo FROM issue_defaults WHERE project=?').get(projectId)?.repo ?? '');
    let repository = item.origin.kind === 'git' && !this.store.archived(projectId,item.origin.repoId)
      ? this.store.repository(item.origin.repoId, projectId) : null;
    if (targets) {
      if (target !== undefined) {
        repository = targets.find(r=>r.id === target) ?? null;
        requireThat(repository,'プロジェクトの投稿先を確認してください。',404);
      } else {
        const previous = this.last(item.id,false) ?? this.last(item.id,true);
        repository = targets.find(r=>{
          const connection = this.store.issueConnection(r.id);
          return previous && connection && previous.connectionId === destinationId(connection);
        }) ?? targets.find(r=>r.id === preferred) ?? targets.find(r=>cited.has(r.id)) ?? null;
      }
    }
    const configuration = repository ? this.repositorySettings(repository) : settings(null);
    const connectionId = configuration.connection ? destinationId(configuration.connection) : null;
    return { repository, settings: configuration, connectionId, targets, preferred };
  }

  private last(id: string, published: boolean) {
    const where = published ? 'url IS NOT NULL' : 'url IS NULL AND abandoned = 0';
    return this.store.db.prepare('SELECT * FROM issue_publications WHERE discoveryId = ? AND ' + where +
      ' ORDER BY rowid DESC LIMIT 1').get(id) as Publication | undefined;
  }

  private published(id: string, destination: string | null) {
    return this.store.db.prepare('SELECT * FROM issue_publications WHERE discoveryId=? AND connectionId=? AND url IS NOT NULL ORDER BY rowid DESC LIMIT 1')
      .get(id,destination) as Publication | undefined;
  }

  status(item: Discovery, projectId: string, target?: unknown): DiscoveryIssues {
    const context = this.context(item, projectId, target);
    const last = this.published(item.id,context.connectionId) ?? this.last(item.id, true);
    return { ...context, link: last?.url && last.number ? { url: last.url, number: last.number } : null,
      linkedToCurrentConnection: Boolean(last && last.connectionId === context.connectionId),
      pending: Boolean(this.last(item.id, false)) };
  }

  private complete(id: string, link: IssueLink) {
    this.store.db.prepare('UPDATE issue_publications SET number = ?, url = ? WHERE id = ?').run(link.number, link.url, id);
  }

  async post(item: Discovery, projectId: string, raw: unknown) {
    const input = fields(raw);
    const { requestId, issueNumber } = input;
    requireThat(typeof requestId === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(requestId),
      '投稿リクエストを確認してください。');
    requireThat(issueNumber === null || (typeof issueNumber === 'number' && Number.isSafeInteger(issueNumber) && issueNumber > 0),
      'Issue番号を確認してください。');
    const title = issueNumber === null ? cleaned(input.title, 200) : '';
    const body = cleaned(input.body, 12000);
    requireThat(body && (issueNumber !== null || (title && !/[\r\n]/.test(title))), 'Issueのタイトルと本文を確認してください。');
    if (item.origin.kind === 'project') requireThat(typeof input.target === 'string', '投稿先を選択してください。');
    const context = this.context(item, projectId,input.target);
    const { repository, settings: { connection }, connectionId } = context;
    requireThat(repository && connection && connectionId, 'リポジトリのIssue接続を設定してください。', 409);
    requireThat(input.connectionId === connectionId, 'Issueの接続先が変更されました。画面を開き直してください。', 409);
    const payloadHash = hash({ issueNumber, title, body });
    const prior = this.store.db.prepare('SELECT * FROM issue_publications WHERE id = ?').get(requestId) as Publication | undefined;
    if (prior) {
      requireThat(prior.discoveryId === item.id && prior.connectionId === connectionId && prior.payloadHash === payloadHash,
        '投稿リクエストが一致しません。', 409);
      if (prior.url) return this.status(item, projectId,input.target);
      throw new Problem(409, 'この投稿は処理済みか確認待ちです。画面で投稿結果を確認してください。');
    }
    requireThat(!this.last(item.id, false), '前回の投稿結果を確認してください。', 409);
    requireThat(issueNumber !== null || !this.published(item.id,connectionId),
      'この発見事項は連携済みです。既存Issueへの追記を選択してください。', 409);
    const api = new IssueApi(repository, connection, this.request);
    this.store.db.prepare(`INSERT INTO issue_publications (id, discoveryId, connectionId, payloadHash, targetNumber)
      VALUES (?, ?, ?, ?, ?)`).run(requestId, item.id, connectionId, payloadHash, issueNumber);
    this.active.add(item.id);
    try {
      const link = await api.publish(issueNumber, title, body + '\n\n' + marker(requestId));
      this.complete(requestId, link);
      return this.status(item, projectId,input.target);
    } catch (error) {
      if (error instanceof RemoteIssueError && error.definitive) {
        this.store.db.prepare('DELETE FROM issue_publications WHERE id = ?').run(requestId);
      }
      throw error;
    } finally {
      this.active.delete(item.id);
    }
  }

  async reconcile(item: Discovery, projectId: string, raw: unknown) {
    const target = fields(raw).target;
    const post = this.last(item.id, false);
    if (!post) return this.status(item, projectId,target);
    requireThat(!this.active.has(item.id), 'Issueの投稿処理中です。少し待ってから確認してください。', 409);
    const { repository, settings: { connection }, connectionId } = this.context(item, projectId,target);
    if (!repository || !connection || connectionId !== post.connectionId) throw missing('投稿時のIssue接続を設定し直してください。');
    const api = new IssueApi(repository, connection, this.request);
    this.active.add(item.id);
    try {
      const link = await api.findPost(post);
      if (link) this.complete(post.id, link);
      else if (fields(raw).discard === true) this.store.db.prepare('UPDATE issue_publications SET abandoned = 1 WHERE id = ?').run(post.id);
      return this.status(item, projectId,target);
    } finally {
      this.active.delete(item.id);
    }
  }
}
