/**
 * K01 — чистый адаптер стандартных переменных Obsidian Templates.
 *
 * Модуль намеренно не импортирует `obsidian`: он тестируется в обычном Node.
 * Поддерживаются только `{{title}}`, `{{date}}`, `{{time}}` и их варианты с
 * форматом (`{{date:YYYY-MM-DD}}`). Неизвестные placeholders (`{{query.file.path}}`,
 * `{{cursor}}` и т.п.) остаются как есть — никакой код по ним не исполняется.
 */

export interface TemplateVariableContext {
  title: string;
  formatDate: (format: string) => string;
  formatTime: (format: string) => string;
  defaultDateFormat?: string;
  defaultTimeFormat?: string;
}

export const FALLBACK_DATE_FORMAT = 'YYYY-MM-DD';
export const FALLBACK_TIME_FORMAT = 'HH:mm';

/** Templater-синтаксис. Такой шаблон не обрабатывается автоматически. */
export const TEMPLATER_SYNTAX_RE = /<%/;

export function hasTemplaterSyntax(content: string): boolean {
  return TEMPLATER_SYNTAX_RE.test(content || '');
}

const VARIABLE_RE = /\{\{\s*(title|date|time)\s*(?::([^}]*))?\}\}/g;

export function renderTemplateVariables(
  content: string,
  context: TemplateVariableContext
): string {
  if (!content) return '';

  return content.replace(VARIABLE_RE, (_match, name: string, format?: string) => {
    const trimmedFormat = (format || '').trim();

    if (name === 'title') return context.title;

    if (name === 'date') {
      return context.formatDate(
        trimmedFormat || context.defaultDateFormat || FALLBACK_DATE_FORMAT
      );
    }

    return context.formatTime(trimmedFormat || context.defaultTimeFormat || FALLBACK_TIME_FORMAT);
  });
}
