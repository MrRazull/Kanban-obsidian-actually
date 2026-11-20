import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { build, transform } from 'esbuild';
import ts from 'typescript';
import { buildSettingsPatch } from './.build/settingsBlock.js';

const ui = `
  export class Setting {
    constructor() { this.controls=[];this.controlEl={createSpan(){}};globalThis.__w2Rows.push(this); }
    setName(name){this.name=name;return this;} setDesc(desc){this.desc=desc;return this;}
    addToggle(fn){const c={options:[],inputEl:{addClass(){},removeClass(){}},setValue(v){this.value=v;return this;},onChange(fn){this.change=fn;return this;}};fn(c);this.controls.push(c);return this;}
    addText(fn){return this.addToggle(c=>{c.setPlaceholder=()=>c;fn(c);});}
    addDropdown(fn){return this.addToggle(c=>{c.addOption=(value,label)=>{c.options.push({value,label});return c;};fn(c);});}
    addTextArea(fn){return this.addText(fn);}
    addButton(fn){const c={setButtonText(){return this;},onClick(fn){this.click=fn;return this;}};fn(c);this.controls.push(c);return this;}
    then(fn){fn(this);return this;}
  }
  export class Modal {} export class PluginSettingTab {} export class DropdownComponent {} export class ToggleComponent {};
`;
const stubs = {
  'obsidian':ui,
  './components/helpers':`export const c=s=>s,generateInstanceId=()=> 'id',getDefaultDateFormat=()=>'',getDefaultTimeFormat=()=>'';`,
  './components/types':`export const DateColorSettingTemplate={},MetadataSettingTemplate={},TagColorSettingTemplate={},TagSortSettingTemplate={};`,
  './dnd/util/getWindow':`export const getParentWindow=()=>globalThis;`,
  './lang/helpers':`export const t=s=>s;`,
  './parsers/common':`export const frontmatterKey='kanban-plugin';`,
  './settingHelpers':`export const addW2ResetButton=({setting,manager,key,onReset})=>{setting.hasReset=true;setting.reset=()=>{onReset?.();manager.applySettingsUpdate({$unset:[key]});};},addW2ScopeNote=(setting,note)=>{setting.scopeNote=note;},addW2SelectOptions=(dropdown,options)=>options.forEach(option=>dropdown.addOption(option.value,option.labelKey)),
    createSearchSelect=()=>{},getListOptions=()=>({}),defaultDateTrigger='@',defaultMetadataPosition='',defaultTimeTrigger='';`,
  './settings/DateColorSettings':`export const cleanUpDateSettings=()=>{},renderDateSettings=()=>{};`,
  './settings/MetadataSettings':`export const cleanupMetadataSettings=()=>{},renderMetadataSettings=()=>{};`,
  './settings/TagColorSettings':`export const cleanUpTagSettings=()=>{},renderTagSettings=()=>{};`,
  './settings/TagSortSettings':`export const cleanUpTagSortSettings=()=>{},renderTagSortSettings=()=>{};`,
};
const bundled=await build({entryPoints:['src/Settings.ts'],bundle:true,write:false,format:'esm',platform:'node',logLevel:'silent',
  plugins:[{name:'settings-services',setup(b){
    b.onResolve({filter:/.*/},args=>args.path in stubs?{path:args.path,namespace:'settings-test'}:undefined);
    b.onLoad({filter:/.*/,namespace:'settings-test'},args=>({contents:stubs[args.path],loader:'js'}));
  }}]});
const {SettingsManager,settingKeyLookup}=await import('data:text/javascript;base64,'+Buffer.from(bundled.outputFiles[0].text).toString('base64'));

function harness(local=true,globalSettings={},boardSettings=local?{}:globalSettings) {
  globalThis.__w2Rows=[];
  let output,callbacks=new Map(),nextTimer=0;
  const manager=new SettingsManager(
    {app:{},settings:globalSettings},
    {onSettingsChange:s=>{output=s;}},
    boardSettings
  );
  manager.win={setTimeout(fn){callbacks.set(++nextTimer,fn);return nextTimer;},clearTimeout(id){callbacks.delete(id);}};
  const content={createEl:()=>({setText(){},setAttribute(){}})};
  manager.constructW2Settings(content,local);
  return {manager,rows:globalThis.__w2Rows,output:()=>output,
    async flush(){for(const [id,fn] of [...callbacks]){callbacks.delete(id);await fn();}}};
}

