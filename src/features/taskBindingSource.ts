/** The source note owns the checkbox. No text from this cache is written to a board. */
export interface SourceTask {
  line: string;
  number: number;
  status: string;
  title: string;
  blockId?: string;
}

export function parseTaskLine(line: string, number = -1): SourceTask | null {
  const match = /^(?:[ \t]*>[ \t]?)*[ \t]*(?:[-+*]|\d+[.)])[ \t]+\[([^\]\r\n])\][ \t]+([^\r\n]+)$/.exec(line);
  if (!match) return null;
  const text = match[2].trimEnd();
  const id = /(?:^|[ \t])\^([a-zA-Z0-9-]+)$/.exec(text);
  const title = text.slice(0, id?.index).trim();
  return title ? { line, number, status: match[1], title, blockId: id?.[1] } : null;
}

export function taskId(line: string) {
  return /[ \t]\^([a-zA-Z0-9-]+)[ \t]*$/.exec(line)?.[1];
}

export type SourceProblem = 'missing' | 'duplicate' | 'invalid' | 'unavailable' | 'unreadable' | 'board';

export function sourceProblemText(problem: SourceProblem, id: string) {
  switch (problem) {
    case 'duplicate': return 'Идентификатор ^' + id + ' повторяется. Проверьте заметку.';
    case 'invalid': return 'У блока ^' + id + ' нет доступного чекбокса. Проверьте заметку.';
    case 'unavailable': return 'Заметка не найдена. Проверьте путь или снимите связь.';
    case 'unreadable': return 'Не удалось прочитать заметку. Попробуйте открыть её снова.';
    case 'board': return 'Вместо заметки по этому пути открывается доска. Проверьте связь.';
    case 'missing': return 'Блок ^' + id + ' не найден. Проверьте заметку или снимите связь.';
  }
}

// Respect fenced examples, frontmatter and comments. Only keep requested IDs.
// null means the anchor occurred more than once or was on a non-task block.
export function readSourceTasks(
  text: string,
  wanted: ReadonlySet<string>,
  problems?: Map<string, SourceProblem>
) {
  const found = new Map<string, SourceTask | null>();
  walk(text, (line, number, active) => {
    if (!line.includes('^')) return;
    const id = taskId(line) || (/^[ \t]*\^([a-zA-Z0-9-]+)[ \t]*$/.exec(line)?.[1]);
    if (id && wanted.has(id)) {
      const duplicate = found.has(id);
      const task = active && !duplicate ? parseTaskLine(line, number) : null;
      if (!task) problems?.set(id, duplicate ? 'duplicate' : 'invalid');
      found.set(id, task);
    }
  });
  return found;
}

function walk(text: string, each: (line: string, number: number, active: boolean) => void) {
  let index = 0, number = 0, fence = '', comment = '', yaml = false;
  while (index < text.length) {
    const n = text.indexOf('\n', index);
    const end = n < 0 ? text.length : n;
    const line = text.slice(index, end - (text.charAt(end - 1) === '\r' ? 1 : 0));
    if (number === 0 && /^\uFEFF?---\s*$/.test(line)) yaml = true;
    if (yaml) {
      if (number > 0 && /^(?:---|\.\.\.)\s*$/.test(line)) yaml = false;
    } else {
      const match = /^(?:[ \t]*>)*[ \t]*(`{3,}|~{3,})/.exec(line);
      const active = !fence && !comment && !match;
      if (fence) {
        if (match?.[1].startsWith(fence) && !line.slice(match[0].length).trim()) fence = '';
      } else if (comment) {
        if (line.includes(comment)) comment = '';
      } else if (match) {
        fence = match[1];
      } else if (line.includes('<!--') && !line.includes('-->')) {
        comment = '-->';
      } else if (line.includes('%%') && line.split('%%').length % 2 === 0) {
        comment = '%%';
      }
      each(line, number, active);
    }
    number++;
    index = end + 1;
  }
}

export function selectSourceTask(text: string, line: string, number: number): SourceTask {
  const matches: SourceTask[] = [];
  walk(text, (value, n, active) => {
    if (active && value === line && (number < 0 || n === number)) {
      const row = parseTaskLine(value, n);
      if (row) matches.push(row);
    }
  });
  if (matches.length !== 1) throw new Error('Задача изменилась или переместилась. Найдите её заново.');
  const task = matches[0];
  if (task.blockId && readSourceTasks(text, new Set([task.blockId])).get(task.blockId)?.number !== task.number) {
    throw new Error('В заметке повторяется идентификатор блока. Проверьте исходную задачу.');
  }
  return task;
}

export function replaceLine(text: string, task: SourceTask, next: string) {
  let start = 0;
  for (let i = 0; i < task.number; i++) {
    start = text.indexOf('\n', start) + 1;
    if (!start) throw new Error('Задача переместилась.');
  }
  const end = start + task.line.length;
  if (text.slice(start, end) !== task.line || (end < text.length && !/^[\r\n]$/.test(text[end]))) {
    throw new Error('Задача уже изменилась. Откройте её заново.');
  }
  return text.slice(0, start) + next.replace(/\r?\n/g, text.includes('\r\n') ? '\r\n' : '\n') + text.slice(end);
}

/** Refuse stale edits and invalid API responses instead of guessing an occurrence. */
export function applyTaskEdit(text: string, expected: SourceTask, value: string) {
  const id = expected.blockId;
  const current = id && readSourceTasks(text, new Set([id])).get(id);
  if (!current || current.line !== expected.line) {
    throw new Error('Задача в заметке изменилась. Откройте её заново, чтобы сохранить правки.');
  }
  const lines = value.split(/\r?\n/);
  const tasks = lines.map((line) => parseTaskLine(line));
  if (lines.length > 2 || tasks.some((task) => !task) ||
      tasks.filter((task) => task.blockId === id).length !== 1 ||
      tasks.some((task) => task.blockId && task.blockId !== id)) {
    throw new Error('Tasks изменил ссылку на задачу. Откройте её в исходной заметке.');
  }
  return replaceLine(text, current, value);
}

export function autoLane(statusDone: boolean, current: string, open: string, done: string) {
  if (!open || !done || open === done) return null;
  if (statusDone && current !== done) return done;
  if (!statusDone && current === done) return open;
  return null;
}
