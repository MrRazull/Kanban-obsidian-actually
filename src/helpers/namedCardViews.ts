import { normalizeTag } from './cardFilters';

export type NamedCardViewStatus = 'open' | 'done' | 'cancelled';
export type NamedCardViewPeriod = 'today' | 'overdue' | 'this-week';
export type NamedCardViewScope = 'global' | 'board';

export interface NamedCardViewConditions {
  tag?: string;
  status?: NamedCardViewStatus;
  period?: NamedCardViewPeriod;
}

export interface NamedCardView {
  id: string;
  name: string;
  conditions: NamedCardViewConditions;
}

export interface NamedCardViewCard {
  dateISO?: string | null;
  tags?: string[];
  status: NamedCardViewStatus;
}

export type NamedCardViewError =
  | 'definitions-not-a-list'
  | 'definition-not-an-object'
  | 'invalid-id'
  | 'invalid-name'
  | 'invalid-conditions'
  | 'unknown-condition'
  | 'invalid-tag'
  | 'invalid-status'
  | 'invalid-period'
  | 'duplicate-id';

export type ResolvedNamedCardView =
  | {
      key: string;
      id?: string;
      name: string;
      scope: NamedCardViewScope;
      valid: true;
      definition: NamedCardView;
    }
  | {
      key: string;
      id?: string;
      name: string;
      scope: NamedCardViewScope;
      valid: false;
      error: NamedCardViewError;
    };

const STATUSES: readonly NamedCardViewStatus[] = ['open', 'done', 'cancelled'];
const PERIODS: readonly NamedCardViewPeriod[] = ['today', 'overdue', 'this-week'];
const CONDITION_KEYS = new Set(['tag', 'status', 'period']);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const displayString = (value: unknown, fallback: string): string =>
  typeof value === 'string' && value.trim() ? value.trim() : fallback;

interface Candidate {
  record: ResolvedNamedCardView;
  rawId?: string;
}

function parseDefinition(raw: unknown, scope: NamedCardViewScope, index: number): Candidate {
  const fallbackName = `Saved view ${index + 1}`;
  const keyPrefix = `${scope}:${index}`;

  if (!isRecord(raw)) {
    return {
      record: {
        key: keyPrefix,
        name: fallbackName,
        scope,
        valid: false,
        error: 'definition-not-an-object',
      },
    };
  }

  const rawId = typeof raw.id === 'string' ? raw.id.trim() : undefined;
  const id = rawId || undefined;
  const name = displayString(raw.name, fallbackName);
  const invalid = (error: NamedCardViewError): Candidate => ({
    rawId: id,
    record: {
      key: `${keyPrefix}:${id || 'invalid'}`,
      id,
      name,
      scope,
      valid: false,
      error,
    },
  });

  if (!id) return invalid('invalid-id');
  if (typeof raw.name !== 'string' || !raw.name.trim()) return invalid('invalid-name');
  if (!isRecord(raw.conditions)) return invalid('invalid-conditions');

  const conditionKeys = Object.keys(raw.conditions);
  if (conditionKeys.some((key) => !CONDITION_KEYS.has(key))) return invalid('unknown-condition');

  const conditions: NamedCardViewConditions = {};
  if (Object.prototype.hasOwnProperty.call(raw.conditions, 'tag')) {
    if (typeof raw.conditions.tag !== 'string' || !normalizeTag(raw.conditions.tag)) {
      return invalid('invalid-tag');
    }
    conditions.tag = normalizeTag(raw.conditions.tag);
  }
  if (Object.prototype.hasOwnProperty.call(raw.conditions, 'status')) {
    if (!STATUSES.includes(raw.conditions.status as NamedCardViewStatus)) {
      return invalid('invalid-status');
    }
    conditions.status = raw.conditions.status as NamedCardViewStatus;
  }
  if (Object.prototype.hasOwnProperty.call(raw.conditions, 'period')) {
    if (!PERIODS.includes(raw.conditions.period as NamedCardViewPeriod)) {
      return invalid('invalid-period');
    }
    conditions.period = raw.conditions.period as NamedCardViewPeriod;
  }

  const definition: NamedCardView = { id, name: raw.name.trim(), conditions };
  return {
    rawId: id,
    record: {
      key: `${keyPrefix}:${id}`,
      id,
      name: definition.name,
      scope,
      valid: true,
      definition,
    },
  };
}

