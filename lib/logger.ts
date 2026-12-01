/** Whatever we log through — Homey's App/Device satisfies this shape. */
export interface Logger {
  log(...args: unknown[]): void;
  error(...args: unknown[]): void;
}

/** Console-backed logger for the standalone tools and tests. */
export const consoleLogger: Logger = {
  log: (...args) => console.log(...args),
  error: (...args) => console.error(...args),
};

export const silentLogger: Logger = {
  log: () => {},
  error: () => {},
};

/** Prefixes every line, e.g. `[lan]`. */
export function prefixed(logger: Logger, prefix: string): Logger {
  return {
    log: (...args) => logger.log(prefix, ...args),
    error: (...args) => logger.error(prefix, ...args),
  };
}
