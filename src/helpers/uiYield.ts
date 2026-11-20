/** Host capabilities used to yield preview work back to the UI. */
export type UiYieldHost = Pick<Window, 'setTimeout'> & {
  scheduler?: {
    yield?: () => Promise<unknown>;
  };
};

/**
 * Yield to the browser's prioritized scheduler when available, falling back to
 * a zero-delay timer. Both host methods are called with their owning receiver.
 */
export function yieldToUi(host: UiYieldHost): Promise<void> {
  const scheduler = host.scheduler;

  if (typeof scheduler?.yield === 'function') {
    return scheduler.yield.call(scheduler).then((): void => undefined);
  }

  return new Promise<void>((resolve) => {
    host.setTimeout(resolve, 0);
  });
}
