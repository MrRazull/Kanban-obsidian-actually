import type { Board, Item } from '../components/types';
import {
  getDefaultW2Paths,
  normalizeVaultPath,
  resolveW2Path,
} from '../settings/w2Settings';
import type { W2KanbanSettings } from '../settings/w2Settings';

/** A card identity is stable when it has a block id. Otherwise it follows its content hash. */
export type CardIdentitySource = 'blockId' | 'content-hash';
export type CardStatus = 'open' | 'complete' | 'cancelled';
export type CardStatusClassifier = (checkChar: string, item: Item) => CardStatus;

export interface JournalCardProjection {
  /** Unique within one projection, including an ordinal when an identity collides. */
  cardKey: string;
  /** Identity before collision disambiguation. */
  identity: string;
  identitySource: CardIdentitySource;
  blockId?: string;
  titleRaw: string;
  lane: string;
  laneIndex: number;
  position: number;
  complete: boolean;
  cancelled: boolean;
  archived: boolean;
  createdAt?: string;
  completedAt?: string;
  identityAmbiguous: boolean;
}

export interface BoardLaneProjection {
  lane: string;
  laneIndex: number;
}

export interface BoardJournalProjection {
  cards: JournalCardProjection[];
  identityIssues: string[];
  /** Omitted by legacy snapshots and journal entries written before lane tracking. */
  lanes?: BoardLaneProjection[];
}

export type BoardJournalEventType =
  | 'coverage-start'
  | 'coverage-gap'
  | 'create'
  | 'move'
  | 'update'
  | 'complete'
  | 'archive'
  | 'delete'
  | 'lanes-update'
  | 'manual-snapshot';

export interface BoardJournalEvent {
  schemaVersion: 1;
  seq: number;
  eventId: string;
  boardPath: string;
  at: string;
  type: BoardJournalEventType;
  cardKey?: string;
  before?: JournalCardProjection;
  after?: JournalCardProjection;
  cards?: JournalCardProjection[];
  /** Current board columns, including empty columns. Omitted by legacy journal entries. */
  lanes?: BoardLaneProjection[];
  identityIssues?: string[];
  uncertainCardKeys?: string[];
  reason?: string;
  snapshotPath?: string;
  diffSummary?: {
    added: number;
    removed: number;
    moved: number;
    textChanged: number;
    identityUncertain: number;
  };
}

/** Implementations append only to the journal and create immutable snapshot files. */
export interface BoardJournalStorage {
  readText(path: string): Promise<string | null>;
  appendText(path: string, text: string): Promise<void>;
  createText(path: string, text: string): Promise<void>;
}

export type JournalResult<T> =
  | { ok: true; value: T }
  | { ok: false; reason: string; snapshotPath?: string };

export interface BoardJournalPaths {
  journalPath: string;
  snapshotsFolder: string;
}

export interface SnapshotChange {
  before: JournalCardProjection;
  after: JournalCardProjection;
}

export interface SnapshotDiff {
  comparable: boolean;
  beforeAt?: string;
  afterAt: string;
  added: JournalCardProjection[];
  removed: JournalCardProjection[];
  moved: SnapshotChange[];
  textChanged: SnapshotChange[];
  identityUncertain: string[];
  limitations: string[];
}

export type CoverageStatus = 'off' | 'complete' | 'partial' | 'error';

export interface CoverageSummary {
  status: CoverageStatus;
  complete: boolean;
  startedAt?: string;
  issues: string[];
  corruptRows: number;
  coverageText: string;
}

export interface BoardJournalDigest {
  boardPath: string;
  period: { from?: string; to?: string };
  coverage: CoverageSummary;
  events: BoardJournalEvent[];
  counts: Partial<Record<BoardJournalEventType, number>>;
  currentCards: JournalCardProjection[];
}

export type MetricStatus = 'known' | 'partial' | 'unknown';

export interface DurationMetric {
  medianMs: number | null;
  knownCards: number;
  unknownCards: number;
  status: MetricStatus;
  reason?: string;
}

export interface CountMetric {
  value: number | null;
  status: MetricStatus;
  reason?: string;
}

export interface LaneWipMetric {
  lane: string;
  laneIndex: number;
  count: number | null;
  status: MetricStatus;
  reason?: string;
}

export interface BoardFlowMetrics {
  boardPath: string;
  coverage: CoverageSummary;
  window: { from?: string; to: string };
  age: DurationMetric;
  cycle: DurationMetric;
  /** Number of observed complete transitions in the window. */
  throughput: CountMetric;
  /** Open, non-archived cards across all lanes; this is a board-wide WIP proxy. */
  wip: CountMetric;
  /** Per-lane counts; legacy projections without lane metadata remain partial. */
  wipByLane: { status: MetricStatus; lanes: LaneWipMetric[]; reason?: string };
}

export interface BoardJournalOptions {
  now?: () => string | Date;
}

interface SharedJournalQueue {
  tail: Promise<void>;
}

const sharedJournalQueues = new WeakMap<BoardJournalStorage, Map<string, SharedJournalQueue>>();

function getSharedJournalQueue(storage: BoardJournalStorage, journalPath: string): SharedJournalQueue {
  let byPath = sharedJournalQueues.get(storage);
  if (!byPath) {
    byPath = new Map<string, SharedJournalQueue>();
    sharedJournalQueues.set(storage, byPath);
  }
  let queue = byPath.get(journalPath);
  if (!queue) {
    queue = { tail: Promise.resolve() };
    byPath.set(journalPath, queue);
  }
  return queue;
}

interface ParsedLine {
  event: BoardJournalEvent;
  lineNumber: number;
}

interface CorruptRow {
  lineNumber: number;
  reason: string;
}

interface ReadJournalResult {
  text: string;
  events: ParsedLine[];
  corruptRows: CorruptRow[];
  error?: string;
}

interface ReplayCard {
  card: JournalCardProjection;
  createdAt?: string;
  completedAt?: string;
  uncertainContinuity: boolean;
  cycleUnknown: boolean;
}

interface ReplayedBoard {
  coverage: CoverageSummary;
  events: BoardJournalEvent[];
  currentCards: ReplayCard[];
  lanes?: BoardLaneProjection[];
}

const EVENT_TYPES: readonly BoardJournalEventType[] = [
  'coverage-start', 'coverage-gap', 'create', 'move', 'update', 'complete',
  'archive', 'delete', 'lanes-update', 'manual-snapshot',
];

function unique(values: string[]): string[] {
  return Array.from(new Set(values));
}

function normalizeTimestamp(value: unknown): string | null {
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) return null;
    return value.toISOString();
  }
  if (typeof value !== 'string' || !value.trim()) return null;
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return null;
  return new Date(time).toISOString();
}

function explicitDateFromText(text: string, symbol: string): string | undefined {
  const escaped = symbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`${escaped}\\s*(\\d{4}-\\d{2}-\\d{2}(?:T\\d{2}:\\d{2}(?::\\d{2}(?:\\.\\d{1,3})?)?(?:Z|[+-]\\d{2}:?\\d{2})?)?)`).exec(text);
  return normalizeTimestamp(match?.[1]) ?? undefined;
}

function itemDate(item: Item | undefined, field: 'createdAt' | 'completedAt', marker: string): string | undefined {
  const data = (item?.data ?? {}) as unknown as Record<string, unknown>;
  const metadata = (data.metadata && typeof data.metadata === 'object'
    ? data.metadata
    : {}) as Record<string, unknown>;
  const candidates = field === 'createdAt'
    ? [data.createdAt, metadata.createdAt, metadata.creationDate]
    : [data.completedAt, metadata.completedAt, metadata.doneAt];

  for (const candidate of candidates) {
    const date = normalizeTimestamp(candidate);
    if (date) return date;
  }

  const topLine = String(data.titleRaw || '').split(/\r?\n/, 1)[0];
  return explicitDateFromText(topLine, marker);
}

