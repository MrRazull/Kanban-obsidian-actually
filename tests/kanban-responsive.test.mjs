import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { build, transformSync } from 'esbuild';
import ts from 'typescript';

// Run production methods and effects with in-memory Obsidian, DOM and editor doubles.
// The TypeScript AST keeps these probes independent of line numbers. No real vault or window.
const read = path => readFileSync(new URL('../src/' + path, import.meta.url), 'utf8');
const parse = path => ts.createSourceFile(path, read(path), ts.ScriptTarget.Latest, true);
function methods(path, name, names) {
  const tree = parse(path);
  const cls = tree.statements.find(s => ts.isClassDeclaration(s) && s.name?.text === name);
  return names.map(key => cls.members.find(m => m.name?.getText(tree) === key).getText(tree)).join('\n');
}
function select(path, condition) {
  const tree = parse(path);
  function visit(node) {
    if (condition(node,tree)) return node;
    return ts.forEachChild(node,visit);
  }
  return visit(tree).getText(tree);
}
function compile(code, args={}) {
  const js=transformSync(code,{loader:'tsx',format:'cjs',target:'node20',jsxFactory:'jsx'}).code;
  return Function(...Object.keys(args),js)(...Object.values(args));
}
async function bundle(path) {
  const built=await build({entryPoints:['src/'+path],bundle:true,format:'esm',platform:'node',write:false,logLevel:'silent'});
  return import('data:text/javascript;base64,'+Buffer.from(built.outputFiles[0].text).toString('base64'));
}
const { CardIndex } = await bundle('features/cardIndex.ts');
const { analysisCards, withCurrentStatuses } = await bundle('features/boardAnalysis.ts');
const { locateCards, confirmLocatedCard } = await bundle('helpers/cardReveal.ts');
const { PromiseQueue, PromiseCapability } = await bundle('helpers/util.ts');
const { getBoardWriteQueueState } = await bundle('helpers/boardWriteQueue.ts');
const { meetingAnchorChange } = await bundle('components/BoardWorkspace/meetingAnchorChange.ts');
const card = (id, text='test') => ({id,data:{title:text,titleRaw:text,checkChar:'v',metadata:{tags:[]}}});
function fixture(cols=1, rows=1) {
  return {data:{settings:{},frontmatter:{'kanban-plugin':'board'}}, children:Array.from({length:cols},(_,i)=>({
    id:'lane'+i, data:{title:'Work'}, children:Array.from({length:rows},(_,j)=>card(i+'-'+j))
  }))};
}
const tick = () => new Promise(resolve=>setImmediate(resolve));

test('cold and warm search, read recovery, mixed old/new boards use one Tasks schema', async t => {
  const files=Array.from({length:10},(_,i)=>({path:'board'+i+'.md'}));
  let reads=0,parses=0,fail=false;
  const statusSettings={customStatuses:[]};
  const vault={
    getAbstractFileByPath:path=>files.find(file=>file.path===path),
    read:async file=>{reads++; if(fail&&file===files[0])throw Error('interrupted');return 'board';},
  };
  class StateManager {
    constructor(){parses++;this.state=fixture();}
    hasError(){return false;}
  }
  const Plugin=compile('return class Plugin {'+methods('main.ts','KanbanPlugin',['readIndexBoard'])+'}',{
    StateManager,getBoardWriteQueueState,hasFrontmatterKeyRaw:()=>true,frontmatterKey:'kanban-plugin'
  });
  const Runtime=compile('return class Runtime {'+methods('features/runtime.ts','KanbanRuntime',['cards','assertActive'])+'}',{
    analysisCards,withCurrentStatuses
  });
  const plugin=new Plugin();
  const rt=new Runtime();
  Object.assign(plugin,{app:{vault},runtime:rt});
  Object.assign(rt,{plugin,index:new CardIndex(),indexProblems:new Map(),boardFiles:()=>files,taskSettings:()=>statusSettings});
  assert.equal((await rt.cards()).filter(x=>x.status==='open').length,10);
  assert.deepEqual([reads,parses],[10,10]);
  statusSettings.customStatuses=[{symbol:'v',type:'DONE'}];
  assert.ok((await rt.cards()).every(x=>x.status==='done'));
  assert.deepEqual([reads,parses],[10,10]);
  rt.index.invalidate(files[0].path);
  assert.ok((await rt.cards()).every(x=>x.status==='done'));
  assert.deepEqual([reads,parses],[11,11]);
  statusSettings.customStatuses=[{symbol:'v',type:'CANCELLED'}];
  assert.ok((await rt.cards()).every(x=>x.status==='cancelled'));
  rt.taskSettings=()=>undefined;
  assert.ok((await rt.cards()).every(x=>x.status==='open'));
  fail=true;
  rt.index.invalidate(files[0].path);
  assert.equal((await rt.cards()).length,9);
  assert.equal(rt.indexProblems.size,1);
  fail=false;
  assert.equal((await rt.cards()).length,10);
  assert.deepEqual([reads,parses,rt.indexProblems.size],[13,12,0]);
  const emptyIndex = new CardIndex();
  await emptyIndex.refresh(['empty'],async()=>[]);
  await emptyIndex.refresh(['empty'],async()=>assert.fail('an empty board should be cached'));
  // An accepted writer must complete before taking a snapshot.
  const queue=getBoardWriteQueueState(vault,files[0]);
  let release;
  queue.tail=new Promise(resolve=>{release=resolve;});
  const pending=plugin.readIndexBoard(files[0],files[0].path);
  await tick();
  assert.equal(reads,13);
  release(); await pending;
  assert.equal(reads,14);
  let interruptedOnce=false;
  vault.read=async()=>{if(!interruptedOnce){interruptedOnce=true;queue.tail=Promise.resolve();}reads++;return 'board';};
  await plugin.readIndexBoard(files[0],files[0].path);
  assert.deepEqual([reads,parses],[16,14]);
  t.diagnostic('10 boards: cold 10 reads/10 parses, warm 0/0. DONE 0 open, mixed 0 open. Retried failed board: 10/10.');
});

