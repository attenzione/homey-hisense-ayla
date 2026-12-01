/**
 * Minimal typed event emitter.
 *
 * Node's EventEmitter only became generic in newer @types/node than the Homey
 * runtime targets, and we need very little of it, so this is a ~40 line
 * stand-in with exact payload types per event.
 */
export type EventMap = Record<string, unknown[]>;

export type Listener<Args extends unknown[]> = (...args: Args) => void;

export class Emitter<E extends EventMap> {
  readonly #listeners = new Map<keyof E, Set<Listener<never>>>();

  on<K extends keyof E>(event: K, listener: Listener<E[K]>): () => void {
    const set = this.#listeners.get(event) ?? new Set();
    set.add(listener);
    this.#listeners.set(event, set);
    return () => this.off(event, listener);
  }

  off<K extends keyof E>(event: K, listener: Listener<E[K]>): void {
    this.#listeners.get(event)?.delete(listener);
  }

  emit<K extends keyof E>(event: K, ...args: E[K]): void {
    const set = this.#listeners.get(event);
    if (!set) return;
    // Copy so listeners may unsubscribe while we iterate.
    for (const listener of [...set]) (listener as Listener<E[K]>)(...args);
  }
}
