import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { build, transform } from 'esbuild';
import ts from 'typescript';
import { buildSettingsPatch } from './.build/settingsBlock.js';

const ui = `
  export class Setting {
    constructor(parent) {
      this.controls=[];
      this.settingEl=parent.createDiv({cls:'setting-item'});
      this.nameEl=this.settingEl.createDiv({cls:'setting-item-name'});
      this.descEl=this.settingEl.createDiv({cls:'setting-item-description'});
      this.controlEl=this.settingEl.createDiv();
      globalThis.__w2Rows.push(this);
    }
    setName(name){this.nameEl.setText(name);this.name=name;return this;} setDesc(desc){this.descEl.setText(desc);this.desc=desc;return this;}
    addToggle(fn){const c={options:[],toggleEl:this.controlEl.createDiv(), inputEl:this.controlEl.createEl('input'),setValue(v){if(this.value!==v){this.value=v;this.change?.(v);}return this;},onChange(fn){this.change=fn;return this;}};this.controls.push(c);fn(c);return this;}
    addText(fn){return this.addToggle(c=>{c.setPlaceholder=()=>c;fn(c);});}
    addDropdown(fn){return this.addToggle(c=>{c.selectEl={empty(){c.options=[];}};c.addOption=(value,label)=>{c.options.push({value,label});return c;};fn(c);});}
    addMomentFormat(fn){return this.addText(c=>{c.setSampleEl=c.setDefaultFormat=()=>c;fn(c);});}
    addTextArea(fn){return this.addText(fn);}
    addButton(fn){const c={buttonEl:this.controlEl.createEl('button'),setButtonText(){return this;},onClick(fn){this.click=fn;return this;}};fn(c);this.controls.push(c);return this;}
    then(fn){fn(this);return this;}
  }
  export class SearchComponent {
    constructor(parent){this.inputEl=parent.createEl('input');parent.win.search=this;}
    setPlaceholder(){return this;}
    setValue(v){this.value=v;return this;}
    onChange(fn){this.change=fn;return this;}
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
  './settingHelpers':`export const addW2ResetButton=({setting,manager,key,onReset})=>{setting.hasReset=true;setting.reset=()=>{onReset?.();manager.applySettingsUpdate({$unset:[key]});};},addW2ScopeNote=(setting,note)=>{const span=setting.descEl.createDiv({text:note});setting.scopeNote=note;return {setText(value){setting.scopeNote=value;span.setText(value);}};},addW2SelectOptions=(dropdown,options)=>options.forEach(option=>dropdown.addOption(option.value,option.labelKey)),
    createSearchSelect=()=>()=>()=>{},getListOptions=()=>{globalThis.__kanbanListLoads++;return {};},defaultDateTrigger='@',defaultMetadataPosition='',defaultTimeTrigger='';`,
  './settings/DateColorSettings':`export const cleanUpDateSettings=()=>{},renderDateSettings=()=>{};`,
  './settings/MetadataSettings':`export const cleanupMetadataSettings=()=>{},renderMetadataSettings=()=>{};`,
  './settings/TagColorSettings':`export const cleanUpTagSettings=()=>{},renderTagSettings=()=>{};`,
  './settings/TagSortSettings':`export const cleanUpTagSortSettings=()=>{},renderTagSortSettings=()=>{};`,
};
stubs['../components/helpers']=stubs['./components/helpers'];
stubs['../lang/helpers']=stubs['./lang/helpers'];
const bundled=await build({entryPoints:['src/Settings.ts'],bundle:true,write:false,format:'esm',platform:'node',logLevel:'silent',
  plugins:[{name:'settings-services',setup(b){
    b.onResolve({filter:/.*/},args=>args.path in stubs?{path:args.path,namespace:'settings-test'}:undefined);
    b.onLoad({filter:/.*/,namespace:'settings-test'},args=>({contents:stubs[args.path],loader:'js'}));
  }}]});
const {SettingsManager,settingKeyLookup}=await import('data:text/javascript;base64,'+Buffer.from(bundled.outputFiles[0].text).toString('base64'));

function settingsContainer(win, parent, options={}) {
  const {cls='',attr={},text=''}=options;
  return {
    win, parent, attr, cls, textContent:text, children:[], dataset:{}, listeners:{},
    createEl(tag,options={},callback){
      const child=settingsContainer(win,this,options);
      child.tag=tag;
      this.children.push(child);
      callback?.(child);
      return child;
    },
    createDiv(opts){return this.createEl('div',opts);},
    createSpan(opts){return this.createEl('span',opts);},
    setText(text){this.textContent=text;},
    appendText(){}, appendChild(){},
    setAttribute(name,value){this.attr[name]=value;},
    setAttr(name,value){this.setAttribute(name,value);},
    addClass(cls){this.cls+=' '+cls;},removeClass(){},toggleClass(){},
    addEventListener(event,fn){this.listeners[event]=fn;},
    click(){this.listeners.click();},focus(){this.win.focused=this;},
    descendants(){return this.children.flatMap(el=>[el,...el.descendants()]);},
    querySelectorAll(selector){
      return this.descendants().filter(el=>selector.startsWith('.')
        ?el.cls.split(' ').includes(selector.slice(1))
        :el.dataset.kanbanSetting && (!selector.includes(':not')||!el.hidden));
    },
    querySelector(selector){return this.querySelectorAll(selector)[0];},
    closest(selector){assert.equal(selector,'[hidden]');return this.hidden?this:this.parent?.closest(selector);},
    byAttr(name,value){return this.descendants().find(el=>el.attr[name]===value);},
  };
}

function harness(local=true,globalSettings={},boardSettings=local?{}:globalSettings) {
  globalThis.__w2Rows=[];
  let output,callbacks=new Map(),nextTimer=0;
  const win={setTimeout(fn){callbacks.set(++nextTimer,fn);return nextTimer;},clearTimeout(id){callbacks.delete(id);}};
  globalThis.window=win;
  globalThis.__kanbanListLoads=0;
  globalThis.createFragment=fn=>{const el=settingsContainer(win);fn(el);return el;};
  const manager=new SettingsManager(
    {app:{},settings:globalSettings,getBoardStructurePresets:()=>[]},
    {onSettingsChange:s=>{output=s;}},
    boardSettings
  );
  const content=settingsContainer(win);
  manager.constructUI(content,local?'Example board':'For all boards',local);
  const primary=globalThis.__w2Rows.map(row=>row.settingEl.dataset.kanbanSetting).filter(Boolean);
  const open=id=>content.byAttr('data-kanban-section',id).click();
  open('board');
  return {manager,primary,open,content,win,rows:globalThis.__w2Rows,output:()=>output,
    async flush(){for(const [id,fn] of [...callbacks]){callbacks.delete(id);await fn();}}};
}

test('root-integrated storage, creation, archive, preset and saved-view rows are visible',()=>{
  const h=harness();
  assert.deepEqual(h.primary,['board-style','board-workflow-ui','card-creation-date','show-checkboxes']);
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
  assert.equal(h.rows.find(row=>row.name==='Subtask display').controls.filter(c=>c.toggleEl).length,4);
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
  assert.equal(global.rows.find(row=>row.name==='Card creation date').controls[0].value,'off');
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
  const reset=boardRow.controls[1];
  assert.equal(reset.buttonEl.hidden,false,'board settings expose the reset-to-global control');
  assert.equal(boardRow.scopeNote,'Set for this board');
  boardRow.controls[0].change('lines');
  await board.flush();
  assert.equal(board.output()['board-style'],'lines');

  const reloaded=harness(true,{'board-style':'refined'},board.output());
  assert.equal(reloaded.rows.find(row=>row.name==='Board appearance').controls[0].value,'lines',
    'a saved board override remains selected after reload');

  reset.click();
  await board.flush();
  assert.equal(board.output()['board-style'],undefined,'reset removes the board override');
  assert.equal(board.manager.getW2SettingValue('board-style',true).effective,'refined',
    'after reset, the board inherits the saved global style');
  assert.equal(boardRow.controls[0].value,'refined',
    'the open settings row immediately shows the inherited style after reset');
  assert.equal(boardRow.scopeNote,'Inherits from all boards');
  assert.equal(reset.buttonEl.hidden,true);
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

test('the board toggle resets to the global value without saving an explicit override',async()=>{
  const board=harness(true,{'board-workflow-ui':true},{'board-workflow-ui':false});
  const row=board.rows.find(setting=>setting.settingEl.dataset.kanbanSetting==='board-workflow-ui');
  const [toggle,reset]=row.controls;
  assert.equal(toggle.value,false);
  reset.click();
  await board.flush();
  assert.equal(toggle.value,true);
  assert.equal(board.output()['board-workflow-ui'],undefined);
  assert.equal(row.scopeNote,'Inherits from all boards');
});

test('saved-view Settings row summarizes definitions and resets board overrides without duplicating CRUD',()=>{
  const definitions=[{id:'work',name:'Work',conditions:{tag:'work'}}];
  const board=harness(true,{'kanban-saved-views':definitions});
  const boardRow=board.rows.find(row=>row.name==='Saved named views');
  assert.equal(boardRow.controls.length,1,'only a reset button, CRUD remains in the board toolbar');
  assert.equal(boardRow.controls[0].buttonEl.hidden,true);
  assert.match(boardRow.descEl.children[0].textContent,/1: Work/);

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
  const content=settingsContainer(globalThis.window);
  manager.constructBoardStructurePresetSettings(content);

  const list=globalThis.__w2Rows.find(row=>row.name==='Presets').controls[0];
  assert.match(list.value,/Work/);
  list.change('Review = Todo | Review | Done');
  assert.equal(saveCall,undefined,'editing text must not write the Markdown file');

  await globalThis.__w2Rows.find(row=>row.name==='Save preset list').controls[0].click();
  assert.equal(saveCall.section,'Work/Team');
  const picker=globalThis.__w2Rows.find(row=>row.name==='Preset for new boards').controls[0];
  assert.deepEqual(picker.options.map(o=>o.label),['Ask','Review']);
  assert.deepEqual(saveCall.values.map(({name,lanes})=>({name,lanes})),[
    {name:'Review',lanes:['Todo','Review','Done']},
  ]);
});

test('subtask controls update only their own fields and leave legacy show-checkboxes alone',async()=>{
  const h=harness(true,{
    'show-checkboxes':true,
    'subtask-display':{indicator:true,cardCheckbox:false,subtaskText:false,subtaskCheckbox:false},
  });
  assert.equal(h.rows.find(row=>row.name==='Display card checkbox').controls[0].value,true);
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

test('section buttons, cross-section search and clear preserve the chosen page without writes',async()=>{
  const h=harness(false);
  assert.equal(globalThis.__kanbanListLoads,0,'opening Board should not walk folders');
  const pages=()=>h.content.descendants().filter(el=>el.attr['data-kanban-page']&&!el.hidden).map(el=>el.attr['data-kanban-page']);
  assert.deepEqual(pages(),['board']);
  assert.equal(h.content.byAttr('data-kanban-filter','onlyLocal'),undefined);
  const rows=h.content.querySelectorAll('[data-kanban-setting]');
  assert.equal(rows.length,new Set(rows.map(el=>el.dataset.kanbanSetting)).size);
  h.open('dates');
  h.win.search.change('Save preset list');
  assert.deepEqual(pages(),['templates']);
  for (const name of ['Presets','Save preset list']) {
    assert.ok(!h.rows.find(row=>row.name===name).settingEl.closest('[hidden]'));
  }
  h.win.search.change('metadata-keys');
  assert.deepEqual(pages(),['cards']);
  h.win.search.change('no matching settings xxx');
  assert.deepEqual(pages(),[]);
  assert.match(h.content.querySelector('.settings-search-notice').textContent,/No matching settings/);
  h.content.querySelector('.settings-clear').click();
  assert.deepEqual(pages(),['dates']);
  assert.equal(h.win.focused,h.win.search.inputEl);
  h.open('templates');h.open('board');h.open('templates');
  assert.equal(globalThis.__kanbanListLoads,1);
  assert.equal(h.content.querySelectorAll('[data-kanban-setting]').length,rows.length);
  await h.flush();
  assert.equal(h.output(),undefined);
});

test('filter respects explicit false and zero and updates after reverting an ordinary control',async()=>{
  const h=harness(true,{'show-add-list':true},{'show-add-list':false,'max-archive-size':0});
  const visible=()=>h.content.querySelectorAll('[data-kanban-setting]').filter(el=>!el.closest('[hidden]')).map(el=>el.dataset.kanbanSetting);
  h.content.byAttr('data-kanban-filter','onlyLocal').click();
  assert.deepEqual(visible(),['show-add-list','max-archive-size']);
  const row=h.rows.find(row=>row.settingEl.dataset.kanbanSetting==='show-add-list');
  assert.equal(row.controls[0].value,false);
  row.controls[1].click();
  assert.equal(row.controls[0].value,true);
  assert.equal(row.settingEl.dataset.kanbanSource,'inherited');
  assert.deepEqual(visible(),['max-archive-size']);
  h.content.byAttr('data-kanban-filter','wipOnly').click();
  h.content.byAttr('data-kanban-filter','completedOnly').click();
  assert.deepEqual(visible(),['max-archive-size']);
  h.content.querySelector('.settings-clear').click();
  assert.ok(visible().includes('show-add-list'));
  await h.flush();
  assert.deepEqual(h.output(),{'max-archive-size':0});
});

test('invalid input keeps the saved archive limit, zero stays explicit, and reset restores inheritance',async()=>{
  const h=harness(true,{'max-archive-size':4},{'max-archive-size':9});
  const [text,reset]=h.rows.find(row=>row.settingEl.dataset.kanbanSetting==='max-archive-size').controls;
  for(const raw of ['-','-2','1.5','x']){
    text.change(raw);
    assert.equal(h.manager.settings['max-archive-size'],9);
    assert.equal(text.inputEl.attr['aria-invalid'],'true');
  }
  await h.flush();
  assert.equal(h.output(),undefined);
  text.change('0');
  await h.flush();
  assert.equal(h.output()['max-archive-size'],0);
  assert.equal(text.inputEl.attr['aria-invalid'],'false');
  reset.click();
  await h.flush();
  assert.deepEqual(h.output(),{});
  assert.equal(text.value,'');
});

test('inherited paths and all subtask switches refresh without extra board writes',async()=>{
  const h=harness(true,{'kanban-data-folder':'Shared','subtask-display':{indicator:true}},
    {'kanban-data-folder':'Board','subtask-display':{subtaskText:true}});
  const inputs=key=>h.rows.find(row=>row.settingEl.dataset.kanbanSetting===key).controls;
  const path=inputs('kanban-data-folder');
  path.at(-1).click();
  assert.equal(path[0].value,'Shared');
  const toggles=inputs('subtask-display');
  toggles.at(-1).click();
  assert.deepEqual(toggles.slice(0,4).map(c=>c.value),[true,false,false,false]);
  await h.flush();
  assert.deepEqual(h.output(),{});
});