test('metadata batches skip closed writers and still update a subscribed board', () => {
  class TFile {constructor(path){this.path=path;}}
  const handlers={};
  const bus={registerHoverLinkSource(){},on:(name,fn)=>{handlers[name]=fn;}};
  const app={vault:bus,metadataCache:bus,workspace:bus};
  const Plugin=compile('return class Plugin {register(){} registerEvent(){} '+methods('main.ts','KanbanPlugin',['registerEvents'])+'}',{
    app,TFile,TFolder:class{},kanbanIcon:'trello',kanbanViewType:'kanban',frontmatterKey:'kanban-plugin',debounce:fn=>fn,
  });
  const plugin=new Plugin();plugin.app=app;plugin.stateManagers=new Map();
  let calls=0;
  for(let i=0;i<10;i++){
    const file=new TFile('board'+i);
    plugin.stateManagers.set(file,{file,viewSet:new Set(),stateReceivers:[],getAView:()=>undefined,
      onFileMetadataChange(){calls++;},forceRefresh(){calls++;}});
  }
  plugin.registerEvents();
  handlers.modify(new TFile('other'));
  handlers['dataview:api-ready']();
  assert.equal(calls,0);
  plugin.stateManagers.values().next().value.stateReceivers.push(()=>{});
  handlers.modify(new TFile('other'));
  assert.equal(calls,1);
});

test('cross-board location rejects stale targets and verifies the user-selected duplicate without writing IDs', () => {
  const board=fixture();
  const target={board:'A',lane:'Work',text:'test',checkChar:'v'};
  const initial=JSON.stringify(board);
  const [picked]=locateCards(board,'A',target);
  assert.equal(confirmLocatedCard(board,'A',picked,1).itemId,'0-0');
  assert.equal(JSON.stringify(board),initial);
  assert.equal(locateCards(board,'B',target).length,0);
  assert.equal(locateCards(board,'A',{...target,text:'test\nother'}).length,0);
  board.children[0].children.push(card('duplicate'));
  assert.equal(confirmLocatedCard(board,'A',picked,1),null);
  const duplicates=locateCards(board,'A',target);
  assert.deepEqual(duplicates.map(d=>d.cardNumber),[1,2]);
  assert.equal(confirmLocatedCard(board,'A',duplicates[1],2).itemId,'duplicate');
  board.children[0].children.reverse();
  assert.equal(confirmLocatedCard(board,'A',duplicates[1],2),null);
  board.children[0].data.title='Moved';
  assert.equal(locateCards(board,'A',target).length,0);
});

