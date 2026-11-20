import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {transform} from 'esbuild';
import ts from 'typescript';

// Exercise the actual registration method with event buses and a deterministic
// clock. No reimplementation of the dependency filter is used by these tests.
const source = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
const ast = ts.createSourceFile('main.ts', source, ts.ScriptTarget.Latest, true);
const cls = ast.statements.find(s => ts.isClassDeclaration(s) && s.name?.text === 'KanbanPlugin');
const method = cls.members.find(m => m.name?.getText(ast) === 'registerEvents');
const js = await transform(`return class Plugin { ${method.getText(ast)} };`, {loader:'ts', format:'cjs'});

class TFile { constructor(path) { this.path = path; this.name = path.split('/').at(-1); this.basename = this.name.replace(/\.[^.]+$/, ''); } }
class TFolder { constructor(path) { this.path = path; } }
class Bus {
  callbacks = new Map();
  on(name, fn) { const list = this.callbacks.get(name) || []; list.push(fn); this.callbacks.set(name, list); return {bus:this, name, fn}; }
  offref({name, fn}) { this.callbacks.set(name, this.callbacks.get(name).filter(f => f !== fn)); }
  trigger(name, ...args) { for (const fn of this.callbacks.get(name) || []) fn(...args); }
}

function harness({a='[[target-a]]', b='[[target-b]]', dataview=false, metadataKeys=[]} = {}) {
  const vault = new Bus(), metadataCache = new Bus(), workspace = new Bus();
  const timers = new Set(), cleanups = [], renames = [];
  const debounce = fn => { const pending = (...args) => { pending.args=args; timers.add(pending); }; pending.run=()=>fn(...pending.args); pending.cancel=()=>timers.delete(pending); return pending; };
  workspace.registerHoverLinkSource=()=>{};
  workspace.getLeavesOfType=()=>[{view:{handleRename:(...args)=>renames.push(args)}}];
  metadataCache.getFileCache=()=>({links:[]});
  metadataCache.resolvedLinks={};
  const app = {vault, metadataCache, workspace, plugins:{enabledPlugins:new Set(dataview?['dataview']:[])}};
  const Plugin = new Function('app','debounce','TFile','TFolder','kanbanViewType','frontmatterKey',js.code)(app,debounce,TFile,TFolder,'kanban','kanban-plugin');
  const plugin = new Plugin();
  plugin.app=app;
  plugin.register=fn=>cleanups.push(fn);
  plugin.registerEvent=ref=>cleanups.push(()=>ref.bus.offref(ref));
  function manager(path,data) {
    const file = new TFile(path), view={data};
    return {file, viewSet:new Set([view]), getAView:()=>view, calls:0, forced:0,
      getSetting:()=>metadataKeys, hasError:()=>false, onFileMetadataChange(){this.calls++;}, forceRefresh(){this.forced++;}};
  }
  const A=manager('boards/A.md',a), B=manager('boards/B.md',b);
  plugin.stateManagers=new Map([[A.file,A],[B.file,B]]);
  plugin.registerEvents();
  return {plugin, app, A, B, renames,
    file:path=>new TFile(path), folder:path=>new TFolder(path),
    flush(){const batch=[...timers];timers.clear();batch.forEach(job=>job.run());},
    unload(){cleanups.forEach(fn=>fn());}, counts:()=>[A.calls,B.calls]};
}