function parseScope(raw: unknown, scope: NamedCardViewScope): Candidate[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    return [
      {
        record: {
          key: `${scope}:invalid-list`,
          name: 'Saved views',
          scope,
          valid: false,
          error: 'definitions-not-a-list',
        },
      },
    ];
  }

  const candidates = raw.map((definition, index) => parseDefinition(definition, scope, index));
  const counts = new Map<string, number>();
  candidates.forEach(({ rawId }) => {
    if (rawId) counts.set(rawId, (counts.get(rawId) || 0) + 1);
  });

  return candidates.map((candidate) => {
    const id = candidate.rawId;
    if (!id || counts.get(id) < 2) return candidate;

    return {
      rawId: id,
      record: {
        key: candidate.record.key,
        id,
        name: candidate.record.name,
        scope,
        valid: false,
        error: 'duplicate-id',
      },
    };
  });
}

/** Keep an unchanged definition byte-stable and edit an existing row in place. */
export function upsertNamedCardView(
  definitions: unknown[],
  definition: NamedCardView
): unknown[] {
  const index = definitions.findIndex((candidate) =>
    isRecord(candidate) && typeof candidate.id === 'string' && candidate.id.trim() === definition.id
  );
  if (index < 0) return [...definitions, definition];

  const previous = parseDefinition(definitions[index], 'board', index).record;
  if (previous.valid && previous.definition.name === definition.name &&
      previous.definition.conditions.tag === definition.conditions.tag &&
      previous.definition.conditions.status === definition.conditions.status &&
      previous.definition.conditions.period === definition.conditions.period) {
    return definitions;
  }

  const next = definitions.slice();
  next[index] = definition;
  return next;
}

/** Resolve board definitions over global definitions by ID while retaining invalid rows for UI. */
export function resolveNamedCardViews(
  globalDefinitions: unknown,
  boardDefinitions?: unknown
): ResolvedNamedCardView[] {
  const global = parseScope(globalDefinitions, 'global');
  const board = parseScope(boardDefinitions, 'board');
  const boardIds = new Set(board.map(({ rawId }) => rawId).filter((id): id is string => !!id));

  return [
    ...global.filter(({ rawId }) => !rawId || !boardIds.has(rawId)),
    ...board,
  ]
    .map(({ record }) => record)
    .sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
}

function parseISODate(value: string | null | undefined): Date | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.valueOf()) || date.toISOString().slice(0, 10) !== value) return null;
  return date;
}

function getISOWeekRange(todayISO: string): [string, string] | null {
  const today = parseISODate(todayISO);
  if (!today) return null;
  const day = today.getUTCDay() || 7;
  const monday = new Date(today.valueOf());
  monday.setUTCDate(today.getUTCDate() - day + 1);
  const sunday = new Date(monday.valueOf());
  sunday.setUTCDate(monday.getUTCDate() + 6);
  return [monday.toISOString().slice(0, 10), sunday.toISOString().slice(0, 10)];
}

/** All configured conditions are required. `this-week` uses ISO Monday through Sunday. */
export function matchesNamedCardView(
  view: NamedCardView | null | undefined,
  card: NamedCardViewCard,
  todayISO: string
): boolean {
  if (!view) return false;
  const conditions = view.conditions;

  if (conditions.tag) {
    const wanted = normalizeTag(conditions.tag);
    if (!wanted || !(card.tags || []).some((tag) => normalizeTag(tag) === wanted)) return false;
  }
  if (conditions.status && card.status !== conditions.status) return false;

  if (conditions.period) {
    const date = parseISODate(card.dateISO);
    if (!date) return false;

    if (conditions.period === 'today') {
      if (card.dateISO !== todayISO) return false;
    } else if (conditions.period === 'overdue') {
      if (!(card.dateISO < todayISO) || card.status !== 'open') return false;
    } else {
      const range = getISOWeekRange(todayISO);
      if (!range || card.dateISO < range[0] || card.dateISO > range[1]) return false;
    }
  }

  return true;
}

export function createNamedCardViewId(now = Date.now(), random = Math.random()): string {
  return `view-${now.toString(36)}-${random.toString(36).slice(2, 10)}`;
}