test('empty selection performs no DOM queries and selection still tracks hidden cards', t=>{
  const effect=select('components/Kanban.tsx',(node,tree)=>ts.isArrowFunction(node)&&node.getText(tree).startsWith('() => {')&&
    node.getText(tree).includes('const nextHidden = countHiddenSelectedCardIds'));
  let count=3,queries=0;
  const selectedCardIds=new Set();
  const run=compile('return '+effect,{
    rootRef:{current:{querySelectorAll:()=>{queries++;return [{dataset:{itemId:'a'}}];}}},
    selectedCardIds,countHiddenSelectedCardIds:(ids,visible)=>[...ids].filter(id=>!visible.has(id)).length,
    setHiddenSelectedCount:updater=>{count=typeof updater==='function'?updater(count):updater;}
  });
  for(let i=0;i<6;i++)run();
  assert.deepEqual([queries,count],[0,0]);
  selectedCardIds.add('a').add('b');run();
  assert.deepEqual([queries,count],[1,1]);
  selectedCardIds.clear();run();assert.deepEqual([queries,count],[1,0]);
  t.diagnostic('Six committed search changes without selection: 0 scans.');
});

test('adding a meeting anchor keeps the CodeMirror caret, prior undo and redo mapped to the original edit', async () => {
  const { EditorState, Transaction } = await import('@codemirror/state');
  const { history, undo, redo, undoDepth } = await import('@codemirror/commands');
  const path = 'components/BoardWorkspace/BoardNoteLiveEditor.tsx';
  const assignment = select(path, (n,tree) => ts.isBinaryExpression(n) &&
    n.left.getText(tree) === 'syncEditor.current' && ts.isArrowFunction(n.right));
  const anchor = ' ^kt-0123456789abcdef';
  for (const suffix of ['', '  ', '\t']) {
    const text = '# 2026-03-01\n- [ ] План' + suffix + '\n\nДругая строка';
    const cm = {
      state: EditorState.create({doc:text, extensions:[history()], selection:{anchor:text.length}}),
      dispatch(spec) { this.state = this.state.update(spec).state; },
    };
    const syncEditor = {};
    compile('let locked=false,synchronizing=false;'+assignment+';', {
      syncEditor, cm, meetingAnchorChange, Transaction, sourcePath:'note.md',
      latest:{current:{sourcePath:'note.md'}}, pendingTaskFocusRef:{current:false},
    });
    cm.dispatch({changes:{from:text.length,insert:'!'},selection:{anchor:text.length+1}});
    assert.equal(undoDepth(cm.state), 1);
    const linked = text.replace('План', 'План'+anchor);
    syncEditor.current(linked+'!',false);
    assert.equal(cm.state.doc.toString(), linked+'!');
    assert.equal(cm.state.selection.main.anchor, linked.length+1);
    assert.equal(undoDepth(cm.state), 1);
    const command = fn => fn({state:cm.state, dispatch: tr => {cm.state = tr.state;}});
    assert.equal(command(undo), true);
    assert.equal(cm.state.doc.toString(), linked);
    assert.equal(cm.state.selection.main.anchor, linked.length);
    assert.equal(command(redo), true);
    assert.equal(cm.state.doc.toString(), linked+'!');
    syncEditor.current(text+'!',false);
    assert.equal(cm.state.selection.main.anchor, text.length+1);
    assert.equal(command(undo), true);
    assert.equal(cm.state.doc.toString(), text);
  }
});

test('ordinary editor synchronization is unaffected by unrelated or malformed marker-like edits', () => {
  const id = ' ^kt-0123456789abcdef';
  const original = '- [ ] Текст';
  for (const [before, after] of [
    ['Текст','Текст'+id], ['- [x] Закрыта','- [x] Закрыта'+id],
    [original, original+' ^обычный'], [original, original+' ^kt-0123456789abcdeg'],
    [original, '- [ ] '+id+'Текст'], [original, original+id+id],
    [original+' ^old',original+' ^old'+id], [original, '- [ ] Текст\n- [ ] '],
    [original+'\nA',original+id+'\nB'],
  ]) assert.equal(meetingAnchorChange(before, after), undefined);
});

test('Markdown changes skip hidden CodeMirror, synchronize once on show and keep the lock', t=>{
  const path='components/BoardWorkspace/BoardNoteLiveEditor.tsx';
  const assignment=select(path,(n,tree)=>ts.isBinaryExpression(n)&&n.left.getText(tree)==='syncEditor.current'&&ts.isArrowFunction(n.right));
  const effect=select(path,(n,tree)=>ts.isArrowFunction(n)&&n.getText(tree).startsWith('() => {')&&
    n.getText(tree).includes('syncEditor.current?.('));
  let doc='x'.repeat(50000),reads=0,changes=0,locks=0;
  const cm={state:{doc:{toString:()=>{reads++;return doc;}}},dispatch(change){
    if(change.effects)locks++;
    if(change.changes){changes++;doc=change.changes.insert;}
  }};
  const syncEditor={};
  compile('let locked=false,synchronizing=false;'+assignment+';',{
    syncEditor,cm,meetingAnchorChange,sourcePath:'note.md',latest:{current:{sourcePath:'note.md'}},Transaction:{addToHistory:{of:()=>false}},editable:{reconfigure:()=>({})},editability:v=>v,pendingTaskFocusRef:{current:false},
  });
  const update=compile('return (visible,markdown,disabled)=>('+effect+')();',{syncEditor});
  let text=doc;
  for(let i=0;i<20;i++){text+='z';update(false,text,false);}
  assert.deepEqual([changes,reads],[0,0]);
  update(false,text,true);assert.deepEqual([changes,locks],[0,1]);
  update(true,text,false);assert.equal(doc,text);assert.deepEqual([changes,locks],[1,2]);
  t.diagnostic('50,000 input characters, 20 edits: hidden 0 document replacements, show 1.');
});

