/** Explicit Kanban commands. All card writes go through StateManager.transact. */
import { FuzzySuggestModal, MarkdownView, Modal, Notice, Setting, TFile, moment } from 'obsidian';
import type KanbanPlugin from '../main';
import type { StateManager, BoardCommit } from '../StateManager';
import type { Board,Item } from '../components/types';
import { hasFrontmatterKey } from '../helpers';
import { appendAndLimitArchive, countArchiveTrim } from '../helpers/archiveLimit';
import { splitLinkTarget } from '../helpers/linkTargets';
import { collectDoneSymbols, collectCancelledSymbols, getCheckCharKind, isDoneSymbol } from '../helpers/taskStatus';
import { getDefaultW2Paths, normalizeVaultPath, resolveW2Path, W2_SETTING_KEYS } from '../settings/w2Settings';
import type { W2KanbanSettings } from '../settings/w2Settings';
import { BoardStructurePresetStore } from './structurePresets';
import { AnalysisCard, analysisCards, boardInspectionMarkdown, cardLink, doneAgeCandidates, inspectBoard, urgentDashboard } from './boardAnalysis';
import { CardIndex } from './cardIndex';
import { normalizeCardTemplates,renderCardTemplate } from './cardTemplates';
import { meetingCards,meetingSections } from './meetingImport';
import { editTaskFirstLine } from './tasksEditor';
import { BoardJournalService, projectBoardCards } from './boardJournal';
import type { BoardJournalStorage, BoardJournalProjection, SnapshotDiff } from './boardJournal';
import type { KanbanSettings } from '../Settings';
import { applyBulkCardAction, type BulkCardAction } from '../helpers/bulkCards';

interface CaptureTarget { path:string; lane:string; occurrence:number }
function choose<T>(plugin:KanbanPlugin,values:T[],label:(value:T)=>string,placeholder:string):Promise<T|null> {
  return new Promise(resolve=>{
    let settled=false;
    class Picker extends FuzzySuggestModal<T> {
      getItems(){return values;}getItemText(value:T){return label(value);}
      onChooseItem(value:T){settled=true;resolve(value);}
      onClose(){Promise.resolve().then(()=>{if(!settled)resolve(null);});}
    }
    const modal=new Picker(plugin.app);modal.setPlaceholder(placeholder);modal.open();
  });
}
function input(plugin:KanbanPlugin,title:string,fields:Array<{key:string;label:string;value?:string;multiline?:boolean}>):Promise<Record<string,string>|null> {
  return new Promise(resolve=>{
    let settled=false;
    class Form extends Modal {
      onOpen(){
        this.titleEl.setText(title);const values:Record<string,string>={};
        for(const field of fields){values[field.key]=field.value||'';const setting=new Setting(this.contentEl).setName(field.label);
          if(field.multiline)setting.addTextArea(control=>control.setValue(values[field.key]).onChange(value=>values[field.key]=value));
          else setting.addText(control=>control.setValue(values[field.key]).onChange(value=>values[field.key]=value));}
        new Setting(this.contentEl).addButton(button=>button.setButtonText('Отмена').onClick(()=>this.close()))
          .addButton(button=>button.setButtonText('Продолжить').setCta().onClick(()=>{settled=true;resolve(values);this.close();}));
      }
      onClose(){if(!settled)resolve(null);this.contentEl.empty();}
    }
    new Form(plugin.app).open();
  });
}
function confirm(plugin:KanbanPlugin,title:string,preview:string):Promise<boolean> {
  return new Promise(resolve=>{let accepted=false;class Preview extends Modal{
    onOpen(){this.titleEl.setText(title);this.contentEl.createEl('pre',{text:preview});
      new Setting(this.contentEl).addButton(b=>b.setButtonText('Отмена').onClick(()=>this.close()))
        .addButton(b=>b.setButtonText('Подтвердить').setCta().onClick(()=>{accepted=true;this.close();}));}
    onClose(){resolve(accepted);this.contentEl.empty();}
  }new Preview(plugin.app).open();});
}

