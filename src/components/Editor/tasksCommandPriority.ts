const TASKS_PLUGIN_ID = 'obsidian-tasks-plugin';
const TASKS_CAPTURE_COMMAND_ID = 'obsidian-tasks-plugin:insert-task-line';
const TASKS_CAPTURE_TOKEN = /(?:^|\s)(?:@@?\/(?:task|задача))$/;

type RuntimeApp = {
  plugins?: { plugins?: Record<string, unknown> };
  commands?: {
    findCommand?: (commandId: string) => unknown;
    commands?: Record<string, unknown>;
  };
};

type EditorText = { getLine: (line: number) => unknown };
type CursorPosition = { line: number; ch: number };

export function shouldYieldToTasksCapture(
  app: RuntimeApp | null | undefined,
  editor: EditorText | null | undefined,
  cursor: CursorPosition | null | undefined
): boolean {
  if (!app?.plugins?.plugins?.[TASKS_PLUGIN_ID] || !editor || !cursor) return false;

  const commands = app.commands;
  if (!commands) return false;

  let captureCommand: unknown;
  try {
    captureCommand =
      commands.findCommand?.(TASKS_CAPTURE_COMMAND_ID) ??
      commands.commands?.[TASKS_CAPTURE_COMMAND_ID];
  } catch {
    return false;
  }
  if (!captureCommand) return false;

  if (
    !Number.isInteger(cursor.line) ||
    !Number.isInteger(cursor.ch) ||
    cursor.line < 0 ||
    cursor.ch < 0
  ) {
    return false;
  }

  let line: unknown;
  try {
    line = editor.getLine(cursor.line);
  } catch {
    return false;
  }

  if (typeof line !== 'string' || cursor.ch > line.length) return false;
  return TASKS_CAPTURE_TOKEN.test(line.slice(0, cursor.ch));
}
