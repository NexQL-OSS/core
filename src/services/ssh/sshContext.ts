import { AsyncLocalStorage } from 'async_hooks';

/**
 * Whether the current work runs without a user waiting for it (timers, polling,
 * MCP, sync). Such work must not open a question. The default is interactive.
 */
const background = new AsyncLocalStorage<boolean>();

export function runSshInBackground<T>(fn: () => T): T {
  return background.run(true, fn);
}

/** For what a user starts from inside background work, such as a button in a notice. */
export function runSshInForeground<T>(fn: () => T): T {
  return background.run(false, fn);
}

export function isSshBackground(): boolean {
  return background.getStore() === true;
}