test('large board publishes before the last preview, prioritises a linked card and cancels early',async t=>{
  let block=false,release;
  const started=[];
  class BasicMarkdownRenderer {
    constructor(view,title){
      started.push(title);
      this.renderCapability=new PromiseCapability();
      if(block)release=()=>this.renderCapability.resolve();else this.renderCapability.resolve();
    }
  }
  const View=compile('return class View {'+methods('KanbanView.tsx','KanbanView',['prerender','takeDeferredPreview'])+'}',{
    BasicMarkdownRenderer,frontmatterKey:'kanban-plugin'
  });
  const make=()=>Object.assign(new View(),{file:{path:'A'},previewCache:new Map(),deferredPreviews:new Set(),
    previewQueue:new PromiseQueue(()=>{},()=>globalThis),initHeaderButtons(){},addChild:value=>value});
  const board=fixture(10,25);
  for(const lane of board.children)for(const item of lane.children)item.data.title=item.id;
  const view=make();view.pendingBlockReveal='important';
  board.children[9].children[23].data.blockId='important';
  assert.equal(await view.prerender(board),true);
  assert.ok(started.includes('9-23'));
  assert.equal(started.includes('9-24'),false);
  assert.equal(view.takeDeferredPreview('9-24'),true);
  assert.equal(view.takeDeferredPreview('9-24'),false);
  t.diagnostic('250 previews: '+started.length+' in initial batch including direct target. Last preview not required.');
  const next=make();block=true;
  const opening=next.prerender(board);next.previewQueue.clear();
  assert.equal(await opening,false);
  release();await tick();
  assert.equal(next.previewQueue.isRunning,false);
});

test('a visible deferred preview starts immediately once even when background queue is occupied',async()=>{
  const Renderer=compile('return class Renderer {'+methods('components/MarkdownRenderer/MarkdownRenderer.tsx',
    'BasicMarkdownRenderer',['onload','renderWhenVisible'])+'}');
  let starts=0,release;
  const queue=new PromiseQueue(()=>{},()=>globalThis);
  queue.add(()=>new Promise(resolve=>{release=resolve;}));
  const renderer=Object.assign(new Renderer(),{view:{previewQueue:queue},deferred:true,_loaded:true,
    containerEl:{style:{}},renderCapability:new PromiseCapability(),
    render(){starts++;this.renderCapability.resolve();}});
  renderer.onload();assert.equal(starts,0);
  renderer.renderWhenVisible();renderer.renderWhenVisible();assert.equal(starts,1);
  release();await queue.whenIdle();
  assert.equal(starts,1);
});

test('cross-board search opens only the confirmed occurrence and does not change board text',async()=>{
  let selected=1,reveals=0,labels=[];
  const file={path:'A.md'},board=fixture(1,2),manager={state:board};
  const itemIds=[];
  class KanbanView {
    file=file;
    async revealCapturedCard(token,{location}){
      assert.equal(token,'');
      assert.ok(confirmLocatedCard(board,file.path,location.target,location.matchCount));
      itemIds.push(location.target.itemId);
      reveals++;return {status:'revealed'};
    }
  }
  const leaf={view:new KanbanView(),getRoot:()=>1,getViewState:()=>({state:{file:file.path}})};
  const workspace={activeLeaf:leaf,getLeavesOfType:()=>[leaf],revealLeaf:async()=>{},setActiveLeaf(){}};
  const Runtime=compile('return class Runtime {'+methods('features/runtime.ts','KanbanRuntime',
    ['openLocatedCard','revealLocatedCard','assertActive'])+'}',{
    KanbanView,kanbanViewType:'kanban',confirmLocatedCard,locateCards,
    choose:async(_plugin,values,label)=>{labels=values.map(label);return values[selected];}
  });
  const rt=new Runtime();
  rt.plugin={getStateManager:()=>manager,app:{workspace,vault:{getAbstractFileByPath:()=>file}}};
  rt.readBoard=async()=>({board,manager});
  const snapshot=JSON.stringify(board);
  assert.equal(await rt.openLocatedCard(file,'0-0'),true);
  const target={board:file.path,lane:'Work',text:'test',checkChar:'v'};
  assert.equal(await rt.revealLocatedCard(file,target),true);
  assert.equal(new Set(labels).size,2);
  assert.deepEqual(itemIds,['0-0','0-1']);
  assert.equal(JSON.stringify(board),snapshot);
  selected=-1;assert.equal(await rt.revealLocatedCard(file,target),null);
  assert.equal(await rt.revealLocatedCard(file,{...target,text:'changed'}),false);
  assert.equal(reveals,2);
});

