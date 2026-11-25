/**
 * K01 — чистый поток создания заметки из карточки.
 *
 * Здесь живут инварианты, которые не зависят от Obsidian:
 *  1. шаблон читается и валидируется до создания файла; ошибка ничего не меняет;
 *  2. Templater-шаблон отклоняется до записи;
 *  3. имя файла всегда свободно — существующий файл не перезаписывается;
 *  4. карточка обновляется по актуальному id, более свежий заголовок не затирается;
 *  5. повторный запуск для той же карточки не создаёт второй файл.
 *
 * Модуль не импортирует `obsidian` и тестируется в обычном Node.
 */
import { findItemLocation } from './boardLookup';
import { appendLinkToCardTitle } from './cardLinks';
import { basenameOf, makeAvailableNotePath, stripMarkdownExtension } from './notePaths';
import { hasTemplaterSyntax, renderTemplateVariables } from './templateVariables';

export interface NoteCreationCard {
  id: string;
  titleRaw: string;
  noteTitle?: string;
}

export interface NoteFileRef {
  path: string;
}

export interface NoteCreationMessages {
  busy: string;
  templateMissing: string;
  templaterUnsupported: string;
  noFreeName: string;
  unlinked: string;
}

export interface NoteCreationPorts {
  /** Стабильный идентификатор доски в пределах сессии. */
  boardKey: string;
  now: (format: string) => string;
  defaultDateFormat: string;
  defaultTimeFormat: string;
  templatePath?: string;
  isTemplateFile: (path: string) => boolean;
  readTemplate: (path: string) => Promise<string>;
  targetFolderPath: string;
  fileExists: (path: string) => boolean;
  createFile: (path: string, content: string) => Promise<NoteFileRef>;
  generateLink: (file: NoteFileRef) => string;
  /**
   * Пытается подставить ссылку в актуальную карточку. Возвращает false, если
   * карточка уже изменена/перемещена/исчезла — тогда файл остаётся как есть.
   */
  applyCardLink: (cardId: string, previousTitle: string, link: string, file: NoteFileRef) => boolean | Promise<boolean>;
  notify: (message: string) => void;
  messages: NoteCreationMessages;
  fallbackTitle: string;
}

export type NoteCreationStatus = 'created' | 'created-unlinked' | 'skipped' | 'error';

export interface NoteCreationResult {
  status: NoteCreationStatus;
  file?: NoteFileRef;
  link?: string;
  message?: string;
}

const CREATE_ATTEMPTS = 3;
const inFlight = new Set<string>();

export function noteCreationGuardKey(boardKey: string, cardId: string): string {
  return `${boardKey || ''}::${cardId || ''}`;
}

export function isNoteCreationInFlight(boardKey: string, cardId: string): boolean {
  return inFlight.has(noteCreationGuardKey(boardKey, cardId));
}

/** Только для проверок: сбрасывает guard между сценариями. */
export function resetNoteCreationInFlight(): void {
  inFlight.clear();
}

export function firstTitleLine(titleRaw: string): string {
  return (titleRaw || '').split('\n')[0].trim();
}

/**
 * Keep the task wording for the new note name while removing Tasks-only tail
 * fields. The card itself is never rewritten through this helper.
 */
