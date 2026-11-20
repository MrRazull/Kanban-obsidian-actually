import { GenerationQueue, QueueIdleResult } from './promiseQueue';
import { yieldToUi, type UiYieldHost } from './uiYield';

const { compare } = new Intl.Collator(undefined, {
  usage: 'sort',
  sensitivity: 'base',
  numeric: true,
});

export const defaultSort = compare;

export class PromiseCapability<T = void> {
  promise: Promise<T>;

  resolve: (data: T) => void;
  reject: (reason?: any) => void;

  settled = false;

  constructor() {
    this.promise = new Promise((resolve, reject) => {
      this.resolve = (data) => {
        this.settled = true;
        resolve(data);
      };

      this.reject = (reason) => {
        this.settled = true;
        reject(reason);
      };
    });
  }
}

type QAble = () => Promise<any>;

/**
 * K05: очередь превью с поколениями. Публичный API сохранён, но состояние
 * ведёт GenerationQueue: старый runner не сбрасывает isRunning новой очереди и
 * не эмитит queueEmpty для чужого поколения, а `whenIdle()` всегда имеет исход.
 */
export class PromiseQueue {
  private inner: GenerationQueue;

  constructor(
    onComplete: (result: QueueIdleResult) => void,
    getHost: () => UiYieldHost = () => activeWindow,
  ) {
    this.inner = new GenerationQueue({
      onComplete,
      yieldToMain: () => yieldToUi(getHost()),
    });
  }

  get isRunning(): boolean {
    return this.inner.isRunning;
  }

  get queue(): Array<QAble> {
    return this.inner.itemsView;
  }

  get generation(): number {
    return this.inner.generation;
  }

  get outcome() {
    return this.inner.outcome;
  }

  clear() {
    this.inner.clear();
  }

  add(item: QAble) {
    this.inner.add(item);
  }

  whenIdle() {
    return this.inner.whenIdle();
  }
}
