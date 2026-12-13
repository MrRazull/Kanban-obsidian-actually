import update from 'immutability-helper';
import { App, Notice, TFile, moment } from 'obsidian';
import { useEffect, useState } from 'preact/compat';

import { KanbanView } from './KanbanView';
import { KanbanSettings, SettingRetrievers } from './Settings';
import { getDefaultDateFormat, getDefaultTimeFormat } from './components/helpers';
import { Board, BoardTemplate, Item } from './components/types';
import { ListFormat } from './parsers/List';
import { BaseFormat, frontmatterKey, shouldRefreshBoard } from './parsers/common';
import { isTaskCheckCharDone } from './parsers/helpers/inlineMetadata';
import { defaultDateTrigger, defaultMetadataPosition, defaultTimeTrigger } from './settingHelpers';
import {
  BoardHistoryState,
  boardHistorySize,
  canRedoBoardHistory,
  canUndoBoardHistory,
  createBoardHistory,
  describeLastBoardChange,
  detectExternalBoardChange,
  invalidateBoardHistory,
  noteBoardHistoryContent,
  pushBoardHistoryEntry,
  redoBoardHistory,
  undoBoardHistory,
} from './helpers/boardHistory';
import { buildSettingsPatch, decideSettingsWrite } from './helpers/settingsBlock';
import { t } from './lang/helpers';
import { withCreationDate } from './features/cardTemplates';
import { getBoardWriteQueueState } from './helpers/boardWriteQueue';
import { appendAndLimitArchive } from './helpers/archiveLimit';

/**
 * W2-A: ключ-аварийный выключатель точечной записи настроек (D36, §1 контракта).
 * Отсутствие ключа = включено; `false` возвращает старое поведение через
 * `boardToMd`. Ключ добавляется в типы потоком w2-settings, поэтому читаем его
 * как unknown и не падаем, пока типов ещё нет.
 */
const TARGETED_SETTINGS_WRITE_KEY = 'targeted-settings-write';

export interface BoardCommit {
  before: string;
  after: string;
  label: string;
  at: number;
}

export class StateManager {
  onEmpty: () => void;
  getGlobalSettings: () => KanbanSettings;

  stateReceivers: Array<(state: Board) => void> = [];
  settingsNotifiers: Map<keyof KanbanSettings, Array<() => void>> = new Map();

  viewSet: Set<KanbanView> = new Set();
  compiledSettings: KanbanSettings = {};

  app: App;
  state: Board;
  file: TFile;

  parser: BaseFormat;

  /** B6.6: снимки markdown для undo/redo. */
  history: BoardHistoryState;
  /** B6.6: уведомление о сбросе истории из-за внешнего изменения. */
  onHistoryInvalidated: ((message: string) => void) | null = null;
  onBoardCommitted: ((commit: BoardCommit) => void | Promise<void>) | null = null;

  /**
   * W2-A (D44): по каким файлам уже показано уведомление/предупреждение об
   * отказе точечной записи — чтобы не спамить при повторных попытках.
   */
  private targetedWriteNotified: Set<string> = new Set();
  private targetedWriteWarned: Set<string> = new Set();
  private writeQueueState: { tail: Promise<void> };
  private get writeQueue(): Promise<void> { return this.writeQueueState.tail; }
  private set writeQueue(value: Promise<void>) { this.writeQueueState.tail = value; }
  private acceptingRequests = true;
  private stateRevision = 0;
  ready: Promise<void> = Promise.resolve();

  constructor(
    app: App,
    initialView: KanbanView | null,
    initialData: string,
    onEmpty: () => void,
    getGlobalSettings: () => KanbanSettings,
    headlessFile?: TFile
  ) {
    this.app = app;
    this.file = initialView?.file || headlessFile;
    if (!this.file) throw new Error('A board manager requires an exact file');
    this.writeQueueState = getBoardWriteQueueState(app.vault, this.file);
    this.onEmpty = onEmpty;
    this.getGlobalSettings = getGlobalSettings;
    this.parser = new ListFormat(this);
    this.history = createBoardHistory(50, initialData);

    if (initialView) this.ready = this.registerView(initialView, initialData, true);
    else this.setState(this.getParsedBoard(initialData), false);
  }

  getAView(): KanbanView {
    return this.viewSet.values().next().value;
  }

