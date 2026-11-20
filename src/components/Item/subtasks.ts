/**
 * W2 поток C: подзадачи карточки.
 *
 * Чистые функции без DOM/Obsidian — покрыты `tests/w2-view.test.ts`.
 * Главное правило (D42): интерактивная отметка вложенного чекбокса меняет
 * ТОЛЬКО один символ строки этого чекбокса; остальной текст карточки остаётся
 * байт в байт (включая CRLF, отступы и хвостовые переводы строк).
 */

export interface SubtaskLine {
  /** 0-based индекс строки в исходном тексте карточки. */
  lineIndex: number;
  /** 0-based индекс чекбокса в порядке появления (совпадает с порядком рендера). */
  checkboxIndex: number;
  /** Ведущие пробелы и маркеры цитаты до маркера списка. */
  indent: string;
  /** Маркер списка: `-`, `+` или `*`. */
  bullet: string;
  /** Символ внутри `[ ]`: ` `, `x`, `X`, `-`, `>` и т.п. */
  checkChar: string;
  /** Текст после закрывающей скобки (без завершающего перевода строки). */
  text: string;
}

export interface SubtaskSummary {
  total: number;
  done: number;
  open: number;
}

export interface SubtaskDisplayOptions {
  indicator: boolean;
  cardCheckbox: boolean;
  subtaskText: boolean;
  subtaskCheckbox: boolean;
}

export const DEFAULT_SUBTASK_DISPLAY: SubtaskDisplayOptions = {
  indicator: false,
  cardCheckbox: false,
  subtaskText: false,
  subtaskCheckbox: false,
};

/**
 * `subtask-display` приходит из настроек как произвольный JSON. Любое
 * отсутствующее/непонятное поле считается `false` — дефолт D31: новые ключи
 * поведение не меняют.
 */
export function normalizeSubtaskDisplay(value: unknown): SubtaskDisplayOptions {
  if (!value || typeof value !== 'object') {
    return { ...DEFAULT_SUBTASK_DISPLAY };
  }

  const raw = value as Record<string, unknown>;

  return {
    indicator: raw.indicator === true,
    cardCheckbox: raw.cardCheckbox === true,
    subtaskText: raw.subtaskText === true,
    subtaskCheckbox: raw.subtaskCheckbox === true,
  };
}

export function hasAnySubtaskDisplay(options: SubtaskDisplayOptions): boolean {
  return options.indicator || options.cardCheckbox || options.subtaskText || options.subtaskCheckbox;
}

export interface EntityWithChildren {
  id?: string;
  data?: unknown;
  children?: EntityWithChildren[];
}

/** Finds the current entity path by stable ID, so a stale card render cannot update a reused index. */
export function findEntityPathById(root: EntityWithChildren, targetId: string): number[] | null {
  const visit = (entity: EntityWithChildren, path: number[]): number[] | null => {
    if (entity.id === targetId) return path;

    for (let index = 0; index < (entity.children || []).length; index += 1) {
      const found = visit(entity.children[index], [...path, index]);
      if (found) return found;
    }

    return null;
  };

  return visit(root, []);
}

export interface CurrentSubtaskRef {
  path: number[];
  titleRaw: string;
  checkbox: SubtaskLine;
}

/** Resolves a checkbox against the current board, rejecting stale IDs or card text. */
export function findCurrentSubtask(
  root: EntityWithChildren,
  targetId: string,
  expectedTitleRaw: string,
  checkboxIndex: number
): CurrentSubtaskRef | null {
  const path = findEntityPathById(root, targetId);
  if (!path || path.length === 0) return null;

  let entity: EntityWithChildren | undefined = root;
  for (const index of path) entity = entity?.children?.[index];

  const data = entity?.data;
  if (
    !entity || entity.id !== targetId ||
    !data || typeof data !== 'object' || !('titleRaw' in data) ||
    typeof data.titleRaw !== 'string' || data.titleRaw !== expectedTitleRaw
  ) return null;

  const titleRaw = data.titleRaw;
  const checkbox = parseSubtasks(titleRaw)[checkboxIndex];
  if (!checkbox) return null;

  return {
    path,
    titleRaw,
    checkbox,
  };
}

/**
 * Produces the card-body markdown for the independent subtask text/checkbox switches.
 * This changes only the rendered copy; the item source remains untouched until the
 * checkbox handler writes a one-character patch through StateManager.
 */
export function renderSubtaskMarkdown(title: string, options: SubtaskDisplayOptions): string {
  const lines = parseSubtasks(title);
  if (lines.length === 0) return title;

  const parts = splitLines(title);
  const showText = options.subtaskText;
  const showCheckbox = options.subtaskCheckbox;

  for (const task of [...lines].reverse()) {
    const partIndex = task.lineIndex * 2;

    if (showText && showCheckbox) continue;

    if (!showText && !showCheckbox) {
      // Remove the row and its following line ending, when present. Keeping the
      // preceding separator avoids joining adjacent prose while preventing a
      // blank paragraph for every hidden subtask.
      parts.splice(partIndex, partIndex + 1 < parts.length ? 2 : 1);
      continue;
    }

    if (showText) {
      // Keep a normal Markdown list item, without exposing a checkbox control.
      parts[partIndex] = `${task.indent}${task.bullet}${task.text}`;
      continue;
    }

    // Checkbox-only mode retains task syntax and original status, but omits the
    // description. Preserve the original space after `]` if one was present.
    const suffix = /^[ \t]*/.exec(task.text)?.[0] ?? '';
    parts[partIndex] = `${task.indent}${task.bullet} [${task.checkChar}]${suffix}`;
  }

  return parts.join('');
}