test('root-integrated storage, creation, archive, preset and saved-view rows are visible',()=>{
  const h=harness();
  const names=h.rows.map(row=>row.name);
  for(const name of ['Plugin data folder','Journal path','Reports folder','Snapshots folder','Shared presets file',
    'Presets per section','Section presets map','Card templates','Card creation date','Creation date format',
    'Enable archive completed cards command','Auto-archive threshold, days'])
    assert.ok(names.includes(name),name);
  assert.ok(names.includes('Enable board history journal'));
  assert.ok(names.includes('Saved named views'));
});

test('subtask UI exposes all four independent display controls',()=>{
  const h=harness();
  assert.equal(h.rows.find(row=>row.name==='Subtask display').controls.length,4);
});

test('journal setting is a global default and can be overridden on a board',async()=>{
  const global=harness(false);
  const globalToggle=global.rows.find(row=>row.name==='Enable board history journal').controls[0];
  assert.equal(globalToggle.value,false);
  globalToggle.change(true);
  await global.flush();
  assert.equal(global.output()['kanban-journal-enabled'],true);

  const board=harness(true,{'kanban-journal-enabled':true});
  const boardToggle=board.rows.find(row=>row.name==='Enable board history journal').controls[0];
  assert.equal(boardToggle.value,true);
  boardToggle.change(false);
  await board.flush();
  assert.equal(board.output()['kanban-journal-enabled'],false);
});

test('board appearance offers four choices, persists global and board values, and resets to inheritance',async()=>{
  assert.equal(settingKeyLookup.has('board-style'),true,
    'StateManager must recognize board appearance as a persisted setting');
  const global=harness(false);
  const globalRow=global.rows.find(row=>row.name==='Board appearance');
  assert.ok(globalRow,'global appearance setting is visible');
  assert.equal(globalRow.controls[0].value,'classic');
  assert.deepEqual(globalRow.controls[0].options.map(option=>option.value),[
    'classic','refined','lines','panels',
  ]);
  globalRow.controls[0].change('lines');
  await global.flush();
  assert.equal(global.output()['board-style'],'lines');

  const legacy=harness(true,{'board-style':'legacy-global'},{'board-style':'legacy-board'});
  assert.equal(legacy.rows.find(row=>row.name==='Board appearance').controls[0].value,'classic',
    'unknown saved values are presented as the classic style');

  const board=harness(true,{'board-style':'refined'},{'board-style':'panels'});
  const boardRow=board.rows.find(row=>row.name==='Board appearance');
  assert.equal(boardRow.controls[0].value,'panels','a board override wins over the global value');
  assert.ok(boardRow.hasReset,'board settings expose the existing reset-to-global control');
  boardRow.controls[0].change('lines');
  await board.flush();
  assert.equal(board.output()['board-style'],'lines');

  const reloaded=harness(true,{'board-style':'refined'},board.output());
  assert.equal(reloaded.rows.find(row=>row.name==='Board appearance').controls[0].value,'lines',
    'a saved board override remains selected after reload');

  boardRow.reset();
  await board.flush();
  assert.equal(board.output()['board-style'],undefined,'reset removes the board override');
  assert.equal(board.manager.getW2SettingValue('board-style',true).effective,'refined',
    'after reset, the board inherits the saved global style');
  assert.equal(boardRow.controls[0].value,'refined',
    'the open settings row immediately shows the inherited style after reset');
});

test('card template JSON editor saves validated arrays and rejects malformed entries',async()=>{
  const h=harness();
  const editor=h.rows.find(row=>row.name==='Card templates').controls[0];
  const templates=[{id:'task',name:'Task',body:'- [ ] New task'}];
  editor.change(JSON.stringify(templates));
  await h.flush();
  assert.deepEqual(h.output()['kanban-card-templates'],templates);

  const invalid=harness();
  invalid.rows.find(row=>row.name==='Card templates').controls[0].change(JSON.stringify([
    {id:'same',name:'One',body:'First'},
    {id:'same',name:'Two',body:'Second'},
  ]));
  await invalid.flush();
  assert.equal(invalid.manager.settings['kanban-card-templates'],undefined);
});

test('saved-view Settings row summarizes definitions and resets board overrides without duplicating CRUD',()=>{
  const definitions=[{id:'work',name:'Work',conditions:{tag:'work'}}];
  const board=harness(true,{'kanban-saved-views':definitions});
  const boardRow=board.rows.find(row=>row.name==='Saved named views');
  assert.ok(boardRow.hasReset);
  assert.match(boardRow.scopeNote,/1: Work/);
  assert.equal(boardRow.controls.length,0,'CRUD remains in the board view toolbar');

  const global=harness(false,{'kanban-saved-views':definitions});
  const globalRow=global.rows.find(row=>row.name==='Saved named views');
  assert.equal(globalRow.hasReset,undefined);
  assert.match(globalRow.scopeNote,/1: Work/);
});