  hasError(): boolean {
    return !!this.state?.data?.errors?.length;
  }

  async registerView(view: KanbanView, data: string, shouldParseData: boolean) {
    const readFresh = this.viewSet.size === 0 && !!this.state;
    if (!this.viewSet.has(view)) {
      this.viewSet.add(view);
    }

    // This helps delay blocking the UI until the the loading indicator is displayed
    await new Promise((res) => activeWindow.setTimeout(res, 10));
    if (!this.viewSet.has(view)) return;

    if (readFresh) {
      await this.flushPendingWrites();
      data = await this.app.vault.read(this.file);
      this.handleExternalContent(data);
      shouldParseData = true;
    }
    if (!this.viewSet.has(view)) return;

    // A cancelled first view can leave a retained writer without any published board.
    if (shouldParseData || !this.state) {
      if (!await this.newBoard(view, data)) return;
    } else {
      if (await view.prerender(this.state) === false) return;
    }

    if (!this.viewSet.has(view)) return;
    view.populateViewState(this.state.data.settings);
  }

  unregisterView(view: KanbanView) {
    if (this.viewSet.has(view)) {
      this.viewSet.delete(view);

      if (this.viewSet.size === 0) {
        this.onEmpty();
      }
    }
  }

  buildSettingRetrievers(): SettingRetrievers {
    return {
      getGlobalSettings: this.getGlobalSettings,
      getGlobalSetting: this.getGlobalSetting,
      getSetting: this.getSetting,
    };
  }

  async newBoard(view: KanbanView, md: string) {
    try {
      const board = this.getParsedBoard(md);
      if (await view.prerender(board) === false || !this.viewSet.has(view)) return false;
      this.setState(board, false);
      return true;
    } catch (e) {
      this.setError(e);
      return false;
    }
  }

