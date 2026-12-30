import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import { join, dirname, basename } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { makeApp } from '../server/index.js';
import { classify, extractSource, listTree, readSource, readDocumentFolders, collectRepositorySources } from '../server/git.js';
import { overviewSources, overviewPassages } from '../server/feature-overview.js';
import { run } from '../server/common.js';
import { Store } from '../server/store.js';
import { defaultProjectId } from '../shared/contracts.js';
import type { FeatureSourceScope, Preview, SourceTree, ProjectSource } from '../shared/contracts.js';
import { validateAnalysis } from '../server/analysis.js';

// Synthetic Shift_JIS fixture: bytes 90 dd 92 e8 are 設定 in CP932.
// Raw Git bytes, not a UTF-8 re-encoding of the decoded string.
const sjis = Buffer.concat([
  Buffer.from('<html><head><meta http-equiv="Content-Type" content="text/html; charset=Shift_JIS">\r\n<title>'),
  Buffer.from([0x90, 0xdd, 0x92, 0xe8]),
  Buffer.from('</title></head>\r\n<h1>'),
  Buffer.from([0x90, 0xdd, 0x92, 0xe8]),
  Buffer.from('</h1>\r\n<p>Open settings.</p><a href="001.htm">Settings</a>\r\n</html>'),
]);

test('HTML help classification and strict declared encodings preserve exact citation lines and digest', async () => {
  assert.equal(classify('htmlhelp/HTML/H0000010.HTM'), 'document');
  assert.equal(classify('web/index.html'), 'code');
  assert.equal(classify('reference/handbook/a.HTM', ['reference/handbook/']), 'document');
  assert.equal(classify('reference/handbookity/a.HTM', ['reference/handbook/']), 'code');
  assert.equal(classify('reference/handbook/.env.html', ['reference/handbook/']), null);
  assert.equal(classify('node_modules/docs/a.htm', ['node_modules/']), null);
  assert.deepEqual(readDocumentFolders(['reference/handbook', 'reference/handbook/']), ['reference/handbook/']);
  for (const invalid of ['../docs/', '/docs/', 'docs/*', 'docs//sub', 'docs/../sub'])
    assert.throws(() => readDocumentFolders([invalid]));
  const source = await extractSource({path: 'htmlhelp/001.HTM', kind: 'document'}, sjis);
  assert.equal(source.values[1], '<title>設定</title></head>');
  assert.equal(source.values[2], '<h1>設定</h1>');
  assert.equal(source.digest, createHash('sha256').update(sjis).digest('hex'));
  assert.equal(source.unit, 'line');
  await assert.rejects(extractSource({path: 'docs/bad.htm', kind: 'document'}, Buffer.from('<meta charset="unknown">text')), /文字コード/);
  await assert.rejects(extractSource({path: 'docs/bad.htm', kind: 'document'},
    Buffer.concat([Buffer.from('<meta charset="shift_jis">'), Buffer.from([0x82])])), /抽出/);
  const utf8 = await extractSource({path: 'docs/utf8.htm', kind: 'document'}, Buffer.from('<h1>日本語</h1>'));
  assert.equal(utf8.values[0], '<h1>日本語</h1>');
});

