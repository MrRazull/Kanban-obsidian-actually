/**
 * F2 — датированный блок в существующей накопительной заметке.
 *
 * Чистый модуль: не импортирует `obsidian`. Правила:
 *  1. уровень заголовка берётся по устойчивым последним H2/H3 с датой, иначе H2;
 *  2. блок добавляется в конец файла, существующие байты не меняются;
 *  3. повторная дата не переименовывает старый заголовок: новый получает время,
 *     затем различающий суффикс;
 *  4. закрытый код/комментарий в конце файла — отказ от автоматической вставки;
 *  5. повторный YAML/H1, участники и обязательные «итоги» не добавляются.
 */

export interface HeadingInfo {
  level: number;
  text: string;
  line: number;
}

export interface DatedBlockRequest {
  markdown: string;
  dateLabel: string;
  timeLabel: string;
  newline?: string;
  firstItemText?: string;
}

export interface DatedBlockResult {
  ok: boolean;
  markdown?: string;
  heading?: string;
  headingLevel?: number;
  error?: 'end-inside-code-or-comment';
}

const HEADING_RE = /^(#{1,6})\s+(.*\S)\s*$/;

function detectNewline(markdown: string): string {
  return markdown.includes('\r\n') ? '\r\n' : '\n';
}

/**
 * Заголовки вне fenced-кода и вне %%комментариев%%. Frontmatter пропускается.
 */
export function parseHeadings(markdown: string): HeadingInfo[] {
  const lines = (markdown || '').split(/\r?\n/);
  const headings: HeadingInfo[] = [];

  let inFence = false;
  let fenceMarker = '';
  let inComment = false;
  let inFrontmatter = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (i === 0 && line.trim() === '---') {
      inFrontmatter = true;
      continue;
    }

    if (inFrontmatter) {
      if (line.trim() === '---') inFrontmatter = false;
      continue;
    }

    const fenceMatch = line.match(/^\s*(```+|~~~+)/);

    if (fenceMatch) {
      if (!inFence) {
        inFence = true;
        fenceMarker = fenceMatch[1][0];
      } else if (fenceMatch[1][0] === fenceMarker) {
        inFence = false;
      }
      continue;
    }

    if (inFence) continue;

    if (line.includes('%%')) {
      const first = line.indexOf('%%');
      const second = line.indexOf('%%', first + 2);

      if (second >= 0) continue;
      inComment = !inComment;
      continue;
    }

    if (inComment) continue;

    const match = line.match(HEADING_RE);
    if (match) headings.push({ level: match[1].length, text: match[2].trim(), line: i });
  }

  return headings;
}

const DATE_HEADING_RE = /\d{4}-\d{2}-\d{2}|\d{2}\.\d{2}\.\d{4}/;

/** Уровень по последнему устойчивому H2/H3 с датой; по умолчанию H2. */
export function chooseDateHeadingLevel(headings: HeadingInfo[]): 2 | 3 {
  for (let i = headings.length - 1; i >= 0; i--) {
    const heading = headings[i];

    if ((heading.level === 2 || heading.level === 3) && DATE_HEADING_RE.test(heading.text)) {
      return heading.level as 2 | 3;
    }
  }

  return 2;
}

export function makeUniqueHeading(
  baseHeading: string,
  timeLabel: string,
  existingHeadings: string[]
): string {
  const taken = new Set(existingHeadings.map((h) => h.trim()));

  if (!taken.has(baseHeading)) return baseHeading;

  const withTime = `${baseHeading} ${timeLabel}`;
  if (!taken.has(withTime)) return withTime;

  for (let suffix = 2; suffix < 100; suffix++) {
    const candidate = `${withTime} (${suffix})`;

    if (!taken.has(candidate)) return candidate;
  }

  return `${withTime} (${Date.now()})`;
}

/**
 * Проверяет, что конец файла не находится внутри незакрытого fenced-кода
 * или %%комментария%%.
 */
export function isEndInsideOpenCodeOrComment(markdown: string): boolean {
  const lines = (markdown || '').split(/\r?\n/);

  let inFence = false;
  let fenceMarker = '';
  let inComment = false;
  let inFrontmatter = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (i === 0 && line.trim() === '---') {
      inFrontmatter = true;
      continue;
    }

    if (inFrontmatter) {
      if (line.trim() === '---') inFrontmatter = false;
      continue;
    }

    const fenceMatch = line.match(/^\s*(```+|~~~+)/);

    if (fenceMatch) {
      if (!inFence) {
        inFence = true;
        fenceMarker = fenceMatch[1][0];
      } else if (fenceMatch[1][0] === fenceMarker) {
        inFence = false;
      }
      continue;
    }

    if (inFence) continue;

    const tokens = line.match(/%%/g);

    if (tokens && tokens.length % 2 === 1) inComment = !inComment;
  }

  return inFence || inComment;
}

function trimTrailingBlankLines(markdown: string, newline: string): string {
  return markdown.replace(/(\r?\n)+$/, '') + newline;
}

export function buildDatedBlock(
  heading: string,
  level: number,
  newline: string,
  firstItemText?: string
): string {
  const marker = '#'.repeat(Math.min(Math.max(level, 2), 3));
  const item = (firstItemText || '').trim();
  const body = item ? `- ${item}` : '';

  return [`${marker} ${heading}`, '', body, ''].join(newline);
}

export function appendDatedBlock(request: DatedBlockRequest): DatedBlockResult {
  const markdown = request.markdown || '';
  const newline = request.newline || detectNewline(markdown);

  if (isEndInsideOpenCodeOrComment(markdown)) {
    return { ok: false, error: 'end-inside-code-or-comment' };
  }

  const headings = parseHeadings(markdown);
  const level = chooseDateHeadingLevel(headings);
  const heading = makeUniqueHeading(
    request.dateLabel,
    request.timeLabel,
    headings.map((h) => h.text)
  );

  const base = markdown.trim().length === 0 ? '' : trimTrailingBlankLines(markdown, newline);
  const separator = base === '' ? '' : newline;
  const block = buildDatedBlock(heading, level, newline, request.firstItemText);
  const next = `${base}${separator}${block}`;

  return { ok: true, markdown: next, heading, headingLevel: level };
}