test('legacy structure preset editor loads the file-backed list and saves only on button click',async()=>{
  const presets=[{id:'work',name:'Work',lanes:['Todo','Done']}];
  let saveCall;
  const plugin={
    app:{workspace:{getActiveFile:()=>({parent:{path:'Work/Team'}})}},
    settings:{},
    getBoardStructurePresets:()=>presets,
    runtime:{presets:{savePresets:async(values,section)=>{saveCall={values,section};return true;}}},
  };
  globalThis.__w2Rows=[];
  const manager=new SettingsManager(plugin,{onSettingsChange:()=>{}},{});
  const status={setText(){}};
  const content={createEl:()=>status};
  manager.constructBoardStructurePresetSettings(content);

  const list=globalThis.__w2Rows.find(row=>row.name==='Presets').controls[0];
  assert.match(list.value,/Work/);
  list.change('Review = Todo | Review | Done');
  assert.equal(saveCall,undefined,'editing text must not write the Markdown file');

  await globalThis.__w2Rows.find(row=>row.name==='Save preset list').controls[0].click();
  assert.equal(saveCall.section,'Work/Team');
  assert.deepEqual(saveCall.values.map(({name,lanes})=>({name,lanes})),[
    {name:'Review',lanes:['Todo','Review','Done']},
  ]);
});

test('subtask controls update only their own fields and leave legacy show-checkboxes alone',async()=>{
  const source=readFileSync(new URL('../src/Settings.ts',import.meta.url),'utf8');
  assert.match(source,/setName\(t\('Display card checkbox'\)\)/);
  assert.match(source,/getSetting\('show-checkboxes', local\)/);

  const h=harness(true,{
    'show-checkboxes':true,
    'subtask-display':{indicator:true,cardCheckbox:false,subtaskText:false,subtaskCheckbox:false},
  });
  const controls=h.rows.find(row=>row.name==='Subtask display').controls;
  controls[1].change(true);
  controls[2].change(true);
  await h.flush();

  assert.deepEqual(h.output()['subtask-display'],{
    indicator:true,
    cardCheckbox:true,
    subtaskText:true,
    subtaskCheckbox:false,
  });
  assert.equal(h.manager.plugin.settings['show-checkboxes'],true);
  assert.equal(h.output()['show-checkboxes'],undefined);
});

test('rapid edits to different settings survive the debounce together',async()=>{
  const h=harness();
  h.manager.applySettingsUpdate({'lane-overdue-counter':{$set:true}});
  h.manager.applySettingsUpdate({'card-color-by-priority':{$set:true}});
  await h.flush();
  assert.equal(h.output()['lane-overdue-counter'],true);
  assert.equal(h.output()['card-color-by-priority'],true);
});

test('turning off a globally enabled subtask indicator creates a false board override',async()=>{
  const h=harness(true,{'subtask-display':{indicator:true}});
  h.rows.find(row=>row.name==='Subtask display').controls[0].change(false);
  await h.flush();
  assert.equal(h.output()['subtask-display']?.indicator,false);
});

test('board settings panel patches the current board, preserving edits since the panel opened',async()=>{
  const src=readFileSync(new URL('../src/KanbanView.tsx',import.meta.url),'utf8');
  const ast=ts.createSourceFile('KanbanView.tsx',src,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
  const cls=ast.statements.find(s=>ts.isClassDeclaration(s)&&s.name?.text==='KanbanView');
  const method=cls.members.find(m=>m.name?.getText(ast)==='getBoardSettings');
  let config;
  class SettingsModal {constructor(_view,c){config=c;}open(){}}
  const js=await transform(`class View { ${method.getText(ast)} }; return View;`,{loader:'ts',format:'cjs'});
  const update=(b,spec)=>({...b,data:{...b.data,settings:spec.data.settings.$set}});
  const View=new Function('SettingsModal','update','buildSettingsPatch',js.code)(SettingsModal,update,buildSettingsPatch);
  const sm={state:{children:['original'],data:{settings:{}}},setState(next){this.state=next;},
    async updateViewSettings(patch){this.state={...this.state,data:{settings:{...this.state.data.settings,...patch}}};return true;}};
  const view=new View();view.file={};view.plugin={stateManagers:{get:()=>sm}};
  view.getBoardSettings();
  sm.state={children:['original','external edit'],data:{settings:{external:true}}};
  await config.onSettingsChange({'focus-mode':'hide'});
  assert.deepEqual(sm.state.children,['original','external edit']);
  assert.deepEqual(sm.state.data.settings,{external:true,'focus-mode':'hide'});
  sm.updateViewSettings=async()=>false;
  assert.equal(await config.onSettingsChange({'focus-mode':'hide'}),true,'a no-op must not be displayed as a save failure');
});
