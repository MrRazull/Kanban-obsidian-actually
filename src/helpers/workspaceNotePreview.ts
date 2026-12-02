type TaskItem = { checked: boolean; text: string };

export function isTasksQueryDateControl(target?: Element | null): boolean {
  const date = target?.closest?.('.task-created, .task-start, .task-scheduled, .task-due, .task-done, .task-cancelled');
  return !!date?.closest('.plugin-tasks-query-result');
}

type PreviewBlock =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'rule' }
  | { kind: 'code' | 'quote' | 'paragraph'; text: string }
  | { kind: 'tasks'; items: TaskItem[] }
  | { kind: 'list'; ordered: boolean; items: string[] };

const FENCE = /^\s*(`{3,}|~{3,})/;
const HEADING = /^\s*(#{1,6})\s+(.+?)\s*#*\s*$/;
const RULE = /^\s*(?:[-*_]\s*){3,}$/;
const QUOTE = /^\s*>\s?(.*)$/;
const TASK = /^\s*[-*+]\s+\[([ xX])\](?:\s+(.*))?$/;
const LIST = /^\s*(?:[-*+]|(\d+[.)]))\s+(.*)$/;

function taskItem(match: RegExpMatchArray): TaskItem {
  return { checked: match[1] !== ' ', text: match[2] ?? '' };
}

function startsBlock(line: string): boolean {
  return !line.trim() || FENCE.test(line) || /^\s*#{1,6}\s+/.test(line) ||
    QUOTE.test(line) || RULE.test(line) || LIST.test(line);
}

/** Parse the lightweight, noninteractive preview of a working note. */
export function parseWorkspaceNotePreview(markdown: string): PreviewBlock[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const blocks: PreviewBlock[] = [];
  let index = 0;

  while (index < lines.length) {
    // Consume the first line even when it is an unfinished Markdown marker.
    const line = lines[index++];
    if (!line.trim()) continue;

    const fence = line.match(FENCE);
    if (fence) {
      const marker = fence[1];
      const closingFence = new RegExp(`^\\s*${marker[0]}{${marker.length},}\\s*$`);
      const code = [];
      while (index < lines.length && !closingFence.test(lines[index])) code.push(lines[index++]);
      if (index < lines.length) index++;
      blocks.push({ kind: 'code', text: code.join('\n') });
      continue;
    }

    const heading = line.match(HEADING);
    if (heading) {
      blocks.push({ kind: 'heading', level: heading[1].length, text: heading[2] });
      continue;
    }

    if (RULE.test(line)) {
      blocks.push({ kind: 'rule' });
      continue;
    }

    const quote = line.match(QUOTE);
    if (quote) {
      const text = [quote[1]];
      while (index < lines.length) {
        const next = lines[index].match(QUOTE);
        if (!next) break;
        text.push(next[1]);
        index++;
      }
      blocks.push({ kind: 'quote', text: text.join(' ') });
      continue;
    }

    const task = line.match(TASK);
    if (task) {
      const items = [taskItem(task)];
      while (index < lines.length) {
        const next = lines[index].match(TASK);
        if (!next) break;
        items.push(taskItem(next));
        index++;
      }
      blocks.push({ kind: 'tasks', items });
      continue;
    }

    const list = line.match(LIST);
    if (list) {
      const ordered = Boolean(list[1]);
      const items = [list[2]];
      while (index < lines.length) {
        const next = lines[index].match(LIST);
        if (!next || Boolean(next[1]) !== ordered || TASK.test(lines[index])) break;
        items.push(next[2]);
        index++;
      }
      blocks.push({ kind: 'list', ordered, items });
      continue;
    }

    const paragraph = [line];
    while (index < lines.length && !startsBlock(lines[index])) paragraph.push(lines[index++]);
    blocks.push({ kind: 'paragraph', text: paragraph.join(' ') });
  }

  return blocks;
}