test('standard WIP counter explains the filtered count without changing the total or hidden setting',()=>{
  const path='components/Lane/LaneTitle.tsx';
  const fn=select(path,(n,tree)=>ts.isFunctionDeclaration(n)&&n.name?.getText(tree)==='LaneLimitCounter');
  let hidden=false;
  const LaneLimitCounter=compile(fn.replace('export ','')+'\nreturn LaneLimitCounter;',{
    jsx:(tag,props,...children)=>({tag,props,children}),React:{Fragment:'Fragment'},classcat:x=>x,c:x=>x,
    KanbanContext:{},useContext:()=>({stateManager:{getSetting:()=>hidden}}),t:x=>x,isEditing:()=>false
  });
  const options={maxItems:2,itemCount:2,matches:1};
  const node=LaneLimitCounter(options);
  assert.equal(node.props.tabIndex,0);
  assert.equal(node.children[0],2);
  assert.match(node.props.title,/1.*2.*limit/);
  assert.equal(node.props.title,node.props['aria-label']);
  assert.equal(LaneLimitCounter({...options,matches:null}).props.title,undefined);
  hidden=true;assert.equal(LaneLimitCounter(options),null);
});

test('search accepts typing before the index is ready and closing stops subsequent reads',async()=>{
  let picker,resolveLoad,updates=0;
  class FuzzySuggestModal {
    inputEl={
      value:'',ownerDocument:{defaultView:{Event}},
      setAttribute(){},removeAttribute(){},dispatchEvent:()=>{updates++;}
    };
    setPlaceholder(){}
    open(){picker=this;}
    onClose(){}
    close(){this.onClose();}
  }
  const Runtime=compile('return class Runtime {'+methods('features/runtime.ts','KanbanRuntime',['chooseIndexedCard'])+'}',{
    FuzzySuggestModal
  });
  const rt=new Runtime();
  rt.plugin={app:{}};rt.indexProblems=new Map();
  rt.cards=()=>new Promise(resolve=>{resolveLoad=resolve;});
  const first=rt.chooseIndexedCard();
  assert.deepEqual(picker.getItems(),[]);
  picker.inputEl.value='needle';
  const record={title:'Needle',board:'Board',lane:'Lane'};
  resolveLoad([record]);await tick();
  assert.equal(picker.inputEl.value,'needle');
  assert.equal(picker.getItems()[0],record);
  assert.equal(updates,1);
  picker.close();picker.onChooseItem(record);
  assert.equal(await first,record);
  let reads=0;
  const index=new CardIndex();
  rt.cards=cancelled=>index.refresh(['A','B'],async()=>{reads++;await tick();return [record];},cancelled);
  const second=rt.chooseIndexedCard();
  picker.close();
  assert.equal(await second,null);
  await tick();await tick();
  assert.equal(reads,1);
  assert.equal(index.all().length,0);
  assert.equal(updates,1);
});

test('reopening a cancelled first load reparses when the retained writer has no state', async()=>{
  const Manager=compile('return class Manager {'+
    methods('StateManager.ts','StateManager',['registerView','unregisterView','newBoard'])+'}',{activeWindow:globalThis});
  const manager=Object.assign(new Manager(),{
    viewSet:new Set(),onEmpty(){},getParsedBoard:()=>fixture(),
    setState(next){this.state=next;},setError(error){throw error;},
  });
  const first={prerender:async()=>false,populateViewState:()=>assert.fail('cancelled')};
  await manager.registerView(first,'source',true);
  assert.equal(manager.state,undefined);
  manager.unregisterView(first);
  let ready=false;
  const second={prerender:async board=>!!board,populateViewState:()=>{ready=true;}};
  await manager.registerView(second,'source',false);
  assert.equal(ready,true);
  assert.equal(manager.state.children.length,1);
});
