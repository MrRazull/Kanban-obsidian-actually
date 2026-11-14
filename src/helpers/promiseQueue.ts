/**
 * K05: очередь задач с поколениями.
 *
 * Раньше `PromiseQueue` не различал «свою» и «новую» работу: `clear()` просто
 * обнулял массив и `isRunning`, поэтому старый runner после `await` продолжал
 * считать себя активным — сбрасывал `isRunning` уже у нового поколения,
 * вызывал `onComplete` (queueEmpty) для чужого файла и дописывал кэш/заголовок
 * уже другой доски. Кроме того, ожидание «очередь пуста» не имело исхода:
 * отменённая работа выглядела как зависшая.
 *
 * Здесь у очереди есть поколение и явный исход ожидания: completed | cancelled.
 */

export type QueueOutcome = 'completed' | 'cancelled';

export interface QueueIdleResult {
  generation: number;
  outcome: QueueOutcome;
}

export interface QueueOptions {
  onComplete?: (result: QueueIdleResult) => void;
  /** Позволяет отдать управление UI; в тестах — сразу резолвится. */
  yieldToMain?: () => Promise<void>;
  batchSize?: number;
}

export class GenerationQueue {
  private items: Array<() => Promise<unknown>> = [];
  private waiters: Array<(result: QueueIdleResult) => void> = [];
  private running = false;
  private generationCounter = 0;
  private lastOutcome: QueueOutcome | null = null;

  private readonly onComplete?: (result: QueueIdleResult) => void;
  private readonly yieldToMain: () => Promise<void>;
  private readonly batchSize: number;

  constructor(options: QueueOptions = {}) {
    this.onComplete = options.onComplete;
    this.yieldToMain = options.yieldToMain || (() => Promise.resolve());
    this.batchSize = options.batchSize && options.batchSize > 0 ? options.batchSize : 5;
  }

  get generation(): number {
    return this.generationCounter;
  }

  get isRunning(): boolean {
    return this.running;
  }

  get pending(): number {
    return this.items.length;
  }

  /** Только для чтения: внешний код не должен менять массив напрямую. */
  get itemsView(): Array<() => Promise<unknown>> {
    return this.items.slice();
  }

  get outcome(): QueueOutcome | null {
    return this.lastOutcome;
  }

  /** Инвалидирует текущее поколение: старый runner больше ничего не меняет. */
  clear() {
    this.items.length = 0;
    this.generationCounter += 1;
    this.running = false;
    this.settle('cancelled');
  }

  add(item: () => Promise<unknown>) {
    this.items.push(item);

    if (!this.running) {
      void this.run(this.generationCounter);
    }
  }

  /** Ждём именно это поколение; исход всегда определён. */
  whenIdle(): Promise<QueueIdleResult> {
    if (!this.running) {
      return Promise.resolve({
        generation: this.generationCounter,
        outcome: this.lastOutcome || 'completed',
      });
    }

    return new Promise((resolve) => {
      this.waiters.push(resolve);
    });
  }

  private settle(outcome: QueueOutcome) {
    const result: QueueIdleResult = { generation: this.generationCounter, outcome };

    this.lastOutcome = outcome;

    const waiters = this.waiters;

    this.waiters = [];
    waiters.forEach((resolve) => resolve(result));
  }

  private async run(generation: number) {
    this.running = true;

    try {
      while (this.generationCounter === generation && this.items.length > 0) {
        const batch = this.items.splice(0, this.batchSize);

        try {
          await Promise.all(batch.map((item) => item()));
        } catch (e) {
          console.error(e);
        }

        // Поколение сменилось во время await: не трогаем состояние новой очереди.
        if (this.generationCounter !== generation) {
          return;
        }

        await this.yieldToMain();

        if (this.generationCounter !== generation) {
          return;
        }
      }
    } finally {
      if (this.generationCounter === generation) {
        this.running = false;
        this.settle('completed');
        this.onComplete?.({ generation, outcome: 'completed' });
      }
    }
  }
}
