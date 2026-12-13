/** Explicit Kanban commands. All card writes go through StateManager.transact. */
import { FuzzySuggestModal, MarkdownView, Modal, Notice, Platform, Setting, TFile, type WorkspaceLeaf, moment } from 'obsidian';
import type KanbanPlugin from '../main';
import type { StateManager, BoardCommit } from '../StateManager';
import type { Board,Item } from '../components/types';
import { generateInstanceId } from '../components/helpers';
import { hasFrontmatterKey } from '../helpers';
import { appendAndLimitArchive, countArchiveTrim } from '../helpers/archiveLimit';
import { getTasksPluginSettings } from '../parsers/helpers/inlineMetadata';
import { appendCardSource, getCardSource, parseCardSourceLink } from '../helpers/cardSource';
import { splitLinkTarget } from '../helpers/linkTargets';
import { locateCards, confirmLocatedCard, type CardLocator } from '../helpers/cardReveal';
import { t } from '../lang/helpers';
import { collectDoneSymbols, collectCancelledSymbols, getCheckCharKind, isDoneSymbol } from '../helpers/taskStatus';
import { getDefaultW2Paths, normalizeVaultPath, resolveW2Path, W2_SETTING_KEYS } from '../settings/w2Settings';
import type { W2KanbanSettings } from '../settings/w2Settings';
import { BoardStructurePresetStore } from './structurePresets';
import { AnalysisCard, analysisCards, withCurrentStatuses, boardInspectionMarkdown, cardLink, doneAgeCandidates, inspectBoard, urgentDashboard } from './boardAnalysis';
import { CardIndex } from './cardIndex';
import { normalizeCardTemplates,renderCardTemplate } from './cardTemplates';
import { meetingCards,meetingSections } from './meetingImport';
import { editTaskFirstLine } from './tasksEditor';
import { BoardJournalService, projectBoardCards } from './boardJournal';
import type { BoardJournalStorage, BoardJournalProjection, SnapshotDiff } from './boardJournal';
import type { KanbanSettings } from '../Settings';
import { applyBulkCardAction, type BulkCardAction } from '../helpers/bulkCards';
import { KanbanView, kanbanViewType } from '../KanbanView';
import {
  createNoteCaptureContext, NoteCaptureModal, resolveNoteCaptureSource,
  type CaptureOutcome, type CaptureTarget, type CaptureTargetOption, type NoteCaptureSourceContext,
} from './noteCapture';

interface CaptureReceipt {
  boardPath: string;
  blockId: string;
  laneLabel: string;
  title: string;
}

interface CardDraft {
  text: string;
  checkChar: string;
}

// Duplicate headings have no persistent ID. Compare their ordered card
// content before writing so an intervening reorder never silently retargets.
function laneSnapshot(board: Board, title: string): string[] {
  const matches = board.children.filter(lane => lane.data.title === title);
  if (matches.length < 2) return matches.map(() => '');
  return matches.map(lane => JSON.stringify(lane.children.map(
    card => [card.data.titleRaw, card.data.checkChar, card.data.blockId]
  )));
}