/**
 * Чекбокс задачи: `- [ ]`, `* [x]`, `> - [X]`, с любыми отступами.
 *
 * ВАЖНО: пробел после `]` принадлежит тексту подзадачи, а не чекбоксу.
 * Поэтому группа 5 — только `]`, без «съедания» следующего пробела: иначе
 * `text` теряет ведущий пробел и перестаёт быть байт-в-байт.
 */
const CHECKBOX_LINE = /^((?:[ \t]*>[ \t]*)*[ \t]*)([-+*])([ \t]+\[)([^\]])(\])(.*)$/;

/** Разбивает текст на пары «строка, разделитель», сохраняя разделители как есть. */
function splitLines(text: string): string[] {
  return text.split(/(\r\n|\n|\r)/);
}

export function parseSubtasks(titleRaw: string): SubtaskLine[] {
  const parts = splitLines(titleRaw);
  const out: SubtaskLine[] = [];
  let fence: { char: string; length: number } | null = null;

  for (let i = 0; i < parts.length; i += 2) {
    const line = parts[i];
    const delimiter = /^\s*(`{3,}|~{3,})/.exec(line);
    if (delimiter) {
      if (!fence) fence = { char: delimiter[1][0], length: delimiter[1].length };
      else if (delimiter[1][0] === fence.char && delimiter[1].length >= fence.length && /^\s*(`+|~+)\s*$/.test(line)) fence = null;
      continue;
    }
    if (fence) continue;
    const match = CHECKBOX_LINE.exec(line);

    if (!match) continue;

    out.push({
      lineIndex: i / 2,
      checkboxIndex: out.length,
      indent: match[1],
      bullet: match[2],
      checkChar: match[4],
      text: match[6],
    });
  }

  return out;
}

/** По умолчанию «выполнена» = любой непробельный символ в чекбоксе (так же, как `checked` в плагине). */
export function isSubtaskDone(checkChar: string): boolean {
  return checkChar.trim() !== '';
}

export function summarizeSubtasks(
  lines: SubtaskLine[],
  isDone: (checkChar: string) => boolean = isSubtaskDone
): SubtaskSummary {
  let done = 0;

  for (const line of lines) {
    if (isDone(line.checkChar)) done += 1;
  }

  return { total: lines.length, done, open: lines.length - done };
}

/** Текст индикатора: `2/5`. При отсутствии подзадач возвращает пустую строку. */
export function formatSubtaskIndicator(summary: SubtaskSummary): string {
  if (summary.total === 0) return '';
  return `${summary.done}/${summary.total}`;
}

/**
 * Переключает ровно один вложенный чекбокс.
 *
 * Возвращает `null`, если чекбокса с таким индексом нет или символ не меняется
 * (тогда записывать в файл нечего — D28). Разделители строк, отступы, маркеры и
 * текст остальных строк не трогаются.
 */
export function toggleSubtaskLine(
  titleRaw: string,
  checkboxIndex: number,
  nextChar: string
): string | null {
  if (!Number.isInteger(checkboxIndex) || checkboxIndex < 0) return null;
  if (typeof nextChar !== 'string' || nextChar.length !== 1 || nextChar === ']') return null;

  const parts = splitLines(titleRaw);
  const taskLineIndices = new Set(parseSubtasks(titleRaw).map(line => line.lineIndex));
  let checkbox = 0;

  for (let i = 0; i < parts.length; i += 2) {
    if (!taskLineIndices.has(i / 2)) continue;
    const line = parts[i];
    const match = CHECKBOX_LINE.exec(line);

    if (!match) continue;

    if (checkbox === checkboxIndex) {
      if (match[4] === nextChar) return null;

      const prefixLength = match[1].length + match[2].length + match[3].length;
      parts[i] =
        line.slice(0, prefixLength) + nextChar + line.slice(prefixLength + 1);

      return parts.join('');
    }

    checkbox += 1;
  }

  return null;
}

/** Готовит строку карточки для индикатора/текста без новой записи в файл. */
export function describeSubtasks(titleRaw: string, isDone: (checkChar: string) => boolean = isSubtaskDone): {
  lines: SubtaskLine[];
  summary: SubtaskSummary;
  indicator: string;
} {
  const lines = parseSubtasks(titleRaw);
  const summary = summarizeSubtasks(lines, isDone);

  return { lines, summary, indicator: formatSubtaskIndicator(summary) };
}