test('HTTP source settings, tree, preview, feature scope and full collection agree; exclusions win', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'specquest-documents-'));
  const { app, store } = makeApp({ dataDir: root });
  const id = 'doc-fixture';
  const work = join(root, 'git', id);
  await mkdir(work, {recursive:true});
  const files: Record<string, string | Buffer> = {
    'htmlhelp/HTML/000.htm': '<html><p>plain text</p></html>',
    'htmlhelp/HTML/001.HTM': sjis,
    'htmlhelp/HTML/002.htm': '<meta charset="unknown">bad',
    'reference/handbook/guide.html': '<h1>操作説明</h1>\n<p>設定を開きます。</p>',
    'reference/handbook/.env.html': 'SECRET_NOT_FOR_ANALYSIS',
    'test/docs/guide.html': '<h1>Test fixture</h1>',
    'src/custom.js': 'export const custom = true;',
    'src/main.js': 'const menu = { label: "Settings" };',
    'web/index.html': '<h1>Settings</h1>',
  };
  for (const [path, value] of Object.entries(files)) {
    await mkdir(dirname(join(work,path)),{recursive:true});
    await writeFile(join(work,path),value);
  }
  await symlink('guide.html',join(work,'reference/handbook/linked.html'));
  const git = (args: string[]) => run('git',['-c','user.name=SpecQuest Test','-c','user.email=test@example.invalid',...args],{cwd:work});
  await git(['init','-b','main']);
  await git(['add','.']);
  await git(['commit','-m','fixture']);
  const version = (await git(['rev-parse','HEAD'])).toString().trim();
  await git(['update-ref','refs/remotes/origin/main',version]);
  store.saveRepository({ id, url: 'https://example.invalid/fixture.git' }, 'main', defaultProjectId);
  const other = store.saveProject({name:'別プロジェクト'});
  const server=app.listen(0,'127.0.0.1');
  t.after(async()=>{ server.close(); store.db.close(); await rm(root,{recursive:true,force:true}); });
  await once(server,'listening');
  const address=server.address(); assert.ok(address && typeof address==='object');
  const base='http://127.0.0.1:'+address.port+'/api';
  async function request<T>(path:string,body?:object,method='PUT',status=200):Promise<T> {
    const res=await fetch(base+path,body?{method,headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{});
    assert.equal(res.status,status,await res.clone().text());
    return res.json() as Promise<T>;
  }
  const settings='/projects/default/source-exclusions';
  const treePath='/repositories/'+id+'/tree?commit='+version;
  assert.equal((await request<SourceTree>(treePath)).included.find(f=>f.path==='reference/handbook/guide.html')?.kind,'code');
  await request(settings,{rules:[],documentFolders:['reference/handbook']});
  await request(settings,{rules:['src/'],documentFolders:['../']},'PUT',400);
  assert.deepEqual(await request(settings),{rules:[],documentFolders:['reference/handbook/'],featurePaths:[]});
  assert.deepEqual(store.documentFolders(other.id),[]);
  const tree=await request<SourceTree>(treePath);
  assert.equal(tree.included.find(f=>f.path==='reference/handbook/guide.html')?.kind,'document');
  assert.ok(tree.omitted.some(f=>f.path.endsWith('.env.html')&&f.reason.includes('機密')));
  assert.ok(tree.omitted.some(f=>f.path.endsWith('linked.html')&&f.reason.includes('シンボリック')));
  const preview=await request<Preview>('/repositories/'+id+'/preview',{commit:version,selections:[{path:'htmlhelp/HTML/001.HTM'}]},'POST');
  assert.equal(preview.sources[0].values[2],'<h1>設定</h1>');
  await request(settings,{rules:[],featurePaths:['src/custom.js','reference/handbook/.env.html']});
  const scope=await request<FeatureSourceScope[]>('/features/scope');
  assert.ok(scope[0].selected.some(f=>f.path==='htmlhelp/HTML/001.HTM'&&f.kind==='document'));
  assert.ok(scope[0].selected.some(f=>f.kind==='code'));
  assert.ok(scope[0].selected.some(f=>f.path==='src/custom.js'));
  assert.ok(!scope[0].selected.some(f=>f.path.endsWith('.env.html')));
  assert.ok(scope[0].omitted.some(f=>f.path==='htmlhelp/HTML/002.htm'&&f.reason.includes('文字コード')));
  assert.ok(scope[0].omitted.some(f=>f.path==='test/docs/guide.html'&&f.reason==='テストコード'));
  const collected=await collectRepositorySources(join(root,'git'),id,version,[],undefined,store.documentFolders(defaultProjectId));
  assert.ok(collected.sources.some(s=>s.path==='reference/handbook/guide.html'&&s.kind==='document'));
  assert.ok(collected.coverage.unreadable.some(s=>s.path==='htmlhelp/HTML/002.htm'));
  await request(settings,{rules:['reference/handbook/']}); // Legacy callers preserve folder configuration.
  assert.deepEqual(store.documentFolders(defaultProjectId),['reference/handbook/']);
  assert.ok(!(await request<SourceTree>(treePath)).included.some(f=>f.path.startsWith('reference/handbook/')));
  const updated=await request<FeatureSourceScope[]>('/features/scope');
  assert.ok(updated[0].omitted.some(f=>f.path==='reference/handbook/guide.html'&&f.reason.includes('除外設定')));
});

const ffftp = process.env.SPECQUEST_FFFTP_GIT_CACHE;
test('FFFTP pinned Git cache: real help crosses classification, decoding, feature evidence and citation validation',
  {skip: !ffftp}, async (t) => {
  const root=dirname(ffftp!);
  const id=basename(ffftp!);
  const version='c0347d1d6cdeccc4a58d7b0600488a456bacb4d3';
  const input: ProjectSource={id,kind:'git',name:'ffftp/ffftp',version};
  const store=new Store(':memory:');
  t.after(()=>store.db.close());
  const tree=await listTree(root,id,version,[]);
  const docs=tree.included.filter(f=>/^htmlhelp\/HTML\/.*\.HTM$/i.test(f.path)&&f.kind==='document');
  assert.equal(docs.length,62);
  const collected=await collectRepositorySources(root,id,version,store.sourceExclusions(defaultProjectId));
  const decodedHelp=collected.sources.filter(s=>/^htmlhelp\/HTML\/.*\.HTM$/i.test(s.path)&&s.kind==='document');
  assert.equal(decodedHelp.length,62);
  assert.ok(decodedHelp.every(s=>!s.values.join('').includes('\uFFFD')));
  const original=await readSource(root,id,docs.find(f=>f.path.endsWith('H0000010.HTM'))!);
  assert.ok(original.values.some(line=>line.includes('アップロード')));
  assert.ok(!original.values.join('').includes('\uFFFD'));
  const {sources,scope}=await overviewSources(store,root,defaultProjectId,[input],new AbortController().signal);
  assert.ok(sources.length<=8);
  assert.ok(sources.some(s=>s.kind==='code'));
  const passage=overviewPassages(sources).find(p=>p.source.kind==='document'&&p.source.path.startsWith('htmlhelp/HTML/')&&/<TITLE>/i.test(p.text));
  assert.ok(passage);
  assert.ok(scope[0].selected.some(f=>f.path===passage.source.path&&f.kind==='document'));
  // Assert the real excerpt is citeable without calling or simulating a live model.
  const validated=validateAnalysis({findings:[{id:'F1',kind:'Documented',title:'文書の見出し',detail:'見出しの記載',
    evidence:[{sourceId:passage.source.id,start:passage.start,end:passage.end,quote:passage.text}]}],questions:[]}, sources);
  assert.equal(validated.findings[0].evidence[0].kind,'document');
  assert.equal(validated.findings[0].evidence[0].input?.version,version);
});