function attachCaptureSource(title: string, link: string): string {
  const text = appendCardSource(title, link);
  const expected = parseCardSourceLink(link);
  if (!expected || getCardSource(text) !== expected) {
    throw new Error('Ссылка на источник не сохранилась. Проверьте Markdown карточки и повторите.');
  }
  return text;
}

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
  private readonly captureCompanions = new WeakMap<WorkspaceLeaf, WorkspaceLeaf>();
  private captureDialogOpen = false;
  private searchPicker?: FuzzySuggestModal<AnalysisCard>;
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
    const { workspace } = plugin.app;
    const startNoteCapture = (view: MarkdownView) => {
      if (view.file) void this.captureNote(view.file, view).catch(error => new Notice(this.message(error)));
    };
    plugin.addCommand({
      id: 'w2-capture-note',
      name: 'Создать карточку из заметки',
      checkCallback: checking => {
        const view = workspace.getActiveViewOfType(MarkdownView);
        if (!view?.file || hasFrontmatterKey(view.file)) return false;
        if (!checking) startNoteCapture(view);
        return true;
      },
    });
    plugin.registerEvent(workspace.on('editor-menu', (menu, _editor, view) => {
      if (!(view instanceof MarkdownView) || !view.file || hasFrontmatterKey(view.file)) return;
      menu.addItem(item => item.setTitle('Создать карточку из заметки')
        .setIcon('lucide-square-plus')
        .onClick(() => startNoteCapture(view)));
    }));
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
  dispose(){this.disposed=true;this.searchPicker?.close();this.index.clear();this.journalSessions.clear();this.journals.clear();this.presetStores.clear();}
  attachManager(manager:StateManager) {
    manager.onBoardCommitted=commit=>{
      this.plugin.taskBindings?.store.index.update(manager.file.path, commit.after);
      return this.recordCommit(manager,commit);
    };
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
  private taskSettings(){return getTasksPluginSettings(this.plugin.app)?.statusSettings;}
  async cards(cancelled: () => boolean = () => false):Promise<AnalysisCard[]>{
    const files=this.boardFiles(),byPath=new Map(files.map(file=>[file.path,file]));
    const paths=files.map(file=>file.path);
    for(const path of this.indexProblems.keys())if(!byPath.has(path))this.indexProblems.delete(path);
    const result=await this.index.refresh(paths,async path=>{
      try {const rows=analysisCards(await this.plugin.readIndexBoard(byPath.get(path), path), path);this.indexProblems.delete(path);return rows;}
      catch(error){this.indexProblems.set(path,error instanceof Error?error.message:String(error));return null;}
    }, () => this.disposed || cancelled());
    if (cancelled()) return [];
    for(const path of this.index.unsettledPaths)if(byPath.has(path))this.indexProblems.set(path,'Доска менялась во время чтения; повторите поиск.');
    this.assertActive();
    return withCurrentStatuses(result, this.taskSettings());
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
  /** Let the user type and cancel immediately, without displaying a partial index as complete. */
  private chooseIndexedCard(): Promise<AnalysisCard | null> {
    this.searchPicker?.close();
    return new Promise((resolve, reject) => {
      let cards: AnalysisCard[] = [];
      let closed = false;
      const owner = this;
      class SearchPicker extends FuzzySuggestModal<AnalysisCard> {
        getItems() { return cards; }
        getItemText(c: AnalysisCard) { return [c.title, c.board, c.lane].join(' · '); }
        onChooseItem(card: AnalysisCard) { resolve(card); }
        onClose() {
          closed = true;
          if (owner.searchPicker === this) owner.searchPicker = undefined;
          super.onClose();
          // Obsidian may call onChooseItem synchronously after onClose.
          Promise.resolve().then(() => resolve(null));
        }
      }
      const picker = new SearchPicker(this.plugin.app);
      this.searchPicker = picker;
      picker.setPlaceholder('Поиск карточек на всех досках');
      picker.emptyStateText = 'Ищу карточки на досках…';
      picker.inputEl.setAttribute('aria-busy', 'true');
      picker.open();
      void this.cards(() => closed).then(result => {
        if (closed) return;
        cards = result;
        if (this.indexProblems.size) {
          const paths = [...this.indexProblems.keys()];
          const listed = paths.slice(0, 5).join('\n') + (paths.length > 5 ? '\n…' : '');
          new Notice('Поиск неполный. Не удалось прочитать досок: ' + paths.length + '\n' + listed + '\nПовторите поиск.');
        }
        picker.emptyStateText = 'Карточки не найдены';
        picker.inputEl.removeAttribute('aria-busy');
        // Use the owning window's event and keep the query typed during loading.
        const EventClass = picker.inputEl.ownerDocument.defaultView?.Event ?? Event;
        picker.inputEl.dispatchEvent(new EventClass('input', { bubbles: true }));
      }).catch(error => {
        if (closed) return;
        reject(error);
        picker.close();
      });
    });
  }

  async searchDialog() {
    const card = await this.chooseIndexedCard();
    if (!card) return;
    this.assertActive();
    if (card.blockId) {
      await this.plugin.app.workspace.openLinkText(card.board + '#^' + card.blockId, '', false);
      return;
    }
    const file = this.plugin.app.vault.getAbstractFileByPath(card.board);
    if (!(file instanceof TFile) || (await this.revealLocatedCard(file, card)) === false) {
      new Notice(t('The card changed or is ambiguous. Search again.'));
    }
  }

  /** For integrations that already resolved an exact, current item via readBoard. */
  async openLocatedCard(file: TFile, itemId: string, verify?: (board: Board) => boolean): Promise<boolean> {
    this.assertActive();
    const board = this.plugin.getStateManager(file)?.state;
    if (!board) return false;
    for (const lane of board.children) {
      const item = lane.children.find(value => value.id === itemId);
      if (item) return !!(await this.revealLocatedCard(file, {
        board: file.path, lane: lane.data.title, text: item.data.titleRaw,
        checkChar: item.data.checkChar, blockId: item.data.blockId,
      }, itemId, verify));
    }
    return false;
  }

  private async revealLocatedCard(
    file: TFile, expected: CardLocator, knownItemId?: string, verify?: (board: Board) => boolean
  ): Promise<boolean | null> {
    const { workspace, vault } = this.plugin.app;
    const valid = () => file.path === expected.board && vault.getAbstractFileByPath(expected.board) === file;
    if (!valid()) return false;
    const active = workspace.activeLeaf;
    const open = workspace.getLeavesOfType(kanbanViewType).filter(leaf =>
      leaf.getRoot() === active?.getRoot() && leaf.getViewState().state?.file === expected.board);
    const leaf = open.find(value => value === active) ??
      open.find(value => value.view instanceof KanbanView && value.view.file === file) ??
      open[0] ?? workspace.getLeaf('tab');
    if (!open.length) await leaf.setViewState({ type: kanbanViewType, state: { file: file.path }, active: true });
    await workspace.revealLeaf(leaf);
    this.assertActive();
    const view = leaf.view;
    if (!(view instanceof KanbanView) || view.file !== file || !valid()) return false;
    const { board } = await this.readBoard(file);
    if (verify && !verify(board)) return false;
    const matches = locateCards(board, file.path, expected);
    if (!matches.length) return false;
    let target = knownItemId ? matches.find(value => value.itemId === knownItemId) : matches[0];
    if (!knownItemId && matches.length > 1) {
      const picked = await choose(this.plugin, matches,
        value => value.lane + ' · колонка ' + value.laneNumber + ' · карточка ' + value.cardNumber +
          (value.previous ? ' · после «' + value.previous + '»' : ' · первая в колонке'),
        'Найдено несколько одинаковых карточек. Выберите нужную');
      if (!picked) return null;
      if (!valid()) return false;
      const fresh = await this.readBoard(file);
      target = confirmLocatedCard(fresh.board, file.path, picked, matches.length);
    }
    this.assertActive();
    if (!target || !valid() || leaf.view !== view || view.file !== file) return false;
    workspace.setActiveLeaf(leaf, { focus: true });
    const result = await view.revealCapturedCard('', { location: { target, matchCount: matches.length } });
    return result.status === 'revealed';
  }
  async chooseTarget():Promise<CaptureTarget|null> {
    const last=this.plugin.appState.lastCaptureTarget as CaptureTarget|undefined;
    const files=this.boardFiles().sort((a,b)=>Number(b.path===last?.path)-Number(a.path===last?.path)||a.path.localeCompare(b.path));
    if(!files.length)throw new Error('В vault нет Kanban-досок.');
    const file=await choose(this.plugin,files,f=>f.path,'Выберите доску');if(!file)return null;
    const lanes = await this.captureTargets(file.path);
    lanes.sort((a,b)=>Number(b.lane===last?.lane&&b.occurrence===last?.occurrence)-Number(a.lane===last?.lane&&a.occurrence===last?.occurrence));
    return choose(this.plugin, lanes, lane => lane.label, 'Выберите колонку');
  }

  private async captureTargets(path: string): Promise<CaptureTargetOption[]> {
    const file = this.plugin.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) throw new Error('Доска не найдена.');
    const { board, manager } = await this.readBoard(file);
    const occurrences = new Map<string, number>();
    const snapshots = new Map<string, string[]>();
    const detailsEnabled = manager.getSetting('board-workflow-ui') === true;
    return board.children.map(({ data: { title } }, index) => {
      const occurrence = occurrences.get(title) ?? 0;
      occurrences.set(title, occurrence + 1);
      const snapshot = snapshots.get(title) ?? laneSnapshot(board, title);
      snapshots.set(title, snapshot);
      return {
        path: file.path, lane: title, occurrence, laneSnapshot: snapshot, detailsEnabled,
        label: snapshot.length > 1 ? `${title} · колонка ${index + 1}` : title,
      };
    });
  }
  private laneIndex(board: Board, target: CaptureTarget): number {
    let occurrence = 0;
    const index = board.children.findIndex(lane =>
      lane.data.title === target.lane && occurrence++ === target.occurrence
    );
    if (index < 0 || (target.laneSnapshot &&
        JSON.stringify(laneSnapshot(board, target.lane)) !== JSON.stringify(target.laneSnapshot))) {
      throw new Error('Колонка изменилась или удалена. Выберите цель заново.');
    }
    return index;
  }

  private async appendCards(
    target: CaptureTarget,
    buildDrafts: (boardPath: string) => readonly CardDraft[],
    label: string,
    addressCards: boolean
  ): Promise<{ boardPath: string; items: Item[] } | null> {
    this.assertActive();
    const file = this.plugin.app.vault.getAbstractFileByPath(target.path);
    if (!(file instanceof TFile)) throw new Error('Доска не найдена.');
    const manager = await this.plugin.getBoardManager(file);
    this.assertActive();
    let items: Item[] = [];
    const saved = await manager.transact(board => {
      const index = this.laneIndex(board, target);
      const drafts = buildDrafts(file.path);
      if (!drafts.length) return null;
      items = drafts.map(draft => manager.getNewItem(draft.text, draft.checkChar));
      if (addressCards) {
        const used = new Set(board.data.archive.map(card => card.data.blockId));
        for (const lane of board.children) {
          for (const card of lane.children) used.add(card.data.blockId);
        }
        for (const item of items) {
          let id: string;
          do { id = 'kc-' + generateInstanceId(10).padEnd(10, '0'); } while (used.has(id));
          used.add(id);
          item.data.blockId = id;
        }
      }
      const children = board.children.slice();
      const lane = children[index];
      children[index] = { ...lane, children: [...lane.children, ...items] };
      return { ...board, children };
    }, label);
    return saved ? { boardPath: file.path, items } : null;
  }

  private async rememberCaptureTarget(target: CaptureTarget): Promise<void> {
    if (this.disposed) return;
    const { path, lane, occurrence } = target;
    this.plugin.appState.lastCaptureTarget = { path, lane, occurrence };
    try {
      await this.plugin.saveSettings();
    } catch (error) {
      console.warn('[kanban] card saved, last capture target could not be persisted', error);
      // A failed preference write is independent from the committed card.
      if (!this.disposed) this.captureNotice('Карточка записана. Цель не сохранилась в настройках.', [
        { label: 'Запомнить цель', run: () => this.plugin.saveSettings() },
      ]);
    }
  }

  async capture(text:string,target:CaptureTarget):Promise<boolean> {
    this.assertActive();
    if (!text.trim()) return false;
    const saved = await this.appendCards(target, () => [{ text: text.trim(), checkChar: ' ' }],
      'Быстрый ввод карточки', false);
    if (!saved) return false;
    if (!this.disposed) {
      await this.rememberCaptureTarget({ ...target, path: saved.boardPath });
      new Notice('Карточка добавлена.');
    }
    return true;
  }
  async captureDialog(){const data=await input(this.plugin,'Быстрый ввод карточки',[{key:'text',label:'Текст карточки',multiline:true}]);if(!data?.text.trim())return false;
    const target=await this.chooseTarget();return target?this.capture(data.text,target):false;}

  private message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  private captureNotice(message: string, actions: { label: string; run: () => Promise<unknown> }[]) {
    const doc = this.plugin.app.workspace.activeLeaf?.view.containerEl.ownerDocument ?? document;
    const content = doc.createDocumentFragment();
    content.createSpan({ text: message });
    const buttons = content.createDiv({ cls: 'kanban-note-capture-notice-actions' });
    for (const action of actions) {
      const button = buttons.createEl('button', { text: action.label, attr: { type: 'button' } });
      button.addEventListener('click', async event => {
        event.stopPropagation();
        if (button.disabled || this.disposed) return;
        button.disabled = true;
        try {
          await action.run();
          notice.hide();
        } catch (error) {
          new Notice(this.message(error));
          button.disabled = false;
        }
      });
    }
    const notice = new Notice(content, 15000);
  }

  private liveSource(context: NoteCaptureSourceContext): TFile {
    const file = context.sourceFile;
    if (this.plugin.app.vault.getAbstractFileByPath(file.path) !== file) throw new Error('Исходная заметка недоступна.');
    return file;
  }

  private canWorkBeside(origin: WorkspaceLeaf | undefined, boardPath?: string): boolean {
    if (!Platform.isDesktopApp || !origin || !origin.view.containerEl.isConnected) return false;
    const companion = this.captureCompanions.get(origin);
    const canReuse = companion?.view instanceof KanbanView && companion.view.containerEl.clientWidth > 0 &&
      companion.getRoot() === origin.getRoot() && (!boardPath || companion.view.file?.path === boardPath);
    return origin.view.containerEl.clientWidth > 0 &&
      (canReuse || origin.view.containerEl.clientWidth >= 960);
  }

  async captureNote(
    sourceFile: TFile,
    markdownView?: MarkdownView,
    initialTarget?: CaptureTarget,
    canonicalSubpath?: string
  ): Promise<void> {
    this.assertActive();
    if (this.captureDialogOpen) return;
    this.captureDialogOpen = true;
    const { app } = this.plugin;
    const openingLeaf = app.workspace.activeLeaf;
    const openingFile = app.workspace.getActiveFile();
    try {
      const context = await createNoteCaptureContext(app, {
        sourceFile, markdownView, originLeaf: markdownView?.leaf, canonicalSubpath,
      });
      this.assertActive();
      const last = initialTarget ?? (this.plugin.appState.lastCaptureTarget as CaptureTarget | undefined);
      const boards = this.boardFiles()
        .filter(file => file !== sourceFile)
        .sort((a, b) => Number(b.path === last?.path) - Number(a.path === last?.path) || a.path.localeCompare(b.path))
        .map(file => ({ path: file.path, label: file.path.replace(/\.md$/i, '') }));
      if (!boards.length) throw new Error('Сначала создайте Kanban-доску.');
      new NoteCaptureModal(app, {
        context, boards, initialTarget: last,
        loadTargets: path => this.captureTargets(path),
        allowBeside: path => this.canWorkBeside(context.originLeaf, path),
        onCancel: () => { this.captureDialogOpen = false; },
        onSubmit: async ({ text, target, includeSource, outcome }) => {
          const sourcePath = sourceFile.path;
          const sourceRevision = { ...sourceFile.stat };
          const link = includeSource ? await resolveNoteCaptureSource(app, context, target.path) : undefined;
          const saved = await this.appendCards(target, boardPath => {
            if (!link) return [{ text, checkChar: ' ' }];
            if (app.vault.getAbstractFileByPath(sourceFile.path) !== sourceFile) {
              throw new Error('Исходная заметка недоступна. Можно создать карточку без ссылки.');
            }
            const source = sourceFile;
            const originStillMatches = source.path === sourcePath && source.stat.mtime === sourceRevision.mtime &&
              source.stat.size === sourceRevision.size && boardPath === target.path;
            const reference = originStillMatches ? link : app.fileManager.generateMarkdownLink(source, boardPath);
            return [{ text: attachCaptureSource(text, reference), checkChar: ' ' }];
          }, 'Карточка из заметки', true);
          if (!saved) throw new Error('Карточку не удалось записать. Повторите сохранение.');
          const receipt: CaptureReceipt = {
            boardPath: saved.boardPath,
            blockId: saved.items[0].data.blockId!,
            laneLabel: target.lane,
            title: text.split('\n', 1)[0],
          };
          return { afterClose: () => {
            this.captureDialogOpen = false;
            void this.rememberCaptureTarget({ ...target, path: receipt.boardPath });
            void this.finishNoteCapture(receipt, context, openingLeaf, openingFile, outcome);
          }};
        },
      }).open();
    } catch (error) {
      this.captureDialogOpen = false;
      throw error;
    }
  }

  async captureFromCardSource(boardFile: TFile, itemId: string): Promise<void> {
    this.assertActive();
    const board = this.plugin.getStateManager(boardFile)?.state;
    const lane = board?.children.find(value => value.children.some(card => card.id === itemId));
    const origin = lane?.children.find(card => card.id === itemId);
    const link = splitLinkTarget(origin && getCardSource(origin.data.titleRaw));
    const { metadataCache, workspace } = this.plugin.app;
    const sourceFile = link && metadataCache.getFirstLinkpathDest(link.path, boardFile.path);
    if (!sourceFile || sourceFile.extension !== 'md' || !lane || !board || !link) {
      throw new Error('Исходная заметка недоступна.');
    }
    const sourceView = workspace.getLeavesOfType('markdown').find(leaf =>
      leaf.view instanceof MarkdownView && leaf.view.file === sourceFile
    )?.view;
    const occurrence = board.children.slice(0, board.children.indexOf(lane))
      .filter(value => value.data.title === lane.data.title).length;
    await this.captureNote(sourceFile, sourceView instanceof MarkdownView ? sourceView : undefined, {
      path: boardFile.path, lane: lane.data.title, occurrence,
    }, link.blockId ? '#^' + link.blockId : link.heading ? '#' + link.heading : undefined);
  }

  private async finishNoteCapture(
    receipt: CaptureReceipt, context: NoteCaptureSourceContext,
    openingLeaf: WorkspaceLeaf | null, openingFile: TFile | null, outcome: CaptureOutcome
  ): Promise<void> {
    if (this.disposed) return;
    const { workspace } = this.plugin.app;
    const stillAtOrigin = workspace.activeLeaf === openingLeaf && workspace.getActiveFile() === openingFile;
    const beside = outcome === 'beside' || !!(context.originLeaf &&
      this.captureCompanions.get(context.originLeaf) === openingLeaf);
    if (outcome === 'stay' || !stillAtOrigin) {
      if (stillAtOrigin && workspace.activeLeaf === context.originLeaf) context.restoreOrigin();
      this.offerCapturedCard(receipt, context, beside);
      return;
    }
    try {
      await this.openCapturedCard(receipt, context, beside);
    } catch (error) {
      if (!this.disposed) this.offerCapturedCard(receipt, context, beside, this.message(error));
    }
  }

  private offerCapturedCard(
    receipt: CaptureReceipt, context: NoteCaptureSourceContext, beside: boolean, reason?: string
  ) {
    const file = this.plugin.app.vault.getAbstractFileByPath(receipt.boardPath);
    const details = file instanceof TFile &&
      this.plugin.getStateManager(file)?.getSetting('board-workflow-ui') === true;
    this.captureNotice(
      reason ? `Карточка записана. ${reason}` : `Карточка добавлена в «${receipt.laneLabel}».`,
      [{
        label: details ? 'Открыть детали' : 'Показать на доске',
        run: () => this.openCapturedCard(receipt, context, beside),
      }]
    );
  }

  private async returnToCaptureNote(context: NoteCaptureSourceContext): Promise<void> {
    const { workspace } = this.plugin.app;
    const source = this.liveSource(context);
    const leaf = context.originLeaf;
    if (leaf?.view instanceof MarkdownView && leaf.view.file === source && leaf.view.containerEl.isConnected) {
      workspace.setActiveLeaf(leaf, { focus: true });
      context.restoreOrigin();
      return;
    }
    const link = await resolveNoteCaptureSource(this.plugin.app, context, source.path);
    const subpath = splitLinkTarget(parseCardSourceLink(link));
    const fragment = subpath?.blockId ? '#^' + subpath.blockId : subpath?.heading ? '#' + subpath.heading : '';
    await workspace.getLeaf('tab').openFile(source, {
      active: true, eState: fragment ? { subpath: fragment } : undefined,
    });
  }

  private async openCapturedCard(
    receipt: CaptureReceipt, context?: NoteCaptureSourceContext, beside = false
  ): Promise<void> {
    this.assertActive();
    const { workspace, vault } = this.plugin.app;
    const file = vault.getAbstractFileByPath(receipt.boardPath);
    if (!(file instanceof TFile)) throw new Error('Доска не найдена.');
    const origin = context?.originLeaf;
    const detailsOnly = !!(beside && this.plugin.getStateManager(file)?.getSetting('board-workflow-ui') === true &&
      origin && this.canWorkBeside(origin, receipt.boardPath) && origin.view instanceof MarkdownView &&
      origin.view.file === context?.sourceFile);
    const existing = workspace.getLeavesOfType(kanbanViewType);
    const companion = origin && this.captureCompanions.get(origin);
    const active = workspace.activeLeaf;
    const matchesBoard = (value: WorkspaceLeaf) => value.getViewState().state?.file === file.path;
    const sameWindow = existing.filter(value => value.getRoot() === active?.getRoot() && matchesBoard(value));
    let leaf = detailsOnly
      ? existing.find(value => value === companion && matchesBoard(value))
      : sameWindow.find(value => value === active) ?? sameWindow[0];
    const wasOpen = !!leaf;
    leaf ??= detailsOnly ? workspace.createLeafBySplit(origin!, 'vertical') : workspace.getLeaf('tab');
    try {
      if (!wasOpen) await leaf.setViewState({ type: kanbanViewType, state: { file: file.path }, active: true });
      await workspace.revealLeaf(leaf);
      const view = leaf.view;
      if (!(view instanceof KanbanView) || view.file !== file) throw new Error('Не удалось открыть доску.');
      workspace.setActiveLeaf(leaf, { focus: true });
      const result = await view.revealCapturedCard(receipt.blockId, {
        detailsOnly,
        returnToNote: context ? () => this.returnToCaptureNote(context) : undefined,
      });
      if (result.status === 'missing') throw new Error('Карточка больше не найдена на доске.');
      if (result.status === 'archived') throw new Error('Карточка перемещена в архив.');
      if (result.status !== 'opened' && result.status !== 'revealed' && result.status !== 'details-only') {
        throw new Error('Не удалось показать карточку. Повторите открытие.');
      }
      if (detailsOnly && origin) this.captureCompanions.set(origin, leaf);
    } catch (error) {
      if (!wasOpen && leaf.view instanceof KanbanView && leaf.view.file === file) leaf.detach();
      throw error;
    }
  }

  async templateDialog(){const file=this.plugin.app.workspace.getActiveFile(),sm=file&&this.plugin.getStateManager(file);
    const templates=normalizeCardTemplates(sm?.getSetting('kanban-card-templates')??this.plugin.settings['kanban-card-templates']);
    const template=await choose(this.plugin,templates,t=>t.name,'Шаблон карточки');if(!template)return false;
    const data=await input(this.plugin,template.name,[{key:'title',label:'Заголовок'}]);if(!data?.title.trim())return false;
    const text=renderCardTemplate(template,{title:data.title.trim(),date:moment().format('YYYY-MM-DD'),source:file?`[[${file.path.replace(/\.md$/i,'')}]]`:''});
    const target=await this.chooseTarget();return target?this.capture(text,target):false;}
  async importMeeting(source: TFile, sectionId: number, target: CaptureTarget): Promise<boolean> {
    return (await this.importMeetingReceipts(source, sectionId, target)).length > 0;
  }

  private async importMeetingReceipts(
    source: TFile, sectionId: number, target: CaptureTarget, preview?: string
  ): Promise<CaptureReceipt[]> {
    this.assertActive();
    const { vault, fileManager, metadataCache } = this.plugin.app;
    const revision = { ...source.stat };
    const markdown = await vault.read(source);
    if (preview !== undefined && preview !== markdown) {
      throw new Error('Заметка изменилась. Выберите раздел для импорта заново.');
    }
    const section = meetingSections(markdown).find(candidate => candidate.id === sectionId);
    if (!section) throw new Error('Раздел заметки не найден.');

    const saved = await this.appendCards(target, boardPath => {
      if (vault.getAbstractFileByPath(source.path) !== source ||
          source.stat.mtime !== revision.mtime || source.stat.size !== revision.size) {
        throw new Error('Заметка изменилась. Выберите раздел для импорта заново.');
      }
      const cache = metadataCache.getFileCache(source);
      return meetingCards(markdown, section, source.path, (title, anchor) => {
        const heading = cache?.headings?.filter(value => value.heading === anchor.heading);
        const subpath = anchor.blockId && cache?.blocks?.[anchor.blockId]
          ? '#^' + anchor.blockId
          : heading?.length === 1 ? '#' + heading[0].heading : '';
        return attachCaptureSource(title, fileManager.generateMarkdownLink(source, boardPath, subpath));
      });
    }, 'Карточки из раздела заметки', true);
    return saved?.items.map(item => ({
      boardPath: saved.boardPath,
      blockId: item.data.blockId!,
      laneLabel: target.lane,
      title: item.data.titleRaw.split('\n', 1)[0],
    })) ?? [];
  }

  async importMeetingDialog(): Promise<boolean> {
    const { app } = this.plugin;
    const source = app.workspace.getActiveFile();
    if (!source || hasFrontmatterKey(source)) throw new Error('Откройте заметку встречи.');
    const sourceView = app.workspace.getActiveViewOfType(MarkdownView);
    const context = await createNoteCaptureContext(app, {
      sourceFile: source, markdownView: sourceView ?? undefined,
    });
    const text = await app.vault.read(source);
    const section = await choose(this.plugin, meetingSections(text), value => value.title, 'Раздел с чекбоксами');
    if (!section) return false;
    const cards = meetingCards(text, section, source.path, title => title);
    if (!cards.length) {
      new Notice('В разделе нет чекбоксов.');
      return false;
    }
    const target = await this.chooseTarget();
    if (!target) return false;
    const names = cards.slice(0, 12).map(card => '• ' + card.text.split('\n', 1)[0]).join('\n');
    const preview = cards.length > 12 ? `${names}\n… ещё ${cards.length - 12}` : names;
    if (!await confirm(this.plugin, `Карточки из раздела · ${cards.length}`, preview)) return false;
    const receipts = await this.importMeetingReceipts(source, section.id, target, text);
    if (!receipts.length) return false;
    this.captureNotice(`Добавлено карточек: ${receipts.length}`, [{
      label: 'Открыть добавленные',
      run: async () => {
        const indexed = receipts.map((receipt, index) => ({ receipt, index }));
        const selected = await choose(this.plugin, indexed,
          value => `${value.index + 1}. ${value.receipt.title}`, 'Выберите добавленную карточку');
        if (selected) await this.openCapturedCard(selected.receipt, context);
      },
    }]);
    return true;
  }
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
    const edited=await editTaskFirstLine(api,item.data,file.path);if(edited.action==='noop')return false;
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
