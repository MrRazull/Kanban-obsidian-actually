/** A summary may make a single plain next step a task. Treat existing Markdown as user content. */
export function meetingTaskText(step: string): string | null {
  const title = step.trim();
  if (!title || /[\r\n\u2028\u2029]/.test(step)) return null;
  if (/^(?:(?:[-+*]|\d+[.)])\s+)?\[[^\]]?\](?:\s|$)/.test(title)) return null;
  if (/^(?:[-+*>]\s|\d+[.)]\s|#{1,6}\s|[~\x60]{3}|%%|<!--)/.test(title)) return null;
  return title;
}

export function nextStepMarkdown(step: string, label: string, asTask = false): string {
  const task = asTask && meetingTaskText(step);
  if (task) return '  - [ ] ' + task;
  return '  - ' + label + ': ' + step.replace(/\r\n|\r|\n/g, (ending) => ending + '    ');
}
