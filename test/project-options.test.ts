import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../server/store.js';
import { saveFile, collectInputs } from '../server/project-sources.js';
import { generateRepositoryAnalysis, previewCache } from '../server/repository-analysis.js';
import { defaultAnalysisSettings, defaultOptions } from '../shared/contracts.js';
import { readOptions } from '../server/quest-options.js';

test('replacement preserves source identity, history and isolation', async t => {
  const store = new Store(':memory:');
  t.after(()=>store.db.close());
  const project = store.saveProject({name:'A'}).id;
  const other = store.saveProject({name:'B'}).id;
  await saveFile(store,project,'spec.md',Buffer.from('old'));
  const old = store.uploads(project)[0];
  const snapshot = await collectInputs(store,'',project,[old],'test');
  await assert.rejects(saveFile(store,other,'spec.md',Buffer.from('bad'),old.id,old.version));
  await saveFile(store,project,'spec.md',Buffer.from('new'),old.id,old.version);
  assert.equal(store.uploads(project)[0].id,old.id);
  assert.equal(store.upload(project,old.id).values[0],'new');
  assert.equal(snapshot.sources[0].values[0],'old');
  await assert.rejects(collectInputs(store,'',project,[old],'test'));
  assert.equal(store.db.prepare('select digest from upload_versions').get()?.digest,old.version);
});

test('map cache rebinds citations on selection change, invalidates changed content and respects refresh', async t=>{
  const store = new Store(':memory:');
  t.after(()=>store.db.close());
  const project=store.saveProject({name:'A'}).id;
  for(const name of ['one','two']) await saveFile(store,project,name+'.md',Buffer.from(name));
  const cacheData = new Map<string,unknown>();
  const cache={read:(key:string)=>cacheData.get(key),write:(key:string,data:unknown)=>cacheData.set(key,data)};
  let maps=0;
  async function run(onlySecond=false,refresh=false) {
    const inputs=store.uploads(project).slice(onlySecond ? 1 : 0);
    const {sources,coverage}=await collectInputs(store,'',project,inputs,'test');
    coverage.options=readOptions({...defaultOptions,count:10,level:'上級',angles:['境界値'],refresh});
    const preview = previewCache(sources, defaultAnalysisSettings, key => cacheData.has(key));
    const result=await generateRepositoryAnalysis(sources,defaultAnalysisSettings,async (_schema,prompt,raw)=>{
      const data=raw as {passages?:{text:string;id:string}[];observations:{title:string;evidenceIds:string[]}[];findings?:unknown[]};
      if(data.passages){
        maps++;
        const p=data.passages[0];
        return {observations:[{title:p.text,detail:'条件',kind:'Documented',evidenceIds:[p.id]}]};
      }
      assert.match(prompt,/上級/);
      assert.match(prompt,/境界値/);
      if(onlySecond) assert.ok(!JSON.stringify(data).includes('one.md'));
      if(data.findings) return {findingIds:['a'],questions:Array.from({length:10},(_,index)=>({index,scope:'external',supported:true}))};
      assert.match(prompt,/最大10問/);
      assert.equal(data.observations.length,inputs.length);
      return {findings:[{...data.observations.at(-1),id:'a'}],questions:Array.from({length:10},(_,i)=>({
        analysisId:'a',prompt:'条件'+i,choices:['a','b','c','d'],correctIndex:0,explanation:'説明'}))};
    },coverage,cache);
    assert.equal(result.questions.length,10);
    assert.equal(result.questions[0].evidence[0].path,'two.md');
    assert.deepEqual(coverage.cache, refresh
      ? { reused: 0, analyzed: preview.analyzed + preview.reused }
      : { reused: preview.reused, analyzed: preview.analyzed });
    assert.equal(preview.files, inputs.length);
    assert.equal(preview.missing, preview.analyzed);
    return coverage.cache;
  }
  assert.deepEqual(await run(),{reused:0,analyzed:2});
  assert.deepEqual(await run(true),{reused:1,analyzed:0});
  assert.deepEqual(await run(true,true),{reused:0,analyzed:1});
  const old=store.uploads(project)[0];
  await saveFile(store,project,old.name,Buffer.from('changed'),old.id,old.version);
  assert.deepEqual(await run(),{reused:1,analyzed:1});
  assert.equal(maps,4);
});

test('cache preview counts a partially cached file once across multiple batches', async t => {
  const store = new Store(':memory:');
  t.after(() => store.db.close());
  const project = store.saveProject({ name: 'preview' }).id;
  await saveFile(store, project, 'large.md', Buffer.from('0123456789'.repeat(9500)));
  const { sources } = await collectInputs(store, '', project, store.uploads(project), 'preview');
  let calls = 0;
  const result = previewCache(sources, defaultAnalysisSettings, () => ++calls === 1);
  assert.equal(result.reused, 1);
  assert.ok(result.analyzed > 0);
  assert.equal(result.files, 1);
  assert.equal(result.missing, 1);
});
