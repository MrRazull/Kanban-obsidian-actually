import { parseTaskLine } from '../../features/taskBindingSource';

export interface MeetingItem {
  /** Exact source text, including indentation, status and any block ID. */
  line: string;
  lineNumber: number;
  title: string;
  heading: string;
}

export interface MeetingItemGroup {
  /** Calendar date in ISO order. The empty key holds rows outside dated sections. */
  date: string;
  items: MeetingItem[];
}

const dateMarker = /(?:^|[^0-9])([0-9]{4}-[0-9]{2}-[0-9]{2}|[0-9]{2}\.[0-9]{2}\.[0-9]{4})(?![0-9])/g;

function calendarDate(token: string): string {
  const iso = token.includes('.') ? token.split('.').reverse().join('-') : token;
  const [year, month, day] = iso.split('-').map(Number);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return year > 0 && day > 0 && day <= days[month - 1] ? iso : '';
}

function sectionDate(heading: string, parent: string) {
  const plain = heading.replace(/(`+).*?\1/g, '');
  dateMarker.lastIndex = 0;
  const match = dateMarker.exec(plain);
  if (!match) return parent;
  // A range or an invalid date must not accidentally inherit the parent meeting.
  if (dateMarker.exec(plain)) return '';
  return calendarDate(match[1]);
}

interface MarkdownState {
  comment: string;
  fence: string;
  list: number[];
  quote: number;
}

/** Remove comments without interpreting comment delimiters in code spans. */
function visibleText(line: string, state: MarkdownState) {
  let index = 0;
  let visible = '';
  const token = /`+|%%|<!--/g;
  while (index < line.length) {
    if (state.comment) {
      const end = line.indexOf(state.comment, index);
      if (end < 0) break;
      index = end + state.comment.length;
      state.comment = '';
      continue;
    }
    token.lastIndex = index;
    const next = token.exec(line);
    if (!next) return visible + line.slice(index);
    visible += line.slice(index, next.index);
    index = token.lastIndex;
    if (next[0][0] === '`') {
      const end = line.indexOf(next[0], index);
      if (end >= 0) index = end + next[0].length;
      visible += line.slice(next.index, index);
    } else {
      state.comment = next[0] === '%%' ? '%%' : '-->';
    }
  }
  return visible;
}

/** Four extra spaces start a code block. A list item's own indent does not. */
function visibleLine(raw: string, state: MarkdownState) {
  const quote = /^(?: {0,3}>[ \t]?)+/.exec(raw)?.[0] || '';
  const content = raw.slice(quote.length).replace(/^\s+/, value => value.replace(/\t/g, '    '));
  const fence = /^[ \t]*(`{3,}|~{3,})(.*)$/.exec(content);
  if (state.fence) {
    if (fence?.[1].startsWith(state.fence) && !fence[2].trim()) state.fence = '';
    return '';
  }
  if (state.comment) {
    visibleText(raw, state);
    return '';
  }
  if (!content.trim()) return '';
  const depth = quote.split('>').length - 1;
  if (state.quote !== depth) state.list.length = 0;
  state.quote = depth;
  const indent = content.length - content.trimStart().length;
  while (state.list.length && state.list[state.list.length - 1] > indent) state.list.pop();
  if (indent >= (state.list[state.list.length - 1] || 0) + 4) return '';
  const marker = /^ *(?:[-+*]|\d+[.)])[ \t]+/.exec(content)?.[0];
  if (marker) state.list.push(marker.length);
  const opening = fence || (marker && /^(`{3,}|~{3,})(.*)$/.exec(content.slice(marker.length)));
  if (opening) {
    state.fence = opening[1];
    return '';
  }
  return visibleText(raw, state);
}

/** One pass over one saved note. Heading dates never become task dates. */
export function pastMeetingItems(markdown: string) {
  const groups = new Map<string, MeetingItemGroup>();
  const dates = new Set<string>();
  const sections: { level: number; date: string; heading: string }[] = [];
  const state: MarkdownState = { comment: '', fence: '', list: [], quote: 0 };
  const lines = markdown.split(/\r\n?|\n/);
  let yaml = /^\uFEFF?---[ \t]*$/.test(lines[0]);
  let latest = '';
  let total = 0;
  for (let lineNumber = 0; lineNumber < lines.length; lineNumber++) {
    const line = lines[lineNumber];
    if (yaml) {
      if (lineNumber && /^(?:---|\.\.\.)[ \t]*(?:#.*)?$/.test(line)) yaml = false;
      continue;
    }
    const raw = lineNumber ? line : line.replace(/^\uFEFF/, '');
    const visible = visibleLine(raw, state);
    if (!visible) continue;
    const heading = /^ {0,3}(#{1,6})(?:[ \t]+(.*)|$)/.exec(visible);
    if (heading) {
      const level = heading[1].length;
      while (sections.length && sections[sections.length - 1].level >= level) sections.pop();
      const label = (heading[2] || '').replace(/[ \t]+#+[ \t]*$/, '').trim();
      const date = sectionDate(label, sections[sections.length - 1]?.date || '');
      if (date) {
        dates.add(date);
        if (date > latest) latest = date;
      }
      sections.push({ level, date, heading: label });
      continue;
    }
    if (!visible.includes('[ ]')) continue;
    const task = parseTaskLine(visible);
    if (task?.status !== ' ' || (visible !== raw && !parseTaskLine(raw))) continue;
    const section = sections[sections.length - 1];
    const date = section?.date || '';
    if (!groups.has(date)) groups.set(date, { date, items: [] });
    groups.get(date).items.push({ line, lineNumber, title: task.title, heading: section?.heading || '' });
    total++;
  }
  const all = [...groups.values()].sort((a, b) => a.date === b.date ? 0 : a.date > b.date ? -1 : 1);
  const previous = all.filter(group => group.date && group.date < latest);
  const previousCount = previous.reduce((n, group) => n + group.items.length, 0);
  return { all, previous, total, latest, previousCount, dateCount: dates.size };
}