test('unrelated modify does not reparse open boards',()=>{
  const h=harness();h.app.vault.trigger('modify',h.file('notes/unrelated.md'));h.flush();assert.deepEqual(h.counts(),[0,0]);
});
test('modify updates only the linked board, including the second link in a card',()=>{
  const h=harness({a:'[[first]] and [[target-a#Heading|alias]]'});h.app.vault.trigger('modify',h.file('notes/target-a.md'));h.flush();assert.deepEqual(h.counts(),[1,0]);
});
test('metadata cache changed uses the same dependency filter',()=>{
  const h=harness();h.app.metadataCache.trigger('changed',h.file('notes/target-b.md'));h.flush();assert.deepEqual(h.counts(),[0,1]);
});
test('resolved SDK dependencies survive when the written target differs from the filename',()=>{
  const h=harness({a:'[[visible alias]]'});h.app.metadataCache.resolvedLinks[h.A.file.path]={'notes/canonical.md':1};h.app.vault.trigger('modify',h.file('notes/canonical.md'));h.flush();assert.deepEqual(h.counts(),[1,0]);
});
for (const [label,link,path] of [
  ['relative Markdown','[card](../notes/Target.md#heading)','notes/Target.md'],
  ['encoded Markdown','[card](../notes/My%20note.md#%D0%A0)','notes/My note.md'],
  ['escaped punctuation','[card](../notes/a\\(b\\).md)','notes/a(b).md'],
  ['wiki block ref','[[Target.md#^block|label]]','notes/Target.md'],
  ['malformed percent','[[100%note]]','notes/100%note.md'],
  ['unicode case','[[ЦЕЛЬ]]','notes/Цель.md'],
]) test(label+' link is refreshed',()=>{
  const h=harness({a:link,b:'[[another-file]]'});h.app.vault.trigger('modify',h.file(path));h.flush();assert.deepEqual(h.counts(),[1,0]);
});
test('same basenames use a conservative refresh for both possible targets',()=>{
  const h=harness({a:'[[left/Target]]',b:'[[right/Target]]'});h.app.vault.trigger('modify',h.file('left/Target.md'));h.flush();assert.deepEqual(h.counts(),[1,1]);
});
test('events for both board files in one debounce batch are retained',()=>{
  const h=harness({a:'[[B]]',b:'[[A]]'});h.app.vault.trigger('modify',h.A.file);h.app.vault.trigger('modify',h.B.file);h.flush();assert.deepEqual(h.counts(),[1,1]);
});
test('duplicate vault and metadata events yield one refresh per board',()=>{
  const h=harness();const file=h.file('notes/target-a.md');h.app.vault.trigger('modify',file);h.app.metadataCache.trigger('changed',file);h.flush();assert.deepEqual(h.counts(),[1,0]);
});
test('a board does not reparse its own modify event',()=>{
  const h=harness({a:'[[A]]',b:'[[A]]'});h.app.vault.trigger('modify',h.A.file);h.flush();assert.deepEqual(h.counts(),[0,1]);
});
for (const name of ['create','delete']) test(name+' uses full safe refresh for newly resolved or removed targets',()=>{
  const h=harness();h.app.vault.trigger(name,h.file('new/previously-missing.md'));h.flush();assert.deepEqual(h.counts(),[1,1]);
});
test('rename retains view notification and refreshes old/new target dependencies',()=>{
  const h=harness();h.app.vault.trigger('rename',h.file('new/new-name.md'),'old/old-name.md');h.flush();assert.deepEqual(h.renames,[['new/new-name.md','old/old-name.md']]);assert.deepEqual(h.counts(),[1,1]);
});
test('folder rename falls back to full refresh',()=>{
  const h=harness();h.app.vault.trigger('rename',h.folder('new'),'old');h.flush();assert.deepEqual(h.counts(),[1,1]);
});
for (const mode of ['cache missing','cache throws','source unavailable']) test(mode+' falls back to full refresh',()=>{
  const h=harness();
  if(mode==='cache missing')h.app.metadataCache.getFileCache=()=>null;
  if(mode==='cache throws')h.app.metadataCache.getFileCache=()=>{throw Error('unavailable');};
  if(mode==='source unavailable')for(const sm of [h.A,h.B])sm.getAView=()=>undefined;
  h.app.vault.trigger('modify',h.file('unrelated.md'));h.flush();assert.deepEqual(h.counts(),[1,1]);
});
test('live unsaved view data is consulted on each batch',()=>{
  const h=harness({a:'[[old]]'});h.A.getAView().data='[[new target]]';h.app.vault.trigger('modify',h.file('new target.md'));h.flush();assert.deepEqual(h.counts(),[1,0]);
});
test('literal percent-looking wiki names in unsaved data remain dependencies',()=>{
  const h=harness({a:'[[name%20literal]]'});h.app.vault.trigger('modify',h.file('name%20literal.md'));h.flush();assert.deepEqual(h.counts(),[1,0]);
});
for(const source of ['![[embedded note]]','[card](&#84;arget.md)','```query\nFROM other notes\n```','[[bad%E2%80]]']) test('uncertain source preserves full fallback: '+source,()=>{
  const h=harness({a:source,b:source});h.app.vault.trigger('modify',h.file('unrelated.md'));h.flush();assert.deepEqual(h.counts(),[1,1]);
});
test('Dataview incoming-link metadata preserves full refresh',()=>{
  const h=harness({dataview:true,metadataKeys:[{metadataKey:'file.inlinks'}]});h.app.vault.trigger('modify',h.file('unrelated.md'));h.flush();assert.deepEqual(h.counts(),[1,1]);
});
test('Dataview direct frontmatter fields allow skipping unrelated files',()=>{
  const h=harness({dataview:true,metadataKeys:[{metadataKey:'status'}]});h.app.vault.trigger('modify',h.file('unrelated.md'));h.flush();assert.deepEqual(h.counts(),[0,0]);
});
test('Dataview known update uses the dependency filter',()=>{
  const h=harness({dataview:true,metadataKeys:[{metadataKey:'status'}]});h.app.metadataCache.trigger('dataview:metadata-change','update',h.file('target-a.md'));h.flush();assert.deepEqual(h.counts(),[1,0]);
});
test('Dataview unavailable metadata configuration uses full refresh',()=>{
  const h=harness({dataview:true,metadataKeys:undefined});h.A.getSetting=()=>undefined;h.B.getSetting=()=>undefined;h.app.vault.trigger('modify',h.file('unrelated.md'));h.flush();assert.deepEqual(h.counts(),[1,1]);
});
test('Dataview custom inline-query prefixes keep full refresh',()=>{
  const h=harness({dataview:true,a:'`custom-prefix field`',b:'`custom-prefix field`'});h.app.vault.trigger('modify',h.file('unrelated.md'));h.flush();assert.deepEqual(h.counts(),[1,1]);
});
test('Dataview metadata event without a file safely refreshes all boards',()=>{
  const h=harness();h.app.metadataCache.trigger('dataview:metadata-change','update',undefined);h.flush();assert.deepEqual(h.counts(),[1,1]);
});
test('Dataview api-ready still forces every board to refresh',()=>{
  const h=harness();h.app.metadataCache.trigger('dataview:api-ready');assert.deepEqual([h.A.forced,h.B.forced],[1,1]);
});
test('unload cancels pending work and unregisters all handlers',()=>{
  const h=harness();h.app.vault.trigger('modify',h.file('target-a.md'));h.unload();h.flush();h.app.vault.trigger('modify',h.file('target-a.md'));h.flush();assert.deepEqual(h.counts(),[0,0]);
});