export function noteNameFromCardTitle(titleRaw: string): string {
  let value = firstTitleLine(titleRaw);
  value = value
    .replace(/(?:^|\s)(?:🛫|➕|📅|📆|🗓|✅|❌|⏳|⌛)\s*\d{4}-\d{2}-\d{2}/gu, ' ')
    .replace(/(?:^|\s)(?:🔺|⏫|🔼|🔽|⏬)\uFE0F?/gu, ' ')
    .replace(/(?:^|\s)⛔\uFE0F?\s*(?:\[\[[^\]]+\]\]|\[[^\]]+\]\([^)]+\)|[A-Za-z0-9_-]+)/gu, ' ')
    .replace(/(?:^|\s)🆔\s*[A-Za-z0-9_-]+/gu, ' ')
    .replace(/(?:^|\s)🔁\s+.+?(?=\s+(?:#[\p{L}\p{N}_/-]+|\^[\p{L}\p{N}_-]+|🛫|➕|📅|📆|🗓|✅|❌|⏳|⌛|⛔\uFE0F?|🆔|🔺|⏫|🔼|🔽|⏬)|$)/gu, ' ')
    .replace(/(?:^|\s)#[\p{L}\p{N}_/-]+/gu, ' ')
    .replace(/(?:^|\s)\^[\p{L}\p{N}_-]+(?=\s|$)/gu, ' ')
    .replace(/[ \t]+/g, ' ')
    .trim();
  return value;
}

/**
 * Возвращает новый `titleRaw` или null, если заменять нечего: заголовок уже
 * изменился, поэтому более свежая правка пользователя сохраняется.
 */
export function linkCardTitle(
  currentTitleRaw: string,
  _previousTitle: string,
  link: string
): string | null {
  return appendLinkToCardTitle(currentTitleRaw || '', link);
}

/** Поиск карточки по актуальному id в текущем дереве доски. */
export function findCardById<T extends { id: string; children?: T[] }>(
  board: { children: Array<{ children: T[] }> },
  cardId: string
): { item: T; path: number[] } | null {
  return findItemLocation(board, cardId);
}

export async function runNoteCreation(
  card: NoteCreationCard,
  ports: NoteCreationPorts
): Promise<NoteCreationResult> {
  const guardKey = noteCreationGuardKey(ports.boardKey, card.id);

  if (inFlight.has(guardKey)) {
    return { status: 'skipped', message: ports.messages.busy };
  }

  inFlight.add(guardKey);

  try {
    const previousTitle = firstTitleLine(card.titleRaw);
    let templateContent = '';

    // 1. Шаблон читается и валидируется до любых записей.
    if (ports.templatePath) {
      if (!ports.isTemplateFile(ports.templatePath)) {
        throw new Error(ports.messages.templateMissing);
      }

      templateContent = await ports.readTemplate(ports.templatePath);

      if (hasTemplaterSyntax(templateContent)) {
        throw new Error(ports.messages.templaterUnsupported);
      }
    }

    // 2. Путь выбирается в зафиксированной папке; существующий файл не трогаем.
    const baseTitle = stripMarkdownExtension(card.noteTitle ?? previousTitle) || ports.fallbackTitle;

    let created: NoteFileRef | null = null;
    let lastError: Error | null = null;

    for (let attempt = 0; attempt < CREATE_ATTEMPTS && !created; attempt++) {
      const availablePath = makeAvailableNotePath(
        { exists: ports.fileExists },
        ports.targetFolderPath,
        baseTitle
      );

      if (!availablePath) break;

      const finalTitle = stripMarkdownExtension(basenameOf(availablePath));
      const content = renderTemplateVariables(templateContent, {
        title: finalTitle,
        formatDate: ports.now,
        formatTime: ports.now,
        defaultDateFormat: ports.defaultDateFormat,
        defaultTimeFormat: ports.defaultTimeFormat,
      });

      try {
        created = await ports.createFile(availablePath, content);
      } catch (e) {
        lastError = e as Error;
      }
    }

    if (!created) {
      throw lastError || new Error(ports.messages.noFreeName);
    }

    // 3. Ссылка формируется для фактически созданного файла и применяется
    //    к карточке по актуальному id.
    const link = ports.generateLink(created);
    const linked = await ports.applyCardLink(card.id, previousTitle, link, created);

    if (!linked) {
      // Файл не удаляем: передаём и путь, и готовую ссылку для ручной привязки.
      ports.notify(`${ports.messages.unlinked}${created.path}\n${link}`);
    }

    return { status: linked ? 'created' : 'created-unlinked', file: created, link };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);

    return { status: 'error', message };
  } finally {
    inFlight.delete(guardKey);
  }
}
