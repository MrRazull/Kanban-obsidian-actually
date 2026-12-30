import { parseTaskLine } from '../../features/taskBindingSource';

/**
 * Map the editor selection and undo history through a single generated block ID.
 * Replacing the whole document, even without adding history, discards prior edits.
 * All other synchronization continues to use the normal editor path.
 */
export function meetingAnchorChange(before: string, after: string) {
  const size = Math.abs(after.length - before.length);
  if (size !== ' ^kt-'.length + 16) return;
  const adding = before.length < after.length;
  const shorter = adding ? before : after;
  const longer = adding ? after : before;
  let from = 0;
  while (from < shorter.length && shorter[from] === longer[from]) from++;
  // The separating space can also be the first trailing space of the old line.
  if (longer[from] === '^' && longer[from - 1] === ' ') from--;
  const anchor = longer.slice(from, from + size);
  if (!/^ \^kt-[a-f0-9]{16}$/.test(anchor) || longer.slice(from + size) !== shorter.slice(from)) return;

  const start = shorter.lastIndexOf('\n', from - 1) + 1;
  const end = shorter.indexOf('\n', from);
  const line = shorter.slice(start, end < 0 ? undefined : end);
  const task = parseTaskLine(line);
  if (!task || task.status !== ' ' || task.blockId || start + line.trimEnd().length !== from) return;
  return { from, to: adding ? from : from + size, insert: adding ? anchor : '' };
}