function contentHash(text: string): string {
  const normalized = text.replace(/\r\n/g, '\n');
  let hash = 2166136261;
  for (let index = 0; index < normalized.length; index++) {
    hash = Math.imul(hash ^ normalized.charCodeAt(index), 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

interface CardCandidate {
  identity: string;
  identitySource: CardIdentitySource;
  blockId?: string;
  titleRaw: string;
  lane: string;
  laneIndex: number;
  position: number;
  complete: boolean;
  cancelled: boolean;
  archived: boolean;
  createdAt?: string;
  completedAt?: string;
}

/** Project a parsed board without touching it or its Markdown source. */
export const defaultCardStatus: CardStatusClassifier = (checkChar, item) => {
  if (checkChar === '-') return 'cancelled';
  if (item?.data?.checked || /^[xX]$/.test(checkChar)) return 'complete';
  return 'open';
};

export function projectBoardCards(
  board: Board,
  classifyStatus: CardStatusClassifier = defaultCardStatus
): BoardJournalProjection {
  const candidates: CardCandidate[] = [];
  const lanes = Array.isArray(board?.children) ? board.children : [];
  const laneProjections = lanes.map((lane, laneIndex) => ({
    lane: String(lane?.data?.title ?? `Lane ${laneIndex + 1}`),
    laneIndex,
  }));

  lanes.forEach((lane, laneIndex) => {
    const laneName = laneProjections[laneIndex].lane;
    const items = Array.isArray(lane?.children) ? lane.children : [];
    items.forEach((item, position) => candidates.push(projectItem(
      item, laneName, laneIndex, position, false, classifyStatus
    )));
  });

  const archived = Array.isArray(board?.data?.archive) ? board.data.archive : [];
  archived.forEach((item, position) => candidates.push(projectItem(
    item, 'Archive', lanes.length, position, true, classifyStatus
  )));

  const identityCounts = new Map<string, number>();
  candidates.forEach((candidate) => identityCounts.set(
    candidate.identity,
    (identityCounts.get(candidate.identity) || 0) + 1
  ));
  const ordinals = new Map<string, number>();
  const issues: string[] = [];
  const cards = candidates.map((candidate): JournalCardProjection => {
    const count = identityCounts.get(candidate.identity) || 0;
    const ordinal = (ordinals.get(candidate.identity) || 0) + 1;
    ordinals.set(candidate.identity, ordinal);
    const ambiguous = count > 1;
    if (ambiguous) issues.push(`ambiguous-card-identity:${candidate.identity}`);

    return {
      cardKey: ambiguous ? `${candidate.identity}#${ordinal}` : candidate.identity,
      identity: candidate.identity,
      identitySource: candidate.identitySource,
      blockId: candidate.blockId,
      titleRaw: candidate.titleRaw,
      lane: candidate.lane,
      laneIndex: candidate.laneIndex,
      position: candidate.position,
      complete: candidate.complete,
      cancelled: candidate.cancelled,
      archived: candidate.archived,
      createdAt: candidate.createdAt,
      completedAt: candidate.completedAt,
      identityAmbiguous: ambiguous,
    };
  });

  return { cards, identityIssues: unique(issues), lanes: laneProjections };
}

function projectItem(
  item: Item,
  lane: string,
  laneIndex: number,
  position: number,
  archived: boolean,
  classifyStatus: CardStatusClassifier
): CardCandidate {
  const data = item?.data as unknown as Record<string, unknown>;
  const titleRaw = typeof data?.titleRaw === 'string' ? data.titleRaw : '';
  const rawBlockId = typeof data?.blockId === 'string' ? data.blockId.trim() : '';
  const blockId = rawBlockId || undefined;
  const identitySource: CardIdentitySource = blockId ? 'blockId' : 'content-hash';
  const identity = blockId
    ? `block:${encodeURIComponent(blockId)}`
    : `hash:${contentHash(titleRaw)}`;
  const checkChar = String(data?.checkChar || ' ');
  const status = classifyStatus(checkChar, item);

  return {
    identity,
    identitySource,
    blockId,
    titleRaw,
    lane: archived ? 'Archive' : lane,
    laneIndex,
    position,
    complete: status === 'complete',
    cancelled: status === 'cancelled',
    archived,
    createdAt: itemDate(item, 'createdAt', '➕'),
    completedAt: itemDate(item, 'completedAt', '✅'),
  };
}

function validateBoardPath(raw: string): string | null {
  const checked = normalizeVaultPath(raw);
  return checked.ok ? checked.value : null;
}

function validateSnapshotPath(raw: string, paths: BoardJournalPaths): string | null {
  const checked = normalizeVaultPath(raw);
  if (!checked.ok || checked.value === paths.journalPath ||
    !checked.value.startsWith(`${paths.snapshotsFolder}/`)) return null;
  return checked.value;
}

export function resolveBoardJournalPaths(
  settings: Pick<W2KanbanSettings, 'kanban-data-folder' | 'kanban-journal-path' | 'kanban-snapshots-folder'> = {}
): BoardJournalPaths {
  const defaults = getDefaultW2Paths(settings['kanban-data-folder']);
  const journalPath = resolveW2Path(
    settings['kanban-journal-path'], defaults.journalPath, 'kanban-journal-path'
  );
  const snapshotsFolder = resolveW2Path(
    settings['kanban-snapshots-folder'], defaults.snapshotsFolder, 'kanban-snapshots-folder'
  );

  return { journalPath, snapshotsFolder };
}

function isCardProjection(value: unknown): value is JournalCardProjection {
  if (!value || typeof value !== 'object') return false;
  const card = value as Partial<JournalCardProjection>;
  return typeof card.cardKey === 'string' && typeof card.identity === 'string' &&
    (card.identitySource === 'blockId' || card.identitySource === 'content-hash') &&
    typeof card.titleRaw === 'string' && typeof card.lane === 'string' &&
    Number.isInteger(card.laneIndex) && Number.isInteger(card.position) &&
    typeof card.complete === 'boolean' && typeof card.archived === 'boolean' &&
    typeof card.cancelled === 'boolean' &&
    !(card.complete && card.cancelled) &&
    typeof card.identityAmbiguous === 'boolean' &&
    (card.createdAt === undefined || normalizeTimestamp(card.createdAt) !== null) &&
    (card.completedAt === undefined || normalizeTimestamp(card.completedAt) !== null);
}

function isBoardLanes(value: unknown): value is BoardLaneProjection[] {
  if (!Array.isArray(value) || !value.every((lane) => !!lane && typeof lane === 'object' &&
    typeof lane.lane === 'string' && Number.isInteger(lane.laneIndex) && lane.laneIndex >= 0)) return false;
  return new Set(value.map((lane) => lane.laneIndex)).size === value.length;
}

function isEventType(value: unknown): value is BoardJournalEventType {
  return typeof value === 'string' && (EVENT_TYPES as readonly string[]).includes(value);
}

function isJournalEvent(value: unknown): value is BoardJournalEvent {
  if (!value || typeof value !== 'object') return false;
  const event = value as Partial<BoardJournalEvent>;
  const path = typeof event.boardPath === 'string' ? validateBoardPath(event.boardPath) : null;
  if (event.schemaVersion !== 1 || !Number.isInteger(event.seq) ||
    typeof event.eventId !== 'string' || !event.eventId || !path || path !== event.boardPath ||
    !normalizeTimestamp(event.at) || !isEventType(event.type)) return false;

  if (event.before && !isCardProjection(event.before)) return false;
  if (event.after && !isCardProjection(event.after)) return false;
  if (event.lanes !== undefined && !isBoardLanes(event.lanes)) return false;
  if (event.cards && (!Array.isArray(event.cards) || !event.cards.every(isCardProjection) ||
    new Set(event.cards.map((card) => card.cardKey)).size !== event.cards.length)) return false;
  if (event.identityIssues && (!Array.isArray(event.identityIssues) ||
    !event.identityIssues.every((issue) => typeof issue === 'string'))) return false;
  if (event.uncertainCardKeys && (!Array.isArray(event.uncertainCardKeys) ||
    !event.uncertainCardKeys.every((key) => typeof key === 'string'))) return false;

  if (event.type === 'coverage-start') return Array.isArray(event.cards);
  if (event.type === 'coverage-gap') return Array.isArray(event.cards) && typeof event.reason === 'string';
  if (event.type === 'manual-snapshot') {
    return typeof event.snapshotPath === 'string' && validateBoardPath(event.snapshotPath) === event.snapshotPath;
  }
  if (event.type === 'lanes-update') return isBoardLanes(event.lanes);
  if (event.type === 'create') return isCardProjection(event.after) && event.cardKey === event.after.cardKey;
  if (event.type === 'delete') return isCardProjection(event.before) && event.cardKey === event.before.cardKey;
  if (['move', 'update', 'complete', 'archive'].includes(event.type)) {
    return isCardProjection(event.before) && isCardProjection(event.after) &&
      event.cardKey === event.before.cardKey && event.cardKey === event.after.cardKey;
  }
  return true;
}

function cloneCard(card: JournalCardProjection): JournalCardProjection {
  return {
    cardKey: card.cardKey,
    identity: card.identity,
    identitySource: card.identitySource,
    blockId: card.blockId,
    titleRaw: card.titleRaw,
    lane: card.lane,
    laneIndex: card.laneIndex,
    position: card.position,
    complete: card.complete,
    cancelled: card.cancelled,
    archived: card.archived,
    createdAt: card.createdAt,
    completedAt: card.completedAt,
    identityAmbiguous: card.identityAmbiguous,
  };
}

function canonicalLanes(lanes?: BoardLaneProjection[]): BoardLaneProjection[] | undefined {
  return lanes?.map((lane) => ({ lane: lane.lane, laneIndex: lane.laneIndex }))
    .sort((left, right) => left.laneIndex - right.laneIndex);
}

function projectionSignature(cards: JournalCardProjection[]): string {
  return JSON.stringify(cards.map(cloneCard));
}

function cardsByKey(cards: JournalCardProjection[]): Map<string, JournalCardProjection> {
  return new Map(cards.map((card) => [card.cardKey, card]));
}

function ambiguousIdentities(projection: BoardJournalProjection): Set<string> {
  const result = new Set<string>();
  projection.cards.forEach((card) => {
    if (card.identityAmbiguous) result.add(card.identity);
  });
  return result;
}

/** Compare two snapshots by identity. Hash changes remain add/remove, never a proven text edit. */
export function compareBoardSnapshots(
  before: { capturedAt: string; projection: BoardJournalProjection } | null,
  after: { capturedAt: string; projection: BoardJournalProjection }
): SnapshotDiff {
  const result: SnapshotDiff = {
    comparable: !!before,
    beforeAt: before?.capturedAt,
    afterAt: after.capturedAt,
    added: [], removed: [], moved: [], textChanged: [], identityUncertain: [], limitations: [],
  };

  if (!before) {
    result.limitations.push('No previous manual snapshot exists.');
    if (after.projection.identityIssues.length || after.projection.cards.some((card) => card.identityAmbiguous)) {
      result.identityUncertain.push('Duplicate card identities limit future comparisons.');
      result.limitations.push(...result.identityUncertain);
    }
    return result;
  }

  const ambiguous = new Set([
    ...ambiguousIdentities(before.projection),
    ...ambiguousIdentities(after.projection),
  ]);
  const oldCards = before.projection.cards.filter((card) => !ambiguous.has(card.identity));
  const newCards = after.projection.cards.filter((card) => !ambiguous.has(card.identity));
  const oldByKey = cardsByKey(oldCards);
  const newByKey = cardsByKey(newCards);

  oldCards.forEach((oldCard) => {
    const newCard = newByKey.get(oldCard.cardKey);
    if (!newCard) result.removed.push(cloneCard(oldCard));
    else {
      if (oldCard.lane !== newCard.lane || oldCard.position !== newCard.position) {
        result.moved.push({ before: cloneCard(oldCard), after: cloneCard(newCard) });
      }
      if (oldCard.titleRaw !== newCard.titleRaw) {
        result.textChanged.push({ before: cloneCard(oldCard), after: cloneCard(newCard) });
      }
    }
  });
  newCards.forEach((newCard) => {
    if (!oldByKey.has(newCard.cardKey)) result.added.push(cloneCard(newCard));
  });

  const fallbackRemoved = result.removed.filter((card) => card.identitySource === 'content-hash');
  const fallbackAdded = result.added.filter((card) => card.identitySource === 'content-hash');
  if (fallbackRemoved.length && fallbackAdded.length) {
    result.identityUncertain.push('Content-hash identities changed; continuity between removed and added cards is unknown.');
  }
  if (ambiguous.size || before.projection.identityIssues.length || after.projection.identityIssues.length) {
    result.identityUncertain.push('Duplicate card identities were excluded from the comparison.');
  }
  result.identityUncertain = unique(result.identityUncertain);
  result.limitations.push(...result.identityUncertain);
  return result;
}

interface EventDraft {
  type: BoardJournalEventType;
  cardKey?: string;
  before?: JournalCardProjection;
  after?: JournalCardProjection;
  cards?: JournalCardProjection[];
  lanes?: BoardLaneProjection[];
  identityIssues?: string[];
  uncertainCardKeys?: string[];
  reason?: string;
  snapshotPath?: string;
  diffSummary?: BoardJournalEvent['diffSummary'];
}

function canonicalCards(cards: JournalCardProjection[]): JournalCardProjection[] {
  return cards.map(cloneCard).sort((left, right) =>
    left.laneIndex - right.laneIndex || left.position - right.position || left.cardKey.localeCompare(right.cardKey)
  );
}

function sameProjection(
  left: JournalCardProjection[],
  right: JournalCardProjection[],
  leftLanes?: BoardLaneProjection[],
  rightLanes?: BoardLaneProjection[]
): boolean {
  return projectionSignature(canonicalCards(left)) === projectionSignature(canonicalCards(right)) &&
    JSON.stringify(canonicalLanes(leftLanes)) === JSON.stringify(canonicalLanes(rightLanes));
}

function makeCoverageGap(
  cards: JournalCardProjection[],
  reason: string,
  identityIssues: string[] = [],
  uncertainCardKeys: string[] = [],
  lanes?: BoardLaneProjection[]
): EventDraft {
  return {
    type: 'coverage-gap',
    cards: canonicalCards(cards),
    lanes: canonicalLanes(lanes),
    reason,
    identityIssues: unique(identityIssues),
    uncertainCardKeys: unique(uncertainCardKeys),
  };
}

function eventDraft(
  type: BoardJournalEventType,
  before?: JournalCardProjection,
  after?: JournalCardProjection,
  reason?: string
): EventDraft {
  return {
    type,
    cardKey: after?.cardKey ?? before?.cardKey,
    before: before ? cloneCard(before) : undefined,
    after: after ? cloneCard(after) : undefined,
    reason,
  };
}

function buildCardEventDrafts(
  before: BoardJournalProjection,
  after: BoardJournalProjection
): { events: EventDraft[]; issues: string[]; uncertainCardKeys: string[] } {
  const events: EventDraft[] = [];
  const issues: string[] = [];
  const uncertainCardKeys: string[] = [];
  const ambiguous = new Set([
    ...ambiguousIdentities(before),
    ...ambiguousIdentities(after),
  ]);
  const oldCards = before.cards.filter((card) => !ambiguous.has(card.identity));
  const newCards = after.cards.filter((card) => !ambiguous.has(card.identity));
  const oldByKey = cardsByKey(oldCards);
  const newByKey = cardsByKey(newCards);

  const removed = oldCards.filter((card) => !newByKey.has(card.cardKey));
  const added = newCards.filter((card) => !oldByKey.has(card.cardKey));
  const removedFallback = removed.filter((card) => card.identitySource === 'content-hash');
  const addedFallback = added.filter((card) => card.identitySource === 'content-hash');

  if (removedFallback.length && addedFallback.length) {
    issues.push('Content-hash identities changed; continuity between removed and added cards is unknown.');
    addedFallback.forEach((card) => uncertainCardKeys.push(card.cardKey));
  }
  if (ambiguous.size || before.identityIssues.length || after.identityIssues.length) {
    issues.push('Duplicate card identities were excluded from event matching.');
  }

  // Skip identities that collide in either projection. Their occurrences stay
  // separate in the stored snapshot but cannot be reliably matched over time.
  removed.forEach((card) => events.push(eventDraft('delete', card)));
  added.forEach((card) => {
    events.push(eventDraft('create', undefined, card));
    if (card.complete) {
      events.push(eventDraft('complete', { ...card, complete: false }, card));
    }
    if (card.cancelled) {
      events.push(eventDraft('update', { ...card, cancelled: false }, card, 'cancelled'));
    }
    if (card.archived) events.push(eventDraft('archive', { ...card, archived: false }, card));
  });

  oldCards.forEach((oldCard) => {
    const newCard = newByKey.get(oldCard.cardKey);
    if (!newCard) return;

    let current = cloneCard(oldCard);
    if (current.lane !== newCard.lane || current.laneIndex !== newCard.laneIndex || current.position !== newCard.position) {
      const moved = { ...current, lane: newCard.lane, laneIndex: newCard.laneIndex, position: newCard.position };
      events.push(eventDraft('move', current, moved));
      current = moved;
    }
    if (current.titleRaw !== newCard.titleRaw) {
      const updated = { ...current, titleRaw: newCard.titleRaw };
      events.push(eventDraft('update', current, updated));
      current = updated;
    }
    if (!current.complete && newCard.complete) {
      const completed: JournalCardProjection = {
        ...current,
        complete: true,
        cancelled: false,
        completedAt: newCard.completedAt,
      };
      events.push(eventDraft('complete', current, completed));
      current = completed;
    } else if (current.complete && !newCard.complete) {
      const reopened: JournalCardProjection = { ...current, complete: false, completedAt: undefined };
      events.push(eventDraft('update', current, reopened, 'reopened'));
      current = reopened;
    }
    if (current.cancelled !== newCard.cancelled) {
      const cancelled = { ...current, cancelled: newCard.cancelled };
      events.push(eventDraft('update', current, cancelled, newCard.cancelled ? 'cancelled' : 'reopened'));
      current = cancelled;
    }
    if (!current.archived && newCard.archived) {
      const archived = { ...current, archived: true };
      events.push(eventDraft('archive', current, archived));
    } else if (current.archived && !newCard.archived) {
      const unarchived = { ...current, archived: false };
      events.push(eventDraft('update', current, unarchived, 'unarchived'));
    }
  });

  const ambiguousChanged = ambiguous.size > 0 &&
    (before.identityIssues.length > 0 || after.identityIssues.length > 0);
  if (ambiguousChanged) {
    issues.push('Card identity collisions make some changes untrackable.');
  }

  return { events, issues: unique(issues), uncertainCardKeys: unique(uncertainCardKeys) };
}

function parseJournalText(text: string): Omit<ReadJournalResult, 'text' | 'error'> {
  const events: ParsedLine[] = [];
  const corruptRows: CorruptRow[] = [];
  const lines = text.split(/\r?\n/);

  lines.forEach((line, index) => {
    if (!line.trim()) return;
    try {
      const parsed: unknown = JSON.parse(line);
      if (!isJournalEvent(parsed) || parsed.seq !== index + 1) {
        corruptRows.push({ lineNumber: index + 1, reason: 'Invalid event shape or unsupported schema.' });
        return;
      }
      events.push({ event: parsed, lineNumber: index + 1 });
    } catch (error) {
      corruptRows.push({
        lineNumber: index + 1,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  });

  return { events, corruptRows };
}

function isProjection(value: unknown): value is BoardJournalProjection {
  if (!value || typeof value !== 'object') return false;
  const projection = value as Partial<BoardJournalProjection>;
  return Array.isArray(projection.cards) && projection.cards.every(isCardProjection) &&
    Array.isArray(projection.identityIssues) && projection.identityIssues.every((issue) => typeof issue === 'string') &&
    (projection.lanes === undefined || isBoardLanes(projection.lanes));
}

function eventTypesCounts(events: BoardJournalEvent[]): Partial<Record<BoardJournalEventType, number>> {
  const counts: Partial<Record<BoardJournalEventType, number>> = {};
  events.forEach((event) => { counts[event.type] = (counts[event.type] || 0) + 1; });
  return counts;
}

function durationMedian(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = values.slice().sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
}

function coverageText(status: CoverageStatus, startedAt: string | undefined, issues: string[]): string {
  if (status === 'off') {
    if (startedAt) return `Coverage starts at ${startedAt}; tracking is not active in the requested period.`;
    return 'Coverage is off. Explicitly start tracking to establish a baseline; earlier changes are unavailable.';
  }
  if (status === 'error') {
    return 'Coverage is unknown because the journal could not be read.';
  }
  const start = startedAt
    ? `Coverage starts at ${startedAt}; Earlier activity is outside this window.`
    : 'Coverage start is unknown; earlier activity may be missing.';
  if (status === 'partial') {
    return `${start} Coverage is incomplete since that baseline: ${issues.join(' ') || 'one or more gaps were detected'}`;
  }
  return `${start} No tracked gaps were detected after the baseline.`;
}

function summarizeCoverage(
  boardPath: string,
  events: ParsedLine[],
  corruptRows: CorruptRow[],
  readError?: string,
  throughAt?: string
): { summary: CoverageSummary; startLine?: number; activeEvents: BoardJournalEvent[] } {
  if (readError) {
    const issues = [`Journal read failed: ${readError}`];
    return {
      summary: { status: 'error', complete: false, issues, corruptRows: 0, coverageText: coverageText('error', undefined, issues) },
      activeEvents: [],
    };
  }

  const cutoff = throughAt ? Date.parse(throughAt) : Number.POSITIVE_INFINITY;
  const boardEvents = events.filter((entry) => entry.event.boardPath === boardPath &&
    Date.parse(entry.event.at) <= cutoff);
  let start: ParsedLine | undefined;
  boardEvents.forEach((entry) => {
    if (entry.event.type === 'coverage-start') start = entry;
  });
  if (!start) {
    const issues = corruptRows.length ? [`${corruptRows.length} corrupt journal row(s) were found.`] : [];
    return {
      summary: { status: 'off', complete: false, issues, corruptRows: corruptRows.length, coverageText: coverageText('off', undefined, issues) },
      activeEvents: boardEvents.map((entry) => entry.event),
    };
  }

  const activeLines = boardEvents.filter((entry) => entry.lineNumber >= start!.lineNumber);
  const activeEvents = activeLines.map((entry) => entry.event);
  const issues: string[] = [];
  (start.event.identityIssues || []).forEach((issue) => issues.push(issue));
  activeEvents.forEach((event) => {
    if (event.type === 'coverage-gap' && event.reason) issues.push(event.reason);
    (event.identityIssues || []).forEach((issue) => issues.push(issue));
    if (event.before?.identityAmbiguous || event.after?.identityAmbiguous ||
      event.cards?.some((card) => card.identityAmbiguous)) {
      issues.push('Duplicate card identities limit coverage.');
    }
  });
  if (corruptRows.length) issues.push(`${corruptRows.length} corrupt journal row(s) were found.`);
  const normalizedIssues = unique(issues);
  const status: CoverageStatus = normalizedIssues.length ? 'partial' : 'complete';
  const startedAt = start.event.at;

  return {
    summary: {
      status,
      complete: status === 'complete',
      startedAt,
      issues: normalizedIssues,
      corruptRows: corruptRows.length,
      coverageText: coverageText(status, startedAt, normalizedIssues),
    },
    startLine: start.lineNumber,
    activeEvents,
  };
}

function replayBoard(
  boardPath: string,
  events: ParsedLine[],
  corruptRows: CorruptRow[],
  readError?: string,
  throughAt?: string
): ReplayedBoard {
  const summarized = summarizeCoverage(boardPath, events, corruptRows, readError, throughAt);
  const cutoff = throughAt ? Date.parse(throughAt) : Number.POSITIVE_INFINITY;
  const boardEvents = events.filter((entry) => entry.event.boardPath === boardPath &&
    Date.parse(entry.event.at) <= cutoff);
  let start: ParsedLine | undefined;
  boardEvents.forEach((entry) => {
    if (entry.event.type === 'coverage-start') start = entry;
  });
  const replay = new Map<string, ReplayCard>();
  let currentLanes = canonicalLanes(start?.event.lanes);

  if (start?.event.cards) {
    start.event.cards.forEach((card) => replay.set(card.cardKey, {
      card: cloneCard(card),
      createdAt: card.createdAt,
      completedAt: card.completedAt,
      uncertainContinuity: card.identityAmbiguous,
      cycleUnknown: false,
    }));
  }

  if (start) {
    boardEvents.filter((entry) => entry.lineNumber > start!.lineNumber).forEach(({ event }) => {
      if (event.type === 'coverage-gap' && event.cards) {
        currentLanes = canonicalLanes(event.lanes);
        const next = new Map<string, ReplayCard>();
        const uncertain = new Set(event.uncertainCardKeys || []);
        event.cards.forEach((card) => {
          const previous = replay.get(card.cardKey);
          next.set(card.cardKey, {
            card: cloneCard(card),
            createdAt: uncertain.has(card.cardKey) ? undefined : card.createdAt ?? previous?.createdAt,
            completedAt: uncertain.has(card.cardKey) ? undefined : card.completedAt ?? previous?.completedAt,
            uncertainContinuity: uncertain.has(card.cardKey) || card.identityAmbiguous || !!previous?.uncertainContinuity,
            cycleUnknown: !!previous?.cycleUnknown || (uncertain.has(card.cardKey) && card.complete),
          });
        });
        replay.clear();
        next.forEach((value, key) => replay.set(key, value));
        return;
      }
      if (event.type === 'lanes-update') {
        currentLanes = canonicalLanes(event.lanes);
        return;
      }
      if (event.type === 'manual-snapshot' || event.type === 'coverage-start') return;
      if (['create', 'move', 'update', 'complete', 'archive', 'delete'].includes(event.type)) {
        currentLanes = canonicalLanes(event.lanes);
      }
      if (event.type === 'create' && event.after) {
        replay.set(event.after.cardKey, {
          card: cloneCard(event.after),
          createdAt: event.after.identitySource === 'blockId'
            ? event.after.createdAt ?? event.at
            : event.after.createdAt ?? event.at,
          completedAt: event.after.completedAt ?? (event.after.complete ? event.at : undefined),
          uncertainContinuity: event.after.identityAmbiguous ||
            (event.uncertainCardKeys || []).includes(event.after.cardKey),
          cycleUnknown: event.after.complete && (!event.after.createdAt || !event.after.completedAt),
        });
      } else if (event.type === 'delete' && event.before) {
        replay.delete(event.before.cardKey);
      } else if (event.after) {
        const previous = replay.get(event.after.cardKey);
        replay.set(event.after.cardKey, {
          card: cloneCard(event.after),
          createdAt: event.after.createdAt ?? previous?.createdAt,
          completedAt: event.type === 'complete'
            ? event.after.completedAt ?? event.at
            : !event.after.complete ? undefined : event.after.completedAt ?? previous?.completedAt,
          uncertainContinuity: event.after.identityAmbiguous || !!previous?.uncertainContinuity,
          cycleUnknown: !!previous?.cycleUnknown || (event.type === 'complete' &&
            event.at === (previous?.createdAt ?? event.after.createdAt) &&
            !event.after.createdAt && !event.after.completedAt),
        });
      }
    });
  }

  return {
    coverage: summarized.summary,
    events: summarized.activeEvents,
    currentCards: canonicalCards(Array.from(replay.values()).map((entry) => entry.card))
      .map((card) => replay.get(card.cardKey) as ReplayCard),
    lanes: currentLanes,
  };
}

function validateProjection(projection: unknown): projection is BoardJournalProjection {
  if (!isProjection(projection)) return false;
  return new Set(projection.cards.map((card) => card.cardKey)).size === projection.cards.length;
}

function toEvent(
  draft: EventDraft,
  boardPath: string,
  at: string,
  seq: number
): BoardJournalEvent {
  return {
    schemaVersion: 1,
    seq,
    eventId: `board-journal-${seq}`,
    boardPath,
    at,
    ...draft,
  };
}

export interface CoverageStartValue {
  event: BoardJournalEvent;
  coverage: CoverageSummary;
}

export interface CoverageGapValue {
  recorded: boolean;
  event?: BoardJournalEvent;
  reason?: 'coverage-off';
  coverage: CoverageSummary;
}

export interface CommittedChangeValue {
  recorded: boolean;
  reason?: 'coverage-off' | 'no-op';
  events: BoardJournalEvent[];
  coverage: CoverageSummary;
}

export interface ManualSnapshotValue {
  snapshotPath: string;
  diff: SnapshotDiff;
}

export interface FlowMetricOptions {
  from?: string | Date;
  to?: string | Date;
}

function nextLineNumber(text: string): number {
  if (!text) return 1;
  const lineBreaks = (text.match(/\n/g) || []).length;
  return lineBreaks + (/(?:\r?\n)$/.test(text) ? 1 : 2);
}

function errorCoverage(message: string): CoverageSummary {
  const issues = [message];
  return {
    status: 'error',
    complete: false,
    issues,
    corruptRows: 0,
    coverageText: coverageText('error', undefined, issues),
  };
}

function makeDigest(
  boardPath: string,
  read: ReadJournalResult,
  period: { from?: string; to?: string } = {}
): BoardJournalDigest {
  const replay = replayBoard(boardPath, read.events, read.corruptRows, read.error, period.to);
  const from = period.from ?? replay.coverage.startedAt;
  const to = period.to;
  const coverage = coverageForPeriod(replay.coverage, read.events, boardPath, from, to);
  const periodEvents = replay.events.filter((event) => {
    const time = Date.parse(event.at);
    return (!from || time >= Date.parse(from)) && (!to || time <= Date.parse(to));
  });
  return {
    boardPath,
    period: { from, to },
    coverage,
    events: periodEvents,
    counts: eventTypesCounts(periodEvents),
    currentCards: replay.currentCards.map((entry) => cloneCard(entry.card)),
  };
}

function coverageForPeriod(
  base: CoverageSummary,
  events: ParsedLine[],
  boardPath: string,
  from?: string,
  to?: string
): CoverageSummary {
  let startedAt = base.startedAt;
  if (!startedAt && to) {
    const futureStarts = events.map(({ event }) => event)
      .filter((event) => event.boardPath === boardPath && event.type === 'coverage-start' &&
        Date.parse(event.at) > Date.parse(to))
      .sort((left, right) => Date.parse(left.at) - Date.parse(right.at));
    startedAt = futureStarts[0]?.at;
  }

  const issues = base.issues.slice();
  let status = base.status;
  let complete = base.complete;
  if (startedAt && from && Date.parse(from) < Date.parse(startedAt)) {
    issues.push('Requested period begins before coverage started.');
    if (status !== 'error' && status !== 'off') status = 'partial';
    complete = false;
  }
  if (startedAt && to && Date.parse(to) < Date.parse(startedAt)) {
    issues.push('Requested period ends before coverage started.');
    status = 'off';
    complete = false;
  }

  const normalizedIssues = unique(issues);
  const periodLabel = from || to
    ? ` Requested period: ${from || 'earliest available'} through ${to || 'latest available'}.`
    : '';
  let text = coverageText(status, startedAt, normalizedIssues);
  if (status === 'off' && startedAt && to && Date.parse(to) < Date.parse(startedAt)) {
    text = `Coverage starts at ${startedAt}; the requested period ends at ${to}, before tracking began.`;
  }
  return {
    ...base,
    status,
    complete,
    startedAt,
    issues: normalizedIssues,
    coverageText: `${text}${periodLabel}`,
  };
}

function blankMetric(status: MetricStatus, reason?: string): DurationMetric {
  return { medianMs: null, knownCards: 0, unknownCards: 0, status, reason };
}

function durationSummary(
  values: number[],
  unknownCards: number,
  coverage: CoverageSummary,
  emptyReason: string
): DurationMetric {
  let status: MetricStatus = 'known';
  if (coverage.status === 'off' || coverage.status === 'error') status = 'unknown';
  else if (coverage.status === 'partial' || unknownCards > 0) status = 'partial';

  return {
    medianMs: durationMedian(values),
    knownCards: values.length,
    unknownCards,
    status,
    reason: values.length
      ? (unknownCards ? 'Some card dates or identity continuity are unavailable.' : undefined)
      : (unknownCards ? 'Required creation or completion dates are unknown.' : emptyReason),
  };
}

function countSummary(value: number | null, coverage: CoverageSummary, unknownReason: string): CountMetric {
  if (value === null || coverage.status === 'off' || coverage.status === 'error') {
    return { value: null, status: 'unknown', reason: coverage.coverageText || unknownReason };
  }
  return {
    value,
    status: coverage.status === 'partial' ? 'partial' : 'known',
    reason: coverage.status === 'partial' ? coverage.coverageText : undefined,
  };
}

function validateSnapshotValue(value: unknown, expectedBoardPath: string): value is {
  schemaVersion: 1;
  boardPath: string;
  capturedAt: string;
  projection: BoardJournalProjection;
} {
  if (!value || typeof value !== 'object') return false;
  const snapshot = value as Record<string, unknown>;
  return snapshot.schemaVersion === 1 && snapshot.boardPath === expectedBoardPath &&
    typeof snapshot.capturedAt === 'string' && normalizeTimestamp(snapshot.capturedAt) !== null &&
    validateProjection(snapshot.projection);
}

/**
 * Append-only, shared JSONL journal for multiple boards. Nothing is recorded
 * until `startCoverage` is explicitly called; the service never writes a board
 * file. Call `recordCommittedChange` only after the board transaction commits.
 */
export class BoardJournalService {
  readonly paths: BoardJournalPaths;
  private readonly sharedQueue: SharedJournalQueue;
  private snapshotSequence = 0;

  constructor(
    private readonly storage: BoardJournalStorage,
    settings: Pick<W2KanbanSettings, 'kanban-data-folder' | 'kanban-journal-path' | 'kanban-snapshots-folder'> = {},
    private readonly options: BoardJournalOptions = {}
  ) {
    this.paths = resolveBoardJournalPaths(settings);
    this.sharedQueue = getSharedJournalQueue(storage, this.paths.journalPath);
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.sharedQueue.tail.then(operation);
    this.sharedQueue.tail = result.then(() => undefined, () => undefined);
    return result;
  }

  private getTimestamp(value?: string | Date): string | null {
    return normalizeTimestamp(value ?? this.options.now?.() ?? new Date());
  }

  private async readJournal(): Promise<ReadJournalResult> {
    try {
      const text = (await this.storage.readText(this.paths.journalPath)) ?? '';
      return { text, ...parseJournalText(text) };
    } catch (error) {
      return {
        text: '', events: [], corruptRows: [],
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private async appendDrafts(
    text: string,
    boardPath: string,
    at: string,
    drafts: EventDraft[]
  ): Promise<BoardJournalEvent[]> {
    if (!drafts.length) return [];
    const firstLine = nextLineNumber(text);
    const events = drafts.map((draft, index) => toEvent(draft, boardPath, at, firstLine + index));
    const prefix = text && !/(?:\r?\n)$/.test(text) ? '\n' : '';
    const content = `${prefix}${events.map((event) => JSON.stringify(event)).join('\n')}\n`;
    await this.storage.appendText(this.paths.journalPath, content);
    return events;
  }

  /** Start or restart the tracked window and persist the current board as its baseline. */
  startCoverage(
    rawBoardPath: string,
    baseline: BoardJournalProjection,
    at?: string | Date
  ): Promise<JournalResult<CoverageStartValue>> {
    return this.enqueue(async () => {
      const boardPath = validateBoardPath(rawBoardPath);
      if (!boardPath) return { ok: false, reason: 'Board path must be a relative vault path.' };
      if (!validateProjection(baseline)) return { ok: false, reason: 'Baseline projection is invalid or has duplicate card keys.' };
      const timestamp = this.getTimestamp(at);
      if (!timestamp) return { ok: false, reason: 'Coverage start timestamp is invalid.' };

      const read = await this.readJournal();
      if (read.error) return { ok: false, reason: `Journal read failed: ${read.error}` };
      let event: BoardJournalEvent;
      try {
        [event] = await this.appendDrafts(read.text, boardPath, timestamp, [{
          type: 'coverage-start',
          cards: canonicalCards(baseline.cards),
          lanes: canonicalLanes(baseline.lanes),
          identityIssues: unique(baseline.identityIssues),
        }]);
      } catch (error) {
        return { ok: false, reason: `Journal append failed: ${error instanceof Error ? error.message : String(error)}` };
      }

      const parsedLine = { event, lineNumber: event.seq };
      const nextRead: ReadJournalResult = {
        ...read,
        events: [...read.events, parsedLine],
      };
      return {
        ok: true,
        value: { event, coverage: replayBoard(boardPath, nextRead.events, nextRead.corruptRows).coverage },
      };
    });
  }

  /** Mark a known interruption in observation while retaining a replayable state snapshot. */
  markCoverageGap(
    rawBoardPath: string,
    projection: BoardJournalProjection,
    reason: string,
    at?: string | Date
  ): Promise<JournalResult<CoverageGapValue>> {
    return this.enqueue(async () => {
      const boardPath = validateBoardPath(rawBoardPath);
      if (!boardPath) return { ok: false, reason: 'Board path must be a relative vault path.' };
      if (!validateProjection(projection)) {
        return { ok: false, reason: 'Gap projection is invalid or has duplicate card keys.' };
      }
      const gapReason = typeof reason === 'string' ? reason.trim() : '';
      if (!gapReason) return { ok: false, reason: 'Coverage gap reason must not be empty.' };
      const timestamp = this.getTimestamp(at);
      if (!timestamp) return { ok: false, reason: 'Coverage gap timestamp is invalid.' };

      const read = await this.readJournal();
      if (read.error) return { ok: false, reason: `Journal read failed: ${read.error}` };
      const replay = replayBoard(boardPath, read.events, read.corruptRows);
      if (replay.coverage.status === 'off') {
        return { ok: true, value: { recorded: false, reason: 'coverage-off', coverage: replay.coverage } };
      }

      let event: BoardJournalEvent;
      try {
        [event] = await this.appendDrafts(read.text, boardPath, timestamp, [
          makeCoverageGap(projection.cards, gapReason, projection.identityIssues, [], projection.lanes),
        ]);
      } catch (error) {
        return { ok: false, reason: `Journal append failed: ${error instanceof Error ? error.message : String(error)}` };
      }
      const nextRead: ReadJournalResult = {
        ...read,
        events: [...read.events, { event, lineNumber: event.seq }],
      };
      return {
        ok: true,
        value: { recorded: true, event, coverage: replayBoard(boardPath, nextRead.events, nextRead.corruptRows).coverage },
      };
    });
  }

  /** Record only a committed model diff. Equal projections are ignored. */
  recordCommittedChange(
    rawBoardPath: string,
    before: BoardJournalProjection,
    after: BoardJournalProjection,
    at?: string | Date
  ): Promise<JournalResult<CommittedChangeValue>> {
    return this.enqueue(async () => {
      const boardPath = validateBoardPath(rawBoardPath);
      if (!boardPath) return { ok: false, reason: 'Board path must be a relative vault path.' };
      if (!validateProjection(before) || !validateProjection(after)) {
        return { ok: false, reason: 'Committed board projection is invalid or has duplicate card keys.' };
      }
      if (sameProjection(before.cards, after.cards, before.lanes, after.lanes) &&
        JSON.stringify(unique(before.identityIssues)) === JSON.stringify(unique(after.identityIssues))) {
        const read = await this.readJournal();
        if (read.error) return { ok: false, reason: `Journal read failed: ${read.error}` };
        const coverage = replayBoard(boardPath, read.events, read.corruptRows).coverage;
        return { ok: true, value: { recorded: false, reason: 'no-op', events: [], coverage } };
      }
      const timestamp = this.getTimestamp(at);
      if (!timestamp) return { ok: false, reason: 'Commit timestamp is invalid.' };

      const read = await this.readJournal();
      if (read.error) return { ok: false, reason: `Journal read failed: ${read.error}` };
      const replay = replayBoard(boardPath, read.events, read.corruptRows);
      if (replay.coverage.status === 'off') {
        return {
          ok: true,
          value: { recorded: false, reason: 'coverage-off', events: [], coverage: replay.coverage },
        };
      }

      const drafts: EventDraft[] = [];
      const replayCards = replay.currentCards.map((entry) => entry.card);
      const continuityIssues: string[] = [];
      if (!sameProjection(replayCards, before.cards, replay.lanes, before.lanes)) {
        continuityIssues.push('Committed before-state differs from the last journaled board state.');
        drafts.push(makeCoverageGap(before.cards, continuityIssues[0], [], [], before.lanes));
      }
      if (read.corruptRows.length) {
        continuityIssues.push(`${read.corruptRows.length} corrupt journal row(s) prevent complete coverage.`);
        drafts.push(makeCoverageGap(before.cards, continuityIssues[continuityIssues.length - 1], [], [], before.lanes));
      }

      const change = buildCardEventDrafts(before, after);
      drafts.push(...change.events.map((draft) => ({ ...draft, lanes: canonicalLanes(after.lanes) })));
      const laneMetadataChanged = JSON.stringify(canonicalLanes(before.lanes)) !==
        JSON.stringify(canonicalLanes(after.lanes));
      if (laneMetadataChanged && !change.events.length) {
        drafts.push({ type: 'lanes-update', lanes: canonicalLanes(after.lanes) });
      }
      const allIdentityIssues = unique([
        ...before.identityIssues,
        ...after.identityIssues,
        ...change.issues,
      ]);
      if (allIdentityIssues.length) {
        continuityIssues.push(...allIdentityIssues);
        drafts.push(makeCoverageGap(
          after.cards,
          allIdentityIssues.join(' '),
          allIdentityIssues,
          change.uncertainCardKeys,
          after.lanes
        ));
      }

      if (!drafts.length) {
        const coverage = replay.coverage;
        return { ok: true, value: { recorded: false, reason: 'no-op', events: [], coverage } };
      }

      let events: BoardJournalEvent[];
      try {
        events = await this.appendDrafts(read.text, boardPath, timestamp, drafts);
      } catch (error) {
        return { ok: false, reason: `Journal append failed: ${error instanceof Error ? error.message : String(error)}` };
      }
      const appendedLines = events.map((event) => ({ event, lineNumber: event.seq }));
      const nextRead: ReadJournalResult = {
        ...read,
        events: [...read.events, ...appendedLines],
      };
      const coverage = replayBoard(boardPath, nextRead.events, nextRead.corruptRows).coverage;
      return { ok: true, value: { recorded: true, events, coverage } };
    });
  }

  /** Write an explicit, immutable JSON snapshot under the validated snapshots folder. */
  createManualSnapshot(
    rawBoardPath: string,
    projection: BoardJournalProjection,
    at?: string | Date
  ): Promise<JournalResult<ManualSnapshotValue>> {
    return this.enqueue(async () => {
      const boardPath = validateBoardPath(rawBoardPath);
      if (!boardPath) return { ok: false, reason: 'Board path must be a relative vault path.' };
      if (!validateProjection(projection)) return { ok: false, reason: 'Snapshot projection is invalid or has duplicate card keys.' };
      const timestamp = this.getTimestamp(at);
      if (!timestamp) return { ok: false, reason: 'Snapshot timestamp is invalid.' };
      const read = await this.readJournal();
      if (read.error) return { ok: false, reason: `Journal read failed: ${read.error}` };

      let previous: { capturedAt: string; projection: BoardJournalProjection } | null = null;
      let previousSnapshotProblem: string | undefined;
      const previousEntry = read.events.slice().reverse().find(({ event }) =>
        event.boardPath === boardPath && event.type === 'manual-snapshot' && !!event.snapshotPath
      );
      if (previousEntry?.event.snapshotPath) {
        try {
          const text = await this.storage.readText(previousEntry.event.snapshotPath);
          if (text === null) previousSnapshotProblem = 'Previous snapshot file is missing.';
          else {
            const value: unknown = JSON.parse(text);
            if (validateSnapshotValue(value, boardPath)) {
              previous = { capturedAt: value.capturedAt, projection: value.projection };
            } else previousSnapshotProblem = 'Previous snapshot file is invalid.';
          }
        } catch (error) {
          previousSnapshotProblem = `Previous snapshot could not be read: ${error instanceof Error ? error.message : String(error)}`;
        }
      }

      const snapshot = {
        schemaVersion: 1,
        boardPath,
        capturedAt: timestamp,
        projection: {
          cards: canonicalCards(projection.cards),
          identityIssues: unique(projection.identityIssues),
          lanes: canonicalLanes(projection.lanes),
        },
      };
      const snapshotPath = this.makeSnapshotPath(boardPath, timestamp);
      if (!snapshotPath) return { ok: false, reason: 'Snapshots folder conflicts with the journal path.' };
      try {
        await this.storage.createText(snapshotPath, `${JSON.stringify(snapshot, null, 2)}\n`);
      } catch (error) {
        return { ok: false, reason: `Snapshot write failed: ${error instanceof Error ? error.message : String(error)}` };
      }

      const diff = compareBoardSnapshots(previous, { capturedAt: timestamp, projection: snapshot.projection });
      if (previousSnapshotProblem) diff.limitations.push(previousSnapshotProblem);
      const draft: EventDraft = {
        type: 'manual-snapshot',
        snapshotPath,
        diffSummary: {
          added: diff.added.length,
          removed: diff.removed.length,
          moved: diff.moved.length,
          textChanged: diff.textChanged.length,
          identityUncertain: diff.identityUncertain.length,
        },
      };
      try {
        await this.appendDrafts(read.text, boardPath, timestamp, [draft]);
      } catch (error) {
        return {
          ok: false,
          reason: `Snapshot was created, but its journal index failed: ${error instanceof Error ? error.message : String(error)}`,
          snapshotPath,
        };
      }
      return { ok: true, value: { snapshotPath, diff } };
    });
  }

  /** Read-only digest for one board, or for every board in the shared journal. */
  digest(rawBoardPath?: string, options: FlowMetricOptions = {}): Promise<BoardJournalDigest[]> {
    return this.enqueue(async () => {
    const requestedPath = rawBoardPath === undefined ? undefined : validateBoardPath(rawBoardPath);
    if (rawBoardPath !== undefined && !requestedPath) {
      return [makeDigest(rawBoardPath, {
        text: '', events: [], corruptRows: [], error: 'Board path must be a relative vault path.',
      })];
    }

    const from = options.from === undefined ? undefined : normalizeTimestamp(options.from) ?? undefined;
    const to = options.to === undefined ? undefined : normalizeTimestamp(options.to) ?? undefined;
    const invalidRange = (options.from !== undefined && !from) || (options.to !== undefined && !to) ||
      (!!from && !!to && Date.parse(from) > Date.parse(to));
    if (invalidRange) {
      const error = options.from !== undefined && !from || options.to !== undefined && !to
        ? 'Digest date range is invalid.'
        : 'Digest start is after its end.';
      return [makeDigest(requestedPath || '', {
        text: '', events: [], corruptRows: [], error,
      })];
    }

    const read = await this.readJournal();
    if (read.error) {
      return [makeDigest(requestedPath || '', read)];
    }
    const boardPaths = requestedPath
      ? [requestedPath]
      : unique(read.events.map(({ event }) => event.boardPath));
    return boardPaths.map((boardPath) => makeDigest(boardPath, read, { from, to }));
    });
  }

  /** Compare a current projection with one explicit snapshot file without writing either file. */
  compareCurrentToSnapshot(
    rawBoardPath: string,
    projection: BoardJournalProjection,
    rawSnapshotPath: string,
    at?: string | Date
  ): Promise<JournalResult<SnapshotDiff>> {
    return this.enqueue(async () => {
    const boardPath = validateBoardPath(rawBoardPath);
    if (!boardPath) return { ok: false, reason: 'Board path must be a relative vault path.' };
    if (!validateProjection(projection)) {
      return { ok: false, reason: 'Current projection is invalid or has duplicate card keys.' };
    }
    const snapshotPath = validateSnapshotPath(rawSnapshotPath, this.paths);
    if (!snapshotPath) return { ok: false, reason: 'Snapshot path must be inside the configured snapshots folder.' };
    const timestamp = this.getTimestamp(at);
    if (!timestamp) return { ok: false, reason: 'Comparison timestamp is invalid.' };

    let text: string | null;
    try {
      text = await this.storage.readText(snapshotPath);
    } catch (error) {
      return { ok: false, reason: `Snapshot read failed: ${error instanceof Error ? error.message : String(error)}` };
    }
    if (text === null) return { ok: false, reason: 'Snapshot file was not found.' };
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch (error) {
      return { ok: false, reason: `Snapshot JSON is invalid: ${error instanceof Error ? error.message : String(error)}` };
    }
    if (!validateSnapshotValue(value, boardPath)) {
      return { ok: false, reason: 'Snapshot file has an invalid shape or belongs to a different board.' };
    }

    return {
      ok: true,
      value: compareBoardSnapshots(
        { capturedAt: value.capturedAt, projection: value.projection },
        { capturedAt: timestamp, projection: {
          cards: canonicalCards(projection.cards),
          identityIssues: unique(projection.identityIssues),
          lanes: canonicalLanes(projection.lanes),
        } }
      ),
    };
    });
  }

  /** Read-only flow metrics. Missing dates remain unknown instead of becoming zero. */
  flowMetrics(rawBoardPath: string, options: FlowMetricOptions = {}): Promise<BoardFlowMetrics> {
    return this.enqueue(async () => {
    const boardPath = validateBoardPath(rawBoardPath);
    if (!boardPath) return this.unknownFlowMetrics(rawBoardPath, errorCoverage('Board path must be a relative vault path.'));

    const read = await this.readJournal();
    if (read.error) return this.unknownFlowMetrics(boardPath, errorCoverage(`Journal read failed: ${read.error}`));
    const to = options.to === undefined ? this.getTimestamp() : normalizeTimestamp(options.to);
    const requestedFrom = options.from === undefined ? undefined : normalizeTimestamp(options.from) ?? undefined;
    if (!to || (options.from !== undefined && !requestedFrom)) {
      return this.unknownFlowMetrics(boardPath, errorCoverage('Flow metric date range is invalid.'));
    }
    const replay = replayBoard(boardPath, read.events, read.corruptRows, undefined, to);
    const from = options.from === undefined
      ? replay.coverage.startedAt
      : requestedFrom;
    if (from && Date.parse(from) > Date.parse(to)) {
      return this.unknownFlowMetrics(boardPath, errorCoverage('Flow metric start is after its end.'));
    }
    const coverage = coverageForPeriod(replay.coverage, read.events, boardPath, from, to);

    const durationAge: number[] = [];
    let unknownAge = 0;
    const durationCycle: number[] = [];
    let unknownCycle = 0;
    const current = replay.currentCards;
    current.forEach((entry) => {
      const { card } = entry;
      if (!card.archived && !card.complete && !card.cancelled) {
        const createdAt = card.createdAt ?? entry.createdAt;
        const createdTime = createdAt ? Date.parse(createdAt) : Number.NaN;
        if (card.identityAmbiguous || entry.uncertainContinuity || !Number.isFinite(createdTime) || createdTime > Date.parse(to)) {
          unknownAge++;
        } else durationAge.push(Date.parse(to) - createdTime);
      }

      if (card.complete) {
        const createdAt = card.createdAt ?? entry.createdAt;
        const completedAt = card.completedAt ?? entry.completedAt;
        const createdTime = createdAt ? Date.parse(createdAt) : Number.NaN;
        const completedTime = completedAt ? Date.parse(completedAt) : Number.NaN;
        if (Number.isFinite(completedTime) && ((from && completedTime < Date.parse(from)) || completedTime > Date.parse(to))) return;
        if (card.identityAmbiguous || entry.uncertainContinuity || entry.cycleUnknown || !Number.isFinite(createdTime) ||
          !Number.isFinite(completedTime) || completedTime < createdTime) {
          unknownCycle++;
        } else durationCycle.push(completedTime - createdTime);
      }
    });

    const completeTransitions = replay.events.filter((event) => {
      if (event.type !== 'complete' || !event.at) return false;
      const time = Date.parse(event.at);
      return Number.isFinite(time) && (!from || time >= Date.parse(from)) && time <= Date.parse(to);
    }).length;
    const coverageAvailable = coverage.status !== 'off' && coverage.status !== 'error';
    const currentWip = current.filter((entry) =>
      !entry.card.archived && !entry.card.complete && !entry.card.cancelled
    ).length;
    const laneCounts = new Map<number, { lane: string; count: number }>();
    replay.lanes?.forEach(({ lane, laneIndex }) => laneCounts.set(laneIndex, { lane, count: 0 }));
    current.forEach((entry) => {
      const card = entry.card;
      if (card.archived) return;
      if (!laneCounts.has(card.laneIndex)) laneCounts.set(card.laneIndex, { lane: card.lane, count: 0 });
      if (!card.complete && !card.cancelled) {
        const lane = laneCounts.get(card.laneIndex) as { lane: string; count: number };
        lane.count++;
      }
    });
    const missingLaneMetadata = 'Lane metadata is missing from this legacy projection; empty lanes are unknown.';
    const laneWipStatus: MetricStatus = !coverageAvailable
      ? 'unknown'
      : coverage.status === 'partial' || replay.lanes === undefined ? 'partial' : 'known';
    const laneReason = !coverageAvailable
      ? coverage.coverageText
      : unique([
        ...(coverage.status === 'partial' ? [coverage.coverageText] : []),
        ...(replay.lanes === undefined ? [missingLaneMetadata] : []),
      ]).join(' ') || undefined;
    const wipByLane = {
      status: laneWipStatus,
      lanes: Array.from(laneCounts.entries()).sort((left, right) => left[0] - right[0]).map(([laneIndex, value]) => ({
        lane: value.lane,
        laneIndex,
        count: coverageAvailable ? value.count : null,
        status: laneWipStatus,
        reason: laneWipStatus === 'known' ? undefined : laneReason,
      })),
      reason: laneReason,
    };

    return {
      boardPath,
      coverage,
      window: { from, to },
      age: durationSummary(durationAge, unknownAge, coverage, 'No open cards are available in the tracked state.'),
      cycle: durationSummary(durationCycle, unknownCycle, coverage, 'No completed cards are available in the tracked state.'),
      throughput: countSummary(
        coverageAvailable ? completeTransitions : null,
        coverage,
        'Coverage has not been started.'
      ),
      wip: countSummary(
        coverageAvailable ? currentWip : null,
        coverage,
        'Coverage has not been started.'
      ),
      wipByLane,
    };
    });
  }

  private unknownFlowMetrics(boardPath: string, coverage: CoverageSummary): BoardFlowMetrics {
    return {
      boardPath,
      coverage,
      window: { to: this.getTimestamp() || new Date().toISOString() },
      age: blankMetric('unknown', coverage.coverageText),
      cycle: blankMetric('unknown', coverage.coverageText),
      throughput: { value: null, status: 'unknown', reason: coverage.coverageText },
      wip: { value: null, status: 'unknown', reason: coverage.coverageText },
      wipByLane: { status: 'unknown', lanes: [], reason: coverage.coverageText },
    };
  }

  private makeSnapshotPath(boardPath: string, timestamp: string): string | null {
    const fileName = boardPath.split('/').pop() || 'board';
    const stem = fileName.replace(/\.[^/.]+$/, '').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'board';
    const stamp = timestamp.replace(/[:.]/g, '-');
    this.snapshotSequence++;
    const path = normalizeVaultPath(
      `${this.paths.snapshotsFolder}/${stem}-${contentHash(boardPath)}-${stamp}-${this.snapshotSequence}.json`
    );
    if (!path.ok || path.value === this.paths.journalPath || path.value.startsWith(`${this.paths.journalPath}/`)) return null;
    return path.value;
  }
}


