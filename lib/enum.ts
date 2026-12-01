/**
 * A numeric enum with name lookup, which the Ayla property tables lean on
 * heavily.
 *
 * Values travel over the wire as plain integers, so an Enum keeps the numeric
 * value as the source of truth while giving type-safe access by name. Duplicate
 * values are aliases, and the first declared name wins on reverse lookup
 * (`FglOperationMode.FAN_ONLY === FglOperationMode.FAN === 5`).
 */
export class Enum<const T extends Record<string, number>> {
  readonly members: T;

  readonly #byValue = new Map<number, Extract<keyof T, string>>();

  constructor(members: T) {
    this.members = members;
    for (const [name, value] of Object.entries(members)) {
      if (!this.#byValue.has(value)) this.#byValue.set(value, name as Extract<keyof T, string>);
    }
  }

  get names(): Extract<keyof T, string>[] {
    return Object.keys(this.members) as Extract<keyof T, string>[];
  }

  /** Distinct values, aliases collapsed. */
  get values(): number[] {
    return [...this.#byValue.keys()];
  }

  /** Type-safe lookup by name: `Power.of('ON')`. */
  of(name: Extract<keyof T, string>): number {
    return this.members[name]!;
  }

  /** Lenient lookup for values arriving off the wire or from Homey settings. */
  value(input: string | number | boolean): number {
    if (typeof input === 'boolean') return input ? 1 : 0;
    if (typeof input === 'number') {
      if (!this.#byValue.has(input)) throw new RangeError(`${input} is not a valid value of this enum.`);
      return input;
    }
    const byName = this.members[input.toUpperCase()];
    if (byName !== undefined) return byName;
    const asNumber = Number(input);
    if (Number.isFinite(asNumber) && this.#byValue.has(asNumber)) return asNumber;
    throw new RangeError(`"${input}" is not a valid name or value of this enum.`);
  }

  /** Reverse lookup: `Power.name(1) === 'ON'`. */
  name(value: number): Extract<keyof T, string> {
    const name = this.#byValue.get(value);
    if (name === undefined) throw new RangeError(`${value} is not a valid value of this enum.`);
    return name;
  }

  nameOr<D>(value: number, fallback: D): Extract<keyof T, string> | D {
    return this.#byValue.get(value) ?? fallback;
  }
}

/** The union of valid names for an Enum instance. */
export type EnumName<E> = E extends Enum<infer T> ? Extract<keyof T, string> : never;
