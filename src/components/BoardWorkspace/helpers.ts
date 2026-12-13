import { moment } from 'obsidian';

import { collectCancelledSymbols, collectDoneSymbols, getCheckCharKind } from '../../helpers/taskStatus';
import { parseSubtasks } from '../Item/subtasks';
import type { Item } from '../types';
import { nextStepMarkdown } from './meetingActions';
import type { AgendaStatus, BoardAgendaItem } from './types';

export interface MeetingSummaryLabels {
  title: string;
  sourceUnavailable: string;
  pending: string;
  discussed: string;
  deferred: string;
  decision: string;
  nextStep: string;
}

export function getCardTitleParts(title: string): { title: string; description: string } {
  const lineBreak = title.search(/\r?\n/);
  if (lineBreak < 0) return { title, description: '' };

  const lineEndingLength = title.slice(lineBreak, lineBreak + 2) === '\r\n' ? 2 : 1;
  return {
    title: title.slice(0, lineBreak),
    description: title.slice(lineBreak + lineEndingLength),
  };
}

export function getTaskStatusLabel(
  item: Item,
  settings: { coreStatuses?: Array<{ symbol?: string; type?: string }>; customStatuses?: Array<{ symbol?: string; type?: string }> } | null | undefined
): 'open' | 'done' | 'cancelled' {
  const status = getCheckCharKind(
    item.data.checkChar,
    collectDoneSymbols(settings),
    collectCancelledSymbols(settings)
  );
  return status === 'done' ? 'done' : status === 'cancelled' ? 'cancelled' : 'open';
}

export interface CardDateField {
  key: string;
  label: string;
  value: string;
}

const dateFieldLabels: Record<string, string> = {
  start: 'Start',
  created: 'Created',
  scheduled: 'Scheduled',
  due: 'Due',
  completion: 'Completed at',
  cancelled: 'Cancelled at',
};

export function getCardDateFields(item: Item): CardDateField[] {
  const fields = (item.data.metadata.inlineMetadata || [])
    .filter((field) => dateFieldLabels[field.key] && field.value)
    .map((field) => ({ key: field.key, label: dateFieldLabels[field.key], value: field.value }));

  if (!fields.some((field) => field.key === 'due') && item.data.metadata.dateStr) {
    fields.push({ key: 'due', label: 'Due', value: item.data.metadata.dateStr });
  }

  if (item.data.metadata.timeStr) {
    fields.push({ key: 'time', label: 'Time', value: item.data.metadata.timeStr });
  }

  return fields;
}

export function formatWorkspaceDate(
  value: string,
  dateFormat: string | undefined,
  displayFormat: string | undefined
): string {
  const parsed = moment(value, dateFormat);
  return parsed.isValid() ? parsed.format(displayFormat || 'D MMM YYYY') : value;
}

export function getCardRecurrence(item: Item): string | undefined {
  return item.data.metadata.inlineMetadata?.find((field) => field.key === 'repeat')?.value;
}

export function getCardSubtasks(item: Item) {
  return parseSubtasks(item.data.titleRaw);
}

export function getSubtaskDate(text: string): string | undefined {
  return /(?:📅|🗓️?)\s*(\d{4}-\d{2}-\d{2})/u.exec(text)?.[1];
}

function formatDraft(text: string): string {
  return text.replace(/\r\n|\r|\n/g, (lineEnding) => `${lineEnding}    `);
}

function agendaStatusLabel(status: AgendaStatus, labels: MeetingSummaryLabels): string {
  if (status === 'discussed') return labels.discussed;
  if (status === 'deferred') return labels.deferred;
  return labels.pending;
}

/** Build an export preview from the user agenda, using only source links returned by the reader. */
export function buildMeetingSummary(
  agenda: readonly (BoardAgendaItem & { sourceLink?: string })[],
  labels: MeetingSummaryLabels
): string {
  const lines = [`# ${labels.title}`, ''];

  agenda.forEach((entry) => {
    const topicName = entry.title || labels.sourceUnavailable;
    const sourceReference = entry.sourceLink ? ` · ${entry.sourceLink}` : '';
    const unavailable = entry.sourceLink ? '' : ` (${labels.sourceUnavailable})`;
    lines.push(`- ${topicName}${sourceReference} — ${agendaStatusLabel(entry.status, labels)}${unavailable}`);

    if (entry.decision) {
      lines.push(`  - ${labels.decision}: ${formatDraft(entry.decision)}`);
    }
    if (entry.nextStep) {
      lines.push(nextStepMarkdown(entry.nextStep, labels.nextStep, entry.nextStepAsTask));
    }
  });

  return `${lines.join('\n').trimEnd()}\n`;
}