export class KanbanRuntime {
  readonly index=new CardIndex();
  readonly indexProblems=new Map<string,string>();
  readonly presets:BoardStructurePresetStore;
  private presetStores=new Map<StateManager,BoardStructurePresetStore>();
  private readonly journalStorage:BoardJournalStorage;
  private journals=new Map<string,BoardJournalService>();
  private journalSessions=new Set<string>();
  private disposed=false;
  constructor(readonly plugin:KanbanPlugin) {
    this.journalStorage={
      readText:async path=>{const file=plugin.app.vault.getAbstractFileByPath(path);if(!file)return null;if(!(file instanceof TFile))throw new Error('Journal path is a folder');return plugin.app.vault.read(file);},
      appendText:async(path,text)=>{
        if(!text)return;await this.ensureFolders(path);let file=plugin.app.vault.getAbstractFileByPath(path);
        if(!file){try{await plugin.app.vault.create(path,text);return;}catch(error){file=plugin.app.vault.getAbstractFileByPath(path);if(!file)throw error;}}
        if(!(file instanceof TFile))throw new Error('Journal path is a folder');
        await plugin.app.vault.process(file,current=>current+text);
      },
      createText:async(path,text)=>{await this.ensureFolders(path);if(plugin.app.vault.getAbstractFileByPath(path))throw new Error('Snapshot already exists');await plugin.app.vault.create(path,text);},
    };
    this.presets=new BoardStructurePresetStore({vault:plugin.app.vault,
      getLegacyPresets:()=>plugin.settings['board-structure-presets'],
      getEffectiveSettings:()=>plugin.settings});
  }
  presetsFor(manager:StateManager):BoardStructurePresetStore {
    let store=this.presetStores.get(manager);
    if(!store){store=new BoardStructurePresetStore({vault:this.plugin.app.vault,
      getLegacyPresets:()=>this.plugin.settings['board-structure-presets'],
      getEffectiveSettings:()=>{const settings:W2KanbanSettings={};for(const key of W2_SETTING_KEYS)Object.assign(settings,{[key]:manager.getSetting(key)});return settings;}});
      this.presetStores.set(manager,store);}
    return store;
  }
  private refreshPresets(path:string){
    for(const store of [this.presets,...this.presetStores.values()])void store.handleModify(path).catch(error=>console.warn('[kanban] preset refresh failed',error));
  }
  async install() {
    await this.presets.load();
    const plugin=this.plugin;
    plugin.registerEvent(plugin.app.vault.on('modify',file=>{this.index.invalidate(file.path);this.refreshPresets(file.path);}));
    plugin.registerEvent(plugin.app.vault.on('delete',file=>{
      this.index.invalidate(file.path);this.refreshPresets(file.path);
      for(const [target,manager] of plugin.stateManagers)if(target===file||target.path.startsWith(file.path+'/')){manager.retire();plugin.stateManagers.delete(target);this.presetStores.delete(manager);}
    }));
    plugin.registerEvent(plugin.app.vault.on('create',file=>{this.index.invalidate(file.path);this.refreshPresets(file.path);}));
    plugin.registerEvent(plugin.app.vault.on('rename',(file,old)=>{this.index.invalidate(old);this.index.invalidate(file.path);this.refreshPresets(old);this.refreshPresets(file.path);}));
    const command=(id:string,name:string,callback:()=>Promise<unknown>)=>plugin.addCommand({id:'w2-'+id,name,callback:()=>{void callback().catch(error=>{console.error('[kanban]',error);new Notice(error instanceof Error?error.message:String(error));});}});
    command('check-board','Проверить текущую доску',()=>this.inspectActive());
    command('capture','Быстро добавить карточку',()=>this.captureDialog());
    command('card-template','Создать карточку по шаблону',()=>this.templateDialog());
    command('import-meeting','Создать карточки из раздела заметки',()=>this.importMeetingDialog());
    command('urgent-dashboard','Создать витрину «Что горит»',()=>this.dashboard());
    command('search-all','Найти карточку на всех досках',()=>this.searchDialog());
    command('archive-aged','Архивировать выполненные старше порога',()=>this.archiveDialog());
    command('migrate-presets','Перенести пресеты структуры в Markdown',async()=>{const changed=await this.presets.migrateLegacy();new Notice(changed?'Пресеты перенесены; старый ключ сохранён.':'Миграция не потребовалась.');});
    command('start-journal','Включить журнал текущей доски',()=>this.enableJournal(this.activeBoard()));
    command('journal-digest','Создать дайджест изменений за период',()=>this.journalReportDialog(false));
    command('flow-metrics','Создать отчёт по метрикам потока',()=>this.journalReportDialog(true));
    command('snapshot','Создать снимок текущей доски',()=>this.snapshot(this.activeBoard()));
    command('compare-snapshot','Сравнить доску со снимком',()=>this.compareSnapshotDialog());
  }
  assertActive(){if(this.disposed)throw new Error('Плагин выгружен; откройте команду заново.');}
  dispose(){this.disposed=true;this.index.clear();this.journalSessions.clear();this.journals.clear();this.presetStores.clear();}
  attachManager(manager:StateManager) {
    manager.onBoardCommitted=commit=>this.recordCommit(manager,commit);
  }
  private journalSettings(manager:StateManager,board?:Board,global:KanbanSettings=this.plugin.settings):W2KanbanSettings {
    const result:W2KanbanSettings={};
    for(const key of ['kanban-data-folder','kanban-journal-path','kanban-snapshots-folder'] as const)
      Object.assign(result,{[key]:board?(board.data.settings[key]??global[key]):manager.getSetting(key)});
    return result;
  }
  private service(settings:W2KanbanSettings):BoardJournalService {
    const candidate=new BoardJournalService(this.journalStorage,settings),key=candidate.paths.journalPath+'\0'+candidate.paths.snapshotsFolder;
    let service=this.journals.get(key);if(!service){service=candidate;this.journals.set(key,service);}return service;
  }
  getJournal(manager:StateManager):BoardJournalService {return this.service(this.journalSettings(manager));}
  project(board:Board):BoardJournalProjection {
    const done=collectDoneSymbols(this.taskSettings()),cancelled=collectCancelledSymbols(this.taskSettings());
    return projectBoardCards(board,check=>{const kind=getCheckCharKind(check,done,cancelled);return kind==='done'?'complete':kind;});
  }
  async recordCommit(manager:StateManager,commit:BoardCommit):Promise<void> {
    if(this.disposed)return;
    // Default-off must not add two full parses to every ordinary card save.
    if(manager.getSetting('kanban-journal-enabled')!==true&&!commit.before.includes('kanban-journal-enabled'))return;
    const before=manager.getParsedBoard(commit.before),after=manager.getParsedBoard(commit.after);
    const enabled=(board:Board)=>(board.data.settings['kanban-journal-enabled']??this.plugin.settings['kanban-journal-enabled'])===true;
    if(!enabled(before)&&!enabled(after))return;
    const journal=this.service(this.journalSettings(manager,enabled(after)?after:before));
    const path=manager.file.path,key=journal.paths.journalPath+'\0'+path,at=new Date(commit.at);
    const previous=this.project(before),next=this.project(after);
    const requireOk=(result:{ok:boolean;reason?:string})=>{if(result.ok===false)throw new Error(result.reason||'Journal operation failed');};
    if(!enabled(before)&&enabled(after)) {
      requireOk(await journal.startCoverage(path,next,at));this.journalSessions.add(key);return;
    }
    if(!enabled(after)) {
      requireOk(await journal.recordCommittedChange(path,previous,next,at));
      requireOk(await journal.markCoverageGap(path,next,'Журнал отключён настройкой; последующие изменения не наблюдаются.',at));
      this.journalSessions.delete(key);return;
    }
    if(!this.journalSessions.has(key)) {
      const digest=(await journal.digest(path))[0];
      if(!digest||digest.coverage.status==='off')requireOk(await journal.startCoverage(path,previous,at));
      else requireOk(await journal.markCoverageGap(path,previous,'Новая сессия плагина: между сессиями события не наблюдались.',at));
      this.journalSessions.add(key);
    }
    requireOk(await journal.recordCommittedChange(path,previous,next,at));
  }
  async globalSettingsChanged(previous:KanbanSettings,next:KanbanSettings):Promise<void> {
    if(previous['kanban-journal-enabled']===next['kanban-journal-enabled']&&
       ['kanban-data-folder','kanban-journal-path'].every(key=>previous[key as keyof KanbanSettings]===next[key as keyof KanbanSettings]))return;
    const managers=new Map(this.plugin.stateManagers);let unreadable=0;
    for(const file of this.boardFiles())if(!managers.has(file)){
      try{managers.set(file,await this.plugin.getBoardManager(file));}catch{unreadable++;}
    }
    for(const manager of managers.values()) {
      let board:Board;
      try{board=(await this.readBoard(manager.file)).board;}catch{unreadable++;continue;}
      const was=(board.data.settings['kanban-journal-enabled']??previous['kanban-journal-enabled'])===true;
      if(!was)continue;
      const old=this.service(this.journalSettings(manager,board,previous));
      const now=(board.data.settings['kanban-journal-enabled']??next['kanban-journal-enabled'])===true;
      const current=this.service(this.journalSettings(manager,board,next));
      if(now&&old.paths.journalPath===current.paths.journalPath)continue;
      const digest=(await old.digest(manager.file.path))[0];if(!digest||digest.coverage.status==='off')continue;
      const result=await old.markCoverageGap(manager.file.path,this.project(board),'Изменены глобальные настройки журнала; прежнее покрытие не продолжается автоматически.');
      if(result.ok===false)new Notice(result.reason);
      this.journalSessions.delete(old.paths.journalPath+'\0'+manager.file.path);
    }
    if(unreadable)new Notice(`Не удалось подтвердить покрытие журнала для ${unreadable} досок с ошибками чтения.`);
  }
  boardFiles():TFile[]{return this.plugin.app.vault.getMarkdownFiles().filter(file=>hasFrontmatterKey(file));}
  async readBoard(file:TFile):Promise<{manager:StateManager;board:Board}> {
    this.assertActive();
    const manager=await this.plugin.getBoardManager(file);await manager.flushPendingWrites();
    const text=await this.plugin.app.vault.read(file),board=manager.getParsedBoard(text);
    if(board.data.errors.length||!board.data.frontmatter?.['kanban-plugin'])throw new Error(`Файл не является корректной Kanban-доской: ${file.path}`);
    manager.handleExternalContent(text);manager.setState(board,false);
    return {manager,board};
  }
  private activeBoard():TFile {
    const file=this.plugin.app.workspace.getActiveFile();
    const manager=file&&this.plugin.getStateManager(file);
    // Metadata may be temporarily absent just after vault.process.
    if(!file||(!hasFrontmatterKey(file)&&!manager?.state?.data?.frontmatter?.['kanban-plugin']))throw new Error('Откройте Kanban-доску.');return file;
  }
  private taskSettings(){return (this.plugin.app as any).plugins?.plugins?.['obsidian-tasks-plugin']?.settings?.statusSettings;}
  async cards():Promise<AnalysisCard[]>{
    const files=this.boardFiles(),byPath=new Map(files.map(file=>[file.path,file]));
    const paths=files.map(file=>file.path);
    for(const path of this.indexProblems.keys())if(!byPath.has(path))this.indexProblems.delete(path);
    const result=await this.index.refresh(paths,async path=>{
      try {const rows=analysisCards((await this.readBoard(byPath.get(path))).board,path,this.taskSettings());this.indexProblems.delete(path);return rows;}
      catch(error){this.indexProblems.set(path,error instanceof Error?error.message:String(error));return [];}
    });
    for(const path of this.index.unsettledPaths)if(byPath.has(path))this.indexProblems.set(path,'Доска менялась во время чтения; повторите поиск.');
    return result;
  }
  async ensureFolders(path:string) {
    if(!normalizeVaultPath(path).ok)throw new Error('Путь должен быть относительным и оставаться внутри vault.');
    const parts=path.split('/');parts.pop();let current='';
    for(const part of parts){current=current?current+'/'+part:part;const existing=this.plugin.app.vault.getAbstractFileByPath(current);
      if(existing instanceof TFile)throw new Error(`Вместо папки найден файл: ${current}`);
      if(!existing)await this.plugin.app.vault.createFolder(current);}
  }
  async report(name:string,body:string,manager?:StateManager):Promise<TFile> {
    const data=manager?.getSetting('kanban-data-folder')??this.plugin.settings['kanban-data-folder'];
    const fallback=getDefaultW2Paths(data).reportsFolder;
    const folder=resolveW2Path(manager?.getSetting('kanban-reports-folder')??this.plugin.settings['kanban-reports-folder'],fallback,'kanban-reports-folder');
    const stem=`${folder}/${name.replace(/[\\/:*?"<>|]/g,'-')}-${moment().format('YYYY-MM-DD-HHmmss-SSS')}`;
    let path=stem+'.md',suffix=1;while(this.plugin.app.vault.getAbstractFileByPath(path))path=stem+'-'+(suffix++)+'.md';
    await this.ensureFolders(path);const file=await this.plugin.app.vault.create(path,body);new Notice(`Отчёт: ${path}`);return file;
  }
  async inspectActive(){const file=this.activeBoard(),{manager,board}=await this.readBoard(file),cards=analysisCards(board,file.path,this.taskSettings());
    const issues=inspectBoard(cards,moment().format('YYYY-MM-DD'),30,(target,source)=>{
      const link=splitLinkTarget(target),dest=link.path?this.plugin.app.metadataCache.getFirstLinkpathDest(link.path,source):this.plugin.app.vault.getAbstractFileByPath(source);
      if(!(dest instanceof TFile))return false;const cache=this.plugin.app.metadataCache.getFileCache(dest);
      if(link.blockId)return !!cache?.blocks?.[link.blockId];if(link.heading)return !!cache?.headings?.some(h=>h.heading===link.heading);return true;
    });return this.report('Проверка доски',boardInspectionMarkdown(cards,issues,moment().format('YYYY-MM-DD')),manager);}
  async dashboard(){const cards=await this.cards();const excluded=[...this.indexProblems.keys()];
    const coverage=`\n## Покрытие\n\nДосок найдено: ${this.boardFiles().length}; исключено из-за ошибок: ${excluded.length}.\n`+excluded.map(path=>`- [[${path}]]`).join('\n');
    return this.report('Что горит',urgentDashboard(cards,moment().format('YYYY-MM-DD'),moment().add(7,'days').format('YYYY-MM-DD'))+coverage);}
  async searchDialog(){const cards=await this.cards();if(this.indexProblems.size)new Notice(`Поиск неполный: ${this.indexProblems.size} досок не удалось прочитать.`);
    const card=await choose(this.plugin,cards,c=>`${c.title} · ${c.board} · ${c.lane}`,'Поиск карточек на всех досках');
    if(card)await this.plugin.app.workspace.openLinkText(card.board+(card.blockId?'#^'+card.blockId:''),'',false);}
  async chooseTarget():Promise<CaptureTarget|null> {
    const last=this.plugin.appState.lastCaptureTarget as CaptureTarget|undefined;
    const files=this.boardFiles().sort((a,b)=>Number(b.path===last?.path)-Number(a.path===last?.path)||a.path.localeCompare(b.path));
    if(!files.length)throw new Error('В vault нет Kanban-досок.');
    const file=await choose(this.plugin,files,f=>f.path,'Выберите доску');if(!file)return null;
    const {board}=await this.readBoard(file),occurrences=new Map<string,number>();
    const lanes=board.children.map(lane=>{const occurrence=occurrences.get(lane.data.title)||0;occurrences.set(lane.data.title,occurrence+1);return {path:file.path,lane:lane.data.title,occurrence};});
    lanes.sort((a,b)=>Number(b.lane===last?.lane&&b.occurrence===last?.occurrence)-Number(a.lane===last?.lane&&a.occurrence===last?.occurrence));
    return choose(this.plugin,lanes,lane=>lane.lane+(lane.occurrence?' ('+(lane.occurrence+1)+')':''),'Выберите колонку');
  }
  private laneIndex(board:Board,target:CaptureTarget){let occurrence=0;const index=board.children.findIndex(lane=>lane.data.title===target.lane&&occurrence++===target.occurrence);
    if(index<0)throw new Error('Колонка изменилась или удалена; выберите цель заново.');return index;}
  async capture(text:string,target:CaptureTarget):Promise<boolean> {
    this.assertActive();
    if(!text.trim())return false;const file=this.plugin.app.vault.getAbstractFileByPath(target.path);if(!(file instanceof TFile))throw new Error('Доска не найдена.');
    const manager=await this.plugin.getBoardManager(file);
    const saved=await manager.transact(board=>{const index=this.laneIndex(board,target),lane=board.children[index],children=board.children.slice();
      children[index]={...lane,children:[...lane.children,manager.getNewItem(text.trim(),' ')]};return {...board,children};},'Быстрый ввод карточки');
    if(saved&&!this.disposed){this.plugin.appState.lastCaptureTarget={...target};await this.plugin.saveSettings();new Notice('Карточка добавлена.');}return saved;
  }
  async captureDialog(){const data=await input(this.plugin,'Быстрый ввод карточки',[{key:'text',label:'Текст карточки',multiline:true}]);if(!data?.text.trim())return false;
    const target=await this.chooseTarget();return target?this.capture(data.text,target):false;}
  async templateDialog(){const file=this.plugin.app.workspace.getActiveFile(),sm=file&&this.plugin.getStateManager(file);
    const templates=normalizeCardTemplates(sm?.getSetting('kanban-card-templates')??this.plugin.settings['kanban-card-templates']);
    const template=await choose(this.plugin,templates,t=>t.name,'Шаблон карточки');if(!template)return false;
    const data=await input(this.plugin,template.name,[{key:'title',label:'Заголовок'}]);if(!data?.title.trim())return false;
    const text=renderCardTemplate(template,{title:data.title.trim(),date:moment().format('YYYY-MM-DD'),source:file?`[[${file.path.replace(/\.md$/i,'')}]]`:''});
    const target=await this.chooseTarget();return target?this.capture(text,target):false;}
  async importMeeting(source:TFile,sectionId:number,target:CaptureTarget):Promise<boolean> {
    const markdown=await this.plugin.app.vault.read(source),section=meetingSections(markdown).find(s=>s.id===sectionId);if(!section)throw new Error('Раздел заметки не найден.');
    const imports=meetingCards(markdown,section,source.path);if(!imports.length)return false;
    const file=this.plugin.app.vault.getAbstractFileByPath(target.path);if(!(file instanceof TFile))throw new Error('Доска не найдена.');
    const manager=await this.plugin.getBoardManager(file);return manager.transact(board=>{const index=this.laneIndex(board,target),children=board.children.slice(),lane=children[index];
      children[index]={...lane,children:[...lane.children,...imports.map(task=>manager.getNewItem(task.text,task.checkChar))]};return {...board,children};},'Карточки из встречи');
  }
  async importMeetingDialog(){const source=this.plugin.app.workspace.getActiveFile();if(!source||hasFrontmatterKey(source))throw new Error('Откройте заметку встречи.');
    const text=await this.plugin.app.vault.read(source),section=await choose(this.plugin,meetingSections(text),s=>s.title,'Раздел с чекбоксами');if(!section)return false;
    const target=await this.chooseTarget();if(!target)return false;const changed=await this.importMeeting(source,section.id,target);new Notice(changed?'Карточки добавлены одной транзакцией.':'В разделе нет чекбоксов.');return changed;}
  async archiveAged(file:TFile,expected:Array<{id:string;text:string}>,days:number):Promise<boolean>{
    const manager=await this.plugin.getBoardManager(file),done=collectDoneSymbols(this.taskSettings());
    if(manager.getSetting('archive-done-auto')!==true)throw new Error('Включите команду архивации по возрасту в настройках.');
    return manager.transact(board=>{const eligible=doneAgeCandidates(board,moment().format('YYYY-MM-DD'),days,char=>isDoneSymbol(char,done)),byId=new Map(eligible.selected.map(c=>[c.id,c]));
      if(expected.some(card=>!byId.has(card.id)||byId.get(card.id).data.titleRaw!==card.text))throw new Error('Доска изменилась; повторите предпросмотр.');
      const ids=new Set(expected.map(c=>c.id));if(!ids.size)return null;
      const selected=board.children.reduce<Item[]>((all,lane)=>all.concat(lane.children.filter(card=>ids.has(card.id))),[]);
      return {...board,children:board.children.map(lane=>({...lane,children:lane.children.filter(card=>!ids.has(card.id))})),data:{...board.data,archive:appendAndLimitArchive(board.data.archive,selected,manager.getSetting('max-archive-size'))}};
    },'Архив выполненных по возрасту');
  }
  async archiveDialog(){const file=this.activeBoard(),{manager,board}=await this.readBoard(file);
    if(manager.getSetting('archive-done-auto')!==true)throw new Error('Включите команду архивации по возрасту в настройках.');
    const days=manager.getSetting('archive-done-after-days')??30,done=collectDoneSymbols(this.taskSettings());
    const result=doneAgeCandidates(board,moment().format('YYYY-MM-DD'),days,char=>isDoneSymbol(char,done));
    if(!result.selected.length){new Notice(`Подходящих карточек нет. Без даты завершения: ${result.unknown.length}.`);return false;}
    const ids=new Set(result.selected.map(c=>c.id)),trim=countArchiveTrim([...board.data.archive,...result.selected],manager.getSetting('max-archive-size'));
    const preview=board.children.map(lane=>`${lane.data.title}: ${lane.children.filter(c=>ids.has(c.id)).length}`).join('\n')+`\nВсего: ${ids.size}; без даты завершения пропущено: ${result.unknown.length}.`+(trim?`\nЛимит архива удалит ${trim} старейших карточек.`:'');
    if(!await confirm(this.plugin,`Архивировать выполненные старше ${days} дней?`,preview))return false;
    return this.archiveAged(file,result.selected.map(c=>({id:c.id,text:c.data.titleRaw})),days);
  }
  async editCardWithTasks(file:TFile,itemId:string):Promise<boolean>{
    const {manager,board}=await this.readBoard(file),item=board.children.reduce<Item[]>((all,lane)=>all.concat(lane.children),[]).find(c=>c.id===itemId);if(!item)throw new Error('Карточка больше не существует.');
    const api=(this.plugin.app as any).plugins?.plugins?.['obsidian-tasks-plugin']?.apiV1;
    const edited=await editTaskFirstLine(api,item.data);if(edited.action==='noop')return false;
    this.assertActive();
    if(edited.action!=='change')throw new Error('reason' in edited?edited.reason:'Tasks не изменил карточку.');
    return manager.transact(current=>{let found=false;const children=current.children.map(lane=>({...lane,children:lane.children.map(card=>{
      if(card.id!==itemId)return card;if(card.data.titleRaw!==item.data.titleRaw||card.data.checkChar!==item.data.checkChar)throw new Error('Карточка изменилась; откройте редактор заново.');
      found=true;const updated=manager.updateItemContent(card,edited.titleRaw);return {...updated,data:{...updated.data,checkChar:edited.checkChar,checked:edited.checkChar!==' '}};
    })}));if(!found)throw new Error('Карточка удалена; изменения отменены.');return {...current,children};},'Редактирование через Tasks');
  }
  async bulk(file:TFile,selectedIds:string[],action:BulkCardAction):Promise<boolean>{
    this.assertActive();const manager=await this.plugin.getBoardManager(file);
    return manager.transact(board=>applyBulkCardAction(board,selectedIds,action,manager.getSetting('max-archive-size')),action.kind==='archive'?'Архив выбранных карточек':'Перемещение выбранных карточек');
  }
  async enableJournal(file:TFile):Promise<void>{
    const {manager,board}=await this.readBoard(file);
    const changed=await manager.updateViewSettings({'kanban-journal-enabled':true});
    if(!changed){const journal=this.getJournal(manager),digest=(await journal.digest(file.path))[0];
      if(!digest||digest.coverage.status==='off'){const result=await journal.startCoverage(file.path,this.project(board));if(result.ok===false)throw new Error(result.reason);this.journalSessions.add(journal.paths.journalPath+'\0'+file.path);}}
    new Notice('Журнал включён. Изменения до начала покрытия неизвестны.');
  }
  async journalReportDialog(metrics:boolean){
    const file=this.activeBoard(),data=await input(this.plugin,metrics?'Метрики потока':'Изменения за период',[
      {key:'from',label:'С даты (YYYY-MM-DD)',value:moment().subtract(7,'days').format('YYYY-MM-DD')},
      {key:'to',label:'По дату (YYYY-MM-DD)',value:moment().format('YYYY-MM-DD')},
    ]);if(!data)return null;
    const from=moment(data.from,'YYYY-MM-DD',true),to=moment(data.to,'YYYY-MM-DD',true);
    if(!from.isValid()||!to.isValid()||from.isAfter(to))throw new Error('Укажите корректный период.');
    return this.journalReport(file,{from:from.startOf('day').toISOString(),to:to.endOf('day').toISOString()},metrics);
  }
  async journalReport(file:TFile,period:{from:string;to:string},metrics=false):Promise<TFile>{
    const {manager}=await this.readBoard(file),journal=this.getJournal(manager),escape=(value:string)=>value.replace(/\|/g,'\\|').replace(/\r?\n/g,' ');
    const coverageText=(coverage:{startedAt?:string;status:string;issues:string[]})=>`Журнал ведётся с ${coverage.startedAt||'неизвестной даты'}. События до начала покрытия неизвестны. Полнота: ${({complete:'контрольных разрывов не обнаружено',partial:'неполное покрытие',off:'не активен в выбранном периоде',error:'ошибка чтения'} as Record<string,string>)[coverage.status]}.`+
      (coverage.issues.length?'\nОграничения: '+coverage.issues.join('; '):'');
    const header=`# ${metrics?'Метрики потока':'Изменения доски'}\n\nДоска: [[${file.path}]]. Период: ${period.from} — ${period.to}.\n\n`;
    const unknownSession=manager.getSetting('kanban-journal-enabled')===true&&!this.journalSessions.has(journal.paths.journalPath+'\0'+file.path);
    const off=manager.getSetting('kanban-journal-enabled')!==true?'Журнал сейчас выключен; после последнего наблюдаемого события полнота не подтверждена.\n\n':
      unknownSession?'После запуска этой сессии непрерывность наблюдения ещё не подтверждена; покрытие отчёта неполное.\n\n':'';
    if(metrics){const result=await journal.flowMetrics(file.path,period),duration=(metric:typeof result.age)=>metric.medianMs===null?'неизвестно':(metric.medianMs/86400000).toFixed(2)+' дн.';
      const body=header+off+coverageText(result.coverage)+'\n\n| Метрика | Значение | Известно / неизвестно | Статус |\n|---|---:|---:|---|\n'+
        `| Возраст активных | ${duration(result.age)} | ${result.age.knownCards} / ${result.age.unknownCards} | ${result.age.status} |\n`+
        `| Cycle time | ${duration(result.cycle)} | ${result.cycle.knownCards} / ${result.cycle.unknownCards} | ${result.cycle.status} |\n`+
        `| Throughput | ${result.throughput.value??'неизвестно'} | — | ${result.throughput.status} |\n`+
        `| WIP | ${result.wip.value??'неизвестно'} | — | ${result.wip.status} |\n\n## WIP по колонкам\n\n`+
        result.wipByLane.lanes.map(lane=>`- ${escape(lane.lane)}: ${lane.count??'неизвестно'} (${lane.status})`).join('\n')+
        '\n\nОграничения: '+[...result.coverage.issues,result.age.reason,result.cycle.reason,result.wipByLane.reason].filter(Boolean).join('; ')+'\n';
      return this.report('Метрики потока',body,manager);
    }
    const result=(await journal.digest(file.path,period))[0];
    const labels:Record<string,string>={create:'Создана',move:'Перемещена',update:'Изменена',complete:'Завершена',archive:'Архивирована',delete:'Удалена','coverage-start':'Начало покрытия','coverage-gap':'Разрыв покрытия','manual-snapshot':'Снимок','lanes-update':'Изменены колонки'};
    const body=header+off+coverageText(result.coverage)+'\n\n| Время | Изменение | Карточка | Колонка |\n|---|---|---|---|\n'+
      result.events.map(event=>`| ${event.at} | ${labels[event.type]||event.type} | ${escape(event.after?.titleRaw||event.before?.titleRaw||event.reason||'—')} | ${escape(event.after?.lane||event.before?.lane||'—')} |`).join('\n')+'\n';
    return this.report('Дайджест изменений',body,manager);
  }
  async snapshot(file:TFile):Promise<string>{const {manager,board}=await this.readBoard(file),result=await this.getJournal(manager).createManualSnapshot(file.path,this.project(board));
    if(result.ok===false)throw new Error(result.reason);new Notice(`Снимок: ${result.value.snapshotPath}`);return result.value.snapshotPath;}
  async compareSnapshot(file:TFile,snapshotPath:string):Promise<SnapshotDiff>{
    const {manager,board}=await this.readBoard(file),result=await this.getJournal(manager).compareCurrentToSnapshot(file.path,this.project(board),snapshotPath);
    if(result.ok===false)throw new Error(result.reason);return result.value;
  }
  async compareSnapshotDialog(){const file=this.activeBoard(),{manager}=await this.readBoard(file),journal=this.getJournal(manager);
    const snapshots=this.plugin.app.vault.getFiles().filter(candidate=>candidate.path.startsWith(journal.paths.snapshotsFolder+'/')&&candidate.extension==='json');
    const snapshot=await choose(this.plugin,snapshots,candidate=>candidate.path,'Снимок для сравнения');if(!snapshot)return null;
    const diff=await this.compareSnapshot(file,snapshot.path);class DiffModal extends Modal{onOpen(){this.titleEl.setText('Изменения доски');
      this.contentEl.createEl('pre',{text:`Добавлено: ${diff.added.length}\nУдалено: ${diff.removed.length}\nПеремещено: ${diff.moved.length}\nТекст изменён: ${diff.textChanged.length}\n\n`+
        diff.moved.map(change=>`${change.after.titleRaw.split('\n',1)[0]}: ${change.before.lane} → ${change.after.lane}`).join('\n')+'\n\n'+diff.limitations.join('\n')});
      new Setting(this.contentEl).addButton(button=>button.setButtonText('Закрыть').onClick(()=>this.close()));}onClose(){this.contentEl.empty();}}
    new DiffModal(this.plugin.app).open();return diff;
  }
}
