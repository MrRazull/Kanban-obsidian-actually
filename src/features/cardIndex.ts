import type { AnalysisCard } from './boardAnalysis';

type Refresh = { wanted: Set<string>; reading?: string; invalidated: boolean };

/** Lazy snapshots of boards. A refresh reads one path at a time. */
export class CardIndex {
  private rows = new Map<string, AnalysisCard[]>();
  private pending = new Set<Refresh>();
  readonly unsettledPaths = new Set<string>();

  invalidate(path: string) {
    this.rows.delete(path);
    // Vault events include every note, attachment and old name. Only an
    // in-flight reader needs to remember that its bytes were invalidated.
    for (const request of this.pending) {
      if (request.reading === path) request.invalidated = true;
    }
  }

  clear() {
    this.rows.clear();
    this.pending.clear();
    this.unsettledPaths.clear();
  }

  async refresh(
    paths: string[],
    load: (path: string) => Promise<AnalysisCard[] | null>,
    cancelled: () => boolean = () => false
  ): Promise<AnalysisCard[]> {
    if (cancelled()) return [];
    const wanted = new Set(paths);
    for (const path of this.rows.keys()) if (!wanted.has(path)) this.rows.delete(path);
    for (const path of this.unsettledPaths) if (!wanted.has(path)) this.unsettledPaths.delete(path);
    // A newer inventory can evict both the current read and paths still queued.
    // Recreating a file under the same name must not re-enable an old read.
    for (const previous of this.pending) {
      for (const path of previous.wanted) if (!wanted.has(path)) previous.wanted.delete(path);
    }

    const request: Refresh = { wanted, invalidated: false };
    this.pending.add(request);
    try {
      for (const path of wanted) {
        if (this.rows.has(path)) continue;
        this.unsettledPaths.delete(path);
        for (let attempt = 0; attempt < 2; attempt++) {
          if (!this.pending.has(request) || cancelled()) return [];
          request.reading = path;
          request.invalidated = false;
          const rows = await load(path);
          if (!this.pending.has(request) || cancelled()) return [];
          if (!wanted.has(path) || this.rows.has(path)) break;
          if (request.invalidated) {
            this.unsettledPaths.add(path);
            continue;
          }
          // [] is an empty board. null is an I/O/parse failure to retry next time.
          this.unsettledPaths.delete(path);
          if (rows !== null) this.rows.set(path, rows);
          break;
        }
      }
      return this.all();
    } finally {
      this.pending.delete(request);
    }
  }

  all(): AnalysisCard[] {
    const result: AnalysisCard[] = [];
    for (const rows of this.rows.values()) for (const card of rows) result.push(card);
    return result;
  }

  search(query: string): AnalysisCard[] {
    const tokens = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    return this.all().filter((card) => {
      const haystack = [card.text, card.board, card.lane, ...card.tags].join(' ').toLocaleLowerCase();
      return tokens.every((token) => haystack.includes(token));
    });
  }
}
