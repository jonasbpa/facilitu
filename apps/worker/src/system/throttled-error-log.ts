import type { Logger } from '@nestjs/common';

const INTERVAL_MS = 30_000;

/**
 * BullMQ emits an `error` event on every failed reconnect; without a listener it prints each
 * one. This logs one structured warning per source every 30 s instead.
 */
export function throttledErrorLog(logger: Logger, source: string): (error: Error) => void {
  let lastAt = 0;
  return (error) => {
    const now = Date.now();
    if (now - lastAt < INTERVAL_MS) return;
    lastAt = now;
    logger.warn(`${source}: ${error.message}`);
  };
}