  private enqueueWrite<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.writeQueue.then(operation);
    this.writeQueue = result.then(() => undefined, () => undefined);
    return result;
  }

  /** D64: drain accepted writes but reject callbacks from unloaded UI/modals. */
  retire(): void { this.acceptingRequests = false; }

  private isCurrentFile(): boolean {
    const lookup = this.app.vault.getAbstractFileByPath;
    return typeof lookup !== 'function' || lookup.call(this.app.vault, this.file.path) === this.file;
  }

  /** Wait until all plugin-owned board writes queued so far have settled. */
  async flushPendingWrites(): Promise<void> {
    while (true) {
      const pending = this.writeQueue;
      await pending;
      if (pending === this.writeQueue) return;
    }
  }

  /** D63: commands on open/closed boards share this exact writer and history. */
  async transact(mutator: (current: Board) => Board | null, label = 'Изменение доски'): Promise<boolean> {
    if (!this.acceptingRequests) throw new Error('Плагин выгружен; откройте команду заново.');
    return this.enqueueWrite(async () => {
      if (!this.isCurrentFile()) throw new Error('Файл доски удалён или заменён; изменение отменено.');
      const text = await this.app.vault.read(this.file);
      this.handleExternalContent(text);
      const base = this.getParsedBoard(text);
      if (base.data.errors.length || !base.data.frontmatter?.[frontmatterKey]) throw new Error('Cannot edit a file without valid Kanban frontmatter');
      this.setState(base, false);
      const desired = mutator(base);
      if (!desired || desired === base) return false;
      this.setState(desired, false);
      const revision = ++this.stateRevision;
      return this.persistBoardChange(base, this.state, label, revision, false);
    });
  }

  private async committed(before: string, after: string, label: string): Promise<void> {
    if (!this.onBoardCommitted || before === after) return;
    try { await this.onBoardCommitted({ before, after, label, at: Date.now() }); }
    catch (error) {
      console.error('[kanban] board was saved but journal append failed', error);
      new Notice('The board was saved, but its journal could not be updated. Check the journal path and file access.');
    }
  }

  private saveToDisk(
    baseBoard: Board,
    desiredBoard: Board,
    historyLabel: string,
    revision: number
  ): Promise<boolean> {
    if (this.state.data.errors.length > 0) {
      return Promise.resolve(false);
    }

    return this.enqueueWrite(() => this.persistBoardChange(
      baseBoard, desiredBoard, historyLabel, revision
    ));
  }

  private applyBoardChange(
    currentMarkdown: string,
    baseBoard: Board,
    desiredBoard: Board
  ): ReturnType<BaseFormat['applyBoardChange']> {
    return this.parser.applyBoardChange(currentMarkdown, baseBoard, desiredBoard);
  }

  private acceptCommittedContent(text: string, revision: number): void {
    this.viewSet.forEach((view) => { view.data = text; });
    this.history = noteBoardHistoryContent(this.history, text);

    // A newer structural edit may already be optimistic in memory and queued.
    // Keep it visible; its own process transaction will rebase it on this text.
    if (revision === this.stateRevision) {
      this.setState(this.getParsedBoard(text), false);
    }
  }

  private async reconcileFailedBoardWrite(revision: number): Promise<void> {
    try {
      const current = await this.app.vault.read(this.file);
      this.handleExternalContent(current);
      this.acceptCommittedContent(current, revision);
    } catch (e) {
      console.error('[kanban] could not reconcile board after failed write', e);
    }
  }

  private async persistBoardChange(
    baseBoard: Board,
    desiredBoard: Board,
    historyLabel: string,
    revision: number,
    mergeHistory = true
  ): Promise<boolean> {
    if (!this.isCurrentFile()) return false;
    let before: string | undefined;
    let after: string | undefined;
    let conflictReason: string | undefined;
    let noChange = false;
    const abort = new Error('Board change was not applied');

    try {
      after = await this.app.vault.process(this.file, (current) => {
        before = current;
        const decision = this.applyBoardChange(current, baseBoard, desiredBoard);

        if (decision.ok === false) {
          conflictReason = decision.reason;
          throw abort;
        }

        if (!decision.changed || decision.text === current) {
          noChange = true;
          throw abort;
        }

        return decision.text;
      });
    } catch (e) {
      if (e !== abort) {
        console.error('[kanban] structural board write failed', e);
      }
      await this.reconcileFailedBoardWrite(revision);

      if (conflictReason) {
        new Notice('Board change was not saved because it conflicts with an external edit. Reload the board and retry.');
      } else if (!noChange && e !== abort) {
        new Notice('Board was not saved. Check file access and try again.');
      }

      return false;
    }

    if (typeof before !== 'string' || typeof after !== 'string') {
      console.error('[kanban] structural board write returned no committed text');
      await this.reconcileFailedBoardWrite(revision);
      new Notice('Board was not saved. Check file access and try again.');
      return false;
    }

    if (before === after) {
      this.acceptCommittedContent(after, revision);
      return false;
    }

    this.handleExternalContent(before);
    this.history = pushBoardHistoryEntry(this.history, {
      before,
      after,
      label: historyLabel,
      at: Date.now(),
    }, mergeHistory ? {} : { mergeWindowMs: 0 });
    this.acceptCommittedContent(after, revision);
    await this.committed(before, after, historyLabel);
    return true;
  }

  /**
   * W2-A (P0.1): включена ли точечная запись блока настроек.
   *
   * Приоритет как у остальных настроек: значение доски важнее глобального.
   * Отсутствие ключа трактуется как `true` (D31: новое поведение описывается
   * ключом, но аварийный выключатель должен работать и без него).
   */
  isTargetedSettingsWriteEnabled(): boolean {
    const localSettings = this.state?.data?.settings as Record<string, unknown> | undefined;
    const localValue = localSettings?.[TARGETED_SETTINGS_WRITE_KEY];

    if (localValue !== undefined) return localValue !== false;

    const globalSettings = this.getGlobalSettings() as Record<string, unknown> | undefined;
    const globalValue = globalSettings?.[TARGETED_SETTINGS_WRITE_KEY];

    return globalValue !== false;
  }

  /**
   * W2-A (P0.1, D44): публичный API записи настроек доски без перезаписи карточек.
   *
   * Возвращает `true`, только если файл действительно записан. Если блок настроек
   * не хвостовой или JSON битый — писать нельзя: файл не трогаем, `boardToMd` не
   * вызываем (он теряет настройки и утаскивает текст после блока в тело доски),
   * показываем одно уведомление и возвращаем `false`.
   */
  updateViewSettings(patch: Record<string, unknown>): Promise<boolean> {
    if (!this.acceptingRequests) return Promise.resolve(false);
    const revision = this.stateRevision;
    return this.enqueueWrite(() => this.persistViewSettings(patch, revision));
  }

  private async persistViewSettings(
    patch: Record<string, unknown>,
    revision: number
  ): Promise<boolean> {
    if (!this.isCurrentFile()) return false;
    if (!this.isTargetedSettingsWriteEnabled()) {
      const baseBoard = this.state;
      const desiredBoard = update(baseBoard, {
        data: { settings: { $set: this.applySettingsPatchToState(patch) } },
      });
      const fallbackRevision = ++this.stateRevision;

      // We are already inside the per-board queue. Persist through its current
      // transaction instead of calling setState, which would enqueue behind us.
      return await this.persistBoardChange(
        baseBoard,
        desiredBoard,
        t('Board settings changed'),
        fallbackRevision
      );
    }

    let before: string;
    let after: string;
    const cancelled = new Error('No targeted settings write required');
    let refused: 'not-tail' | 'invalid-json' | undefined;
    try {
      before = await this.app.vault.read(this.file);
      const preflight = decideSettingsWrite(before, patch);
      if (preflight.action === 'refuse') {
        this.handleExternalContent(before);
        this.acceptSettingsContent(before, revision);
        this.restoreSettingsViewState();
        this.reportTargetedWriteRefused(preflight.reason);
        return false;
      }
      if (preflight.action === 'noop') {
        this.handleExternalContent(before);
        this.acceptSettingsContent(before, revision);
        return false;
      }

      // Recompute inside process: Sync may have changed cards or other keys
      // since preflight. A cancelled callback aborts even a no-op disk write.
      after = await this.app.vault.process(this.file, (current) => {
        before = current;
        const decision = decideSettingsWrite(current, patch);
        if (decision.action !== 'write') {
          if (decision.action === 'refuse') refused = decision.reason;
          throw cancelled;
        }
        return decision.text;
      });
    } catch (e) {
      if (e === cancelled) {
        // The text seen inside vault.process may have changed after preflight.
        // Attribute it before accepting it, or stale undo entries could survive.
        this.handleExternalContent(before);
        this.acceptSettingsContent(before, revision);
        if (refused) this.reportTargetedWriteRefused(refused);
      } else {
        console.error('[kanban] targeted settings write failed', e);
        await this.reconcileFailedBoardWrite(revision);
        this.restoreSettingsViewState();
        new Notice(t('Board setting was not saved. Check file access and try again.'));
      }
      return false;
    }

    this.handleExternalContent(before);
    this.history = pushBoardHistoryEntry(this.history, {
      before, after, label: t('Board settings changed'), at: Date.now(),
    });
    this.acceptSettingsContent(after, revision);
    this.targetedWriteWarned.delete(this.file?.path ?? '');
    await this.committed(before, after, t('Board settings changed'));
    return true;
  }

  private acceptSettingsContent(text: string, revision: number) {
    this.viewSet.forEach((view) => { view.data = text; });
    this.history = noteBoardHistoryContent(this.history, text);
    const parsed = this.getParsedBoard(text);
    if (revision === this.stateRevision) {
      this.setState(parsed, false);
    } else if (this.state?.data?.settings !== parsed.data.settings) {
      this.setState({
        ...this.state,
        data: { ...this.state.data, settings: parsed.data.settings },
      }, false);
    }
    this.restoreSettingsViewState();
  }

  private restoreSettingsViewState() {
    this.viewSet.forEach((view) => {
      // list-collapse may have been optimistically changed by the lane button.
      if (view.viewSettings) view.viewSettings['list-collapse'] = this.state.data.settings['list-collapse'] || [];
    });
  }

  /** W2-A: следующее состояние настроек после патча (ключ `undefined` = удалить). */
  private applySettingsPatchToState(patch: Record<string, unknown>): KanbanSettings {
    const current = { ...((this.state?.data?.settings ?? {}) as Record<string, unknown>) };

    Object.keys(patch).forEach((key) => {
      if (patch[key] === undefined) {
        delete current[key];
        return;
      }
      current[key] = patch[key];
    });

    return current as KanbanSettings;
  }

  /**
   * W2-A: изменились только настройки доски (карточки/лейны/архив/frontmatter
   * остались теми же объектами — `immutability-helper` сохраняет ссылки).
   * Только для такого изменения имеет смысл точечная запись блока.
   */
  private isSettingsOnlyChange(previous: Board, next: Board): boolean {
    if (!previous || !next || previous === next) return false;
    if (!previous.data?.settings || !next.data?.settings) return false;
    if (previous.data.settings === next.data.settings) return false;

    return (
      previous.children === next.children &&
      previous.data.archive === next.data.archive &&
      previous.data.frontmatter === next.data.frontmatter
    );
  }

  /**
   * W2-A (D44): отказ от точечной записи — одно уведомление и один `console.warn`
   * на файл, чтобы повторные попытки не спамили. Файл не трогаем.
   */
  private reportTargetedWriteRefused(reason: 'not-tail' | 'invalid-json') {
    const path = this.file?.path ?? '';

    if (!this.targetedWriteWarned.has(path)) {
      this.targetedWriteWarned.add(path);
      console.warn(
        `[kanban] targeted settings write refused (${reason}) for ${path}: there is text after the %% kanban:settings block`
      );
    }

    new Notice(reason === 'invalid-json'
      ? t('Board setting was not saved: the settings JSON is invalid. Repair the JSON and try again.')
      : t('This board cannot be saved in place: there is text after the %% kanban:settings block. Setting not saved — move that text above the block.'));
  }

  /** B6.6: есть ли что отменять. */
  canUndo(): boolean {
    return canUndoBoardHistory(this.history);
  }

  /** B6.6: есть ли что повторять. */
  canRedo(): boolean {
    return canRedoBoardHistory(this.history);
  }

  /** B6.6: размер истории — для отладки и приёмочных хуков. */
  historySize(): number {
    return boardHistorySize(this.history);
  }

  /** B6.6: метка последнего действия в стеке — для уведомлений. */
  lastChangeLabel(direction: 'undo' | 'redo'): string | null {
    return describeLastBoardChange(this.history, direction);
  }

  /** B6.6: откат последнего изменения доски. */
  async undoBoardChange(): Promise<boolean> {
    if (!this.acceptingRequests) return false;
    return this.enqueueWrite(async () => {
      const step = undoBoardHistory(this.history);
      if (!step.entry) return false;

      return this.applyHistoryContent(step.entry.before, step.state, this.stateRevision);
    });
  }

  /** B6.6: повтор отменённого изменения доски. */
  async redoBoardChange(): Promise<boolean> {
    if (!this.acceptingRequests) return false;
    return this.enqueueWrite(async () => {
      const step = redoBoardHistory(this.history);
      if (!step.entry) return false;

      return this.applyHistoryContent(step.entry.after, step.state, this.stateRevision);
    });
  }

  /**
   * B6.6: applies an undo/redo snapshot to the latest document in the shared
   * writer queue. History advances only after the process transaction commits.
   */
  private async applyHistoryContent(
    content: string,
    nextHistory: BoardHistoryState,
    revision: number
  ): Promise<boolean> {
    let before: string | undefined;
    let after: string | undefined;
    let externalChange = false;
    let conflictReason: string | undefined;
    let noChange = false;
    const abort = new Error('History change was not applied');
    try {
      after = await this.app.vault.process(this.file, (current) => {
        before = current;
        if (detectExternalBoardChange(this.history, current)) {
          externalChange = true;
          throw abort;
        }

        const decision = this.applyBoardChange(
          current,
          this.getParsedBoard(current),
          this.getParsedBoard(content)
        );
        if (decision.ok === false) {
          conflictReason = decision.reason;
          throw abort;
        }
        if (!decision.changed || decision.text === current) {
          noChange = true;
          throw abort;
        }

        return decision.text;
      });
    } catch (e) {
      if (e !== abort) console.error('[kanban] history board write failed', e);
      if (externalChange && before !== undefined) {
        this.handleExternalContent(before);
      }
      await this.reconcileFailedBoardWrite(revision);
      if (conflictReason) {
        new Notice('Board history change was not saved because it conflicts with an external edit.');
      } else if (!externalChange && !noChange && e !== abort) {
        new Notice('Board history change was not saved. Check file access and try again.');
      }
      return false;
    }

    if (typeof before !== 'string' || typeof after !== 'string') {
      await this.reconcileFailedBoardWrite(revision);
      new Notice('Board history change was not saved. Check file access and try again.');
      return false;
    }

    if (before === after) {
      this.acceptCommittedContent(after, revision);
      return false;
    }

    this.history = { ...nextHistory, knownContent: after };
    this.acceptCommittedContent(after, revision);
    this.viewSet.forEach((view) => view.initHeaderButtons());
    await this.committed(before, after, 'Отмена/повтор изменения');
    return true;
  }

  /**
   * B6.6: файл доски изменился не нами. Внешние правки нельзя затирать
   * откатом, поэтому история сбрасывается и вызывается уведомление.
   */
  handleExternalContent(content: string) {
    if (!detectExternalBoardChange(this.history, content)) return false;

    this.history = invalidateBoardHistory(this.history, content);
    this.onHistoryInvalidated?.(t('History was reset after an external change'));

    return true;
  }

  softRefresh() {
    this.stateReceivers.forEach((receiver) => receiver({ ...this.state }));
  }

  forceRefresh() {
    if (this.state) {
      try {
        this.compileSettings();
        this.state = this.parser.reparseBoard();

        this.stateReceivers.forEach((receiver) => receiver(this.state));
        this.settingsNotifiers.forEach((notifiers) => {
          notifiers.forEach((fn) => fn());
        });
        this.viewSet.forEach((view) => view.initHeaderButtons());
      } catch (e) {
        console.error(e);
        this.setError(e);
      }
    }
  }

  setState(
    state: Board | ((board: Board) => Board),
    shouldSave: boolean = true,
    historyLabel?: string
  ) {
    if (shouldSave && !this.acceptingRequests) {
      new Notice('Плагин выгружен; изменение не сохранено. Откройте команду заново.');
      return;
    }
    try {
      const previousState = this.state;
      const oldSettings = this.state?.data.settings;
      const newState = typeof state === 'function' ? state(this.state) : state;
      const newSettings = newState?.data.settings;
      const settingsOnlyChange =
        shouldSave && this.isSettingsOnlyChange(previousState, newState);

      if (settingsOnlyChange && this.isTargetedSettingsWriteEnabled()) {
        void this.updateViewSettings(buildSettingsPatch(
          oldSettings as unknown as Record<string, unknown>,
          newSettings as unknown as Record<string, unknown>
        ));
        return;
      }

      if (oldSettings && newSettings && shouldRefreshBoard(oldSettings, newSettings)) {
        this.state = update(this.state, {
          data: {
            settings: {
              $set: newSettings,
            },
          },
        });
        this.compileSettings();
        this.state = this.parser.reparseBoard();
      } else {
        this.state = newState;
        this.compileSettings();
      }

      this.viewSet.forEach((view) => {
        view.initHeaderButtons();
        view.validatePreviewCache(newState);
      });

      let revision = this.stateRevision;
      if (shouldSave) {
        revision = ++this.stateRevision;
        void this.saveToDisk(
          previousState,
          this.state,
          historyLabel || 'Изменение доски',
          revision
        ).catch((e) => console.error('[kanban] unexpected queued board write failure', e));
      }

      this.stateReceivers.forEach((receiver) => receiver(this.state));

      if (oldSettings !== newSettings && newSettings) {
        this.settingsNotifiers.forEach((notifiers, key) => {
          if ((!oldSettings && newSettings) || oldSettings[key] !== newSettings[key]) {
            notifiers.forEach((fn) => fn());
          }
        });
      }
    } catch (e) {
      console.error(e);
      this.setError(e);
    }
  }

  useState(): Board {
    const [state, setState] = useState(this.state);

    useEffect(() => {
      // K02: подписываем и снимаем один и тот же объект функции. Раньше
      // регистрировалась обёртка, а remove вызывался с setState — подписка
      // оставалась жить после unmount и росла с каждым монтированием.
      const receiver = (next: Board) => setState(next);

      this.stateReceivers.push(receiver);
      setState(this.state);

      return () => {
        const index = this.stateReceivers.indexOf(receiver);

        if (index !== -1) {
          this.stateReceivers.splice(index, 1);
        }
      };
    }, [this]);

    return state;
  }

  useSetting<K extends keyof KanbanSettings>(key: K): KanbanSettings[K] {
    const [state, setState] = useState<KanbanSettings[K]>(this.getSetting(key));

    useEffect(() => {
      const receiver = () => setState(this.getSetting(key));

      if (this.settingsNotifiers.has(key)) {
        this.settingsNotifiers.get(key).push(receiver);
      } else {
        this.settingsNotifiers.set(key, [receiver]);
      }

      // The hook can retain its prior value when the manager changes.
      receiver();

      return () => {
        // K02: cleanup безопасен и повторно, и после удаления ключа.
        const notifiers = this.settingsNotifiers.get(key);
        const index = notifiers ? notifiers.indexOf(receiver) : -1;

        if (index !== -1) {
          notifiers.splice(index, 1);
        }

        if (notifiers && notifiers.length === 0) {
          this.settingsNotifiers.delete(key);
        }
      };
    }, [this, key]);

    return state;
  }

  compileSettings(suppliedSettings?: KanbanSettings) {
    const globalKeys = this.getGlobalSetting('metadata-keys') || [];
    const localKeys = this.getSettingRaw('metadata-keys', suppliedSettings) || [];
    const metadataKeys = Array.from(new Set([...globalKeys, ...localKeys]));

    const dateFormat =
      this.getSettingRaw('date-format', suppliedSettings) || getDefaultDateFormat(this.app);
    const dateDisplayFormat =
      this.getSettingRaw('date-display-format', suppliedSettings) || dateFormat;

    const timeFormat =
      this.getSettingRaw('time-format', suppliedSettings) || getDefaultTimeFormat(this.app);

    const archiveDateFormat =
      this.getSettingRaw('archive-date-format', suppliedSettings) || `${dateFormat} ${timeFormat}`;

    this.compiledSettings = {
      [frontmatterKey]: this.getSettingRaw(frontmatterKey, suppliedSettings) || 'board',
      'date-format': dateFormat,
      'date-display-format': dateDisplayFormat,
      'date-time-display-format': dateDisplayFormat + ' ' + timeFormat,
      'date-trigger': this.getSettingRaw('date-trigger', suppliedSettings) || defaultDateTrigger,
      'inline-metadata-position':
        this.getSettingRaw('inline-metadata-position', suppliedSettings) || defaultMetadataPosition,
      'time-format': timeFormat,
      'time-trigger': this.getSettingRaw('time-trigger', suppliedSettings) || defaultTimeTrigger,
      'link-date-to-daily-note': this.getSettingRaw('link-date-to-daily-note', suppliedSettings),
      'move-dates': this.getSettingRaw('move-dates', suppliedSettings),
      'move-tags': this.getSettingRaw('move-tags', suppliedSettings),
      'move-task-metadata': this.getSettingRaw('move-task-metadata', suppliedSettings),
      'board-workflow-ui': (suppliedSettings
        ? suppliedSettings['board-workflow-ui'] ?? this.getGlobalSetting('board-workflow-ui')
        : this.getSettingRaw('board-workflow-ui')) === true,
      'metadata-keys': metadataKeys,
      'archive-date-separator': this.getSettingRaw('archive-date-separator') || '',
      'archive-date-format': archiveDateFormat,
      'show-add-list': this.getSettingRaw('show-add-list', suppliedSettings) ?? true,
      'show-archive-all': this.getSettingRaw('show-archive-all', suppliedSettings) ?? true,
      'show-view-as-markdown':
        this.getSettingRaw('show-view-as-markdown', suppliedSettings) ?? true,
      'show-board-settings': this.getSettingRaw('show-board-settings', suppliedSettings) ?? true,
      'show-search': this.getSettingRaw('show-search', suppliedSettings) ?? true,
      'show-set-view': this.getSettingRaw('show-set-view', suppliedSettings) ?? true,
      'tag-colors': this.getSettingRaw('tag-colors', suppliedSettings) ?? [],
      'tag-sort': this.getSettingRaw('tag-sort', suppliedSettings) ?? [],
      'date-colors': this.getSettingRaw('date-colors', suppliedSettings) ?? [],
      'tag-action': this.getSettingRaw('tag-action', suppliedSettings) ?? 'obsidian',
    };
  }

  getSetting = <K extends keyof KanbanSettings>(
    key: K,
    suppliedLocalSettings?: KanbanSettings
  ): KanbanSettings[K] => {
    if (suppliedLocalSettings?.[key] !== undefined) {
      return suppliedLocalSettings[key];
    }

    if (this.compiledSettings?.[key] !== undefined) {
      return this.compiledSettings[key];
    }

    return this.getSettingRaw(key);
  };

  getSettingRaw = <K extends keyof KanbanSettings>(
    key: K,
    suppliedLocalSettings?: KanbanSettings
  ): KanbanSettings[K] => {
    if (suppliedLocalSettings?.[key] !== undefined) {
      return suppliedLocalSettings[key];
    }

    if (this.state?.data?.settings?.[key] !== undefined) {
      return this.state.data.settings[key];
    }

    return this.getGlobalSetting(key);
  };

  getGlobalSetting = <K extends keyof KanbanSettings>(key: K): KanbanSettings[K] => {
    const globalSettings = this.getGlobalSettings();

    if (globalSettings?.[key] !== undefined) {
      return globalSettings[key];
    }

    return null;
  };

  getParsedBoard(data: string) {
    let board: Board = {
      ...BoardTemplate,
      id: this.file.path,
      children: [],
      data: {
        archive: [],
        settings: { [frontmatterKey]: 'board' },
        frontmatter: {},
        isSearching: false,
        errors: [],
      },
    };

    try {
      if (data.trim()) {
        board = this.parser.mdToBoard(data);
      }
    } catch (e) {
      console.error(e);

      board = update(board, {
        data: {
          errors: {
            $push: [{ description: e.toString(), stack: e.stack }],
          },
        },
      });
    }

    return board;
  }

  setError(e: Error) {
    this.setState(
      update(this.state, {
        data: {
          errors: {
            $push: [{ description: e.toString(), stack: e.stack }],
          },
        },
      }),
      false
    );
  }

  onFileMetadataChange() {
    this.reparseBoardFromMd();
  }

  async reparseBoardFromMd() {
    try {
      const data = this.getAView()?.data ?? await this.app.vault.cachedRead(this.file);
      this.setState(this.getParsedBoard(data), false);
    } catch (e) {
      console.error(e);
      this.setError(e);
    }
  }

  archiveCompletedCards() {
    const board = this.state;

    const archived: Item[] = [];
    const lanes = board.children.map((lane) => {
      return update(lane, {
        children: {
          $set: lane.children.filter((item) => {
            const isComplete = item.data.checked && isTaskCheckCharDone(item.data.checkChar, this.app);
            if (lane.data.shouldMarkItemsComplete || isComplete) {
              archived.push(item);
            }

            return !isComplete && !lane.data.shouldMarkItemsComplete;
          }),
        },
      });
    });

    // A no-op must not trim an older archive just because its configured limit
    // changed. Keep archive policy tied to an explicit archive action.
    if (archived.length === 0) return;

    try {
      const shouldAppendArchiveDate = !!this.getSetting('archive-with-date');
      const archiveDateSeparator = this.getSetting('archive-date-separator');
      const archiveDateFormat = this.getSetting('archive-date-format');
      const archiveDateAfterTitle = this.getSetting('append-archive-date');
      const appendArchiveDate = (item: Item) => {
        const newTitle = [moment().format(archiveDateFormat)];

        if (archiveDateSeparator) newTitle.push(archiveDateSeparator);

        newTitle.push(item.data.titleRaw);

        if (archiveDateAfterTitle) newTitle.reverse();

        return this.parser.updateItemContent(item, newTitle.join(' '));
      };
      const incoming = shouldAppendArchiveDate ? archived.map(appendArchiveDate) : archived;
      const archive = appendAndLimitArchive(
        board.data.archive,
        incoming,
        this.getSetting('max-archive-size')
      );

      this.setState(
        update(board, {
          children: {
            $set: lanes,
          },
          data: {
            archive: {
              $set: archive,
            },
          },
        }),
        true,
        'Архив завершённых карточек'
      );
    } catch (e) {
      this.setError(e);
    }
  }

  getNewItem(content: string, checkChar: string, forceEdit?: boolean) {
    const text = withCreationDate(content, this.getSetting('card-creation-date') === 'on',
      () => moment().format(this.getSetting('card-creation-date-format') || '➕ YYYY-MM-DD'));
    return this.parser.newItem(text, checkChar, forceEdit);
  }

  updateItemContent(item: Item, content: string) {
    return this.parser.updateItemContent(item, content);
  }
}
