/*
 * Key derivation, framing and the stateful cipher of the Ayla LAN protocol.
 *
 * The protocol derives three keys from the (cloud provided) lanip_key
 * plus the randoms/timestamps swapped during key exchange. Both sides then keep
 * ONE stateful AES-256-CBC cipher alive for the whole session: the IV chains
 * from the previous message, so ciphers must never be re-created and never be
 * finalised.
 */

import crypto from 'node:crypto';

export const BLOCK_SIZE = 16;

const ALPHANUM = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

/** The key_exchange payload the AC posts to us. */
export interface KeyExchange {
  ver: number;
  proto: number;
  key_id: number;
  random_1: string;
  time_1: number;
  sec?: unknown;
}

/** Our half of the key exchange, returned to the AC. */
export interface KeyExchangeReply {
  random_2: string;
  time_2: number;
}

/** The on-the-wire envelope used for every encrypted message. */
export interface Envelope {
  enc: string;
  sign: string;
}

export class KeyIdReplacedError extends Error {
  readonly oldId: number;

  readonly newId: number;

  constructor(oldId: number, newId: number) {
    super(
      `The key_id has been replaced! Old ID was ${oldId}; new ID is ${newId}. `
        + 'Re-run discovery to fetch the new LAN key.',
    );
    this.name = 'KeyIdReplacedError';
    this.oldId = oldId;
    this.newId = newId;
  }
}

export class SignatureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SignatureError';
  }
}

export function hmacDigest(key: Buffer, msg: Buffer): Buffer {
  return crypto.createHmac('sha256', key).update(msg).digest();
}

/** build_key(lanip_key, msg) = HMAC(lanip_key, HMAC(lanip_key, msg) + msg) */
export function buildKey(lanipKey: Buffer, msg: Buffer): Buffer {
  return hmacDigest(lanipKey, Buffer.concat([hmacDigest(lanipKey, msg), msg]));
}

/** Zero padding (non standard — NOT PKCS#7). */
export function pad(data: Buffer): Buffer {
  const newSize = Math.ceil(data.length / BLOCK_SIZE) * BLOCK_SIZE;
  if (newSize === data.length) return data;
  const out = Buffer.alloc(newSize, 0);
  data.copy(out);
  return out;
}

/** Strip trailing zero bytes. */
export function unpad(data: Buffer): Buffer {
  let end = data.length;
  while (end > 0 && data[end - 1] === 0) end -= 1;
  return data.subarray(0, end);
}

export function randomAlphanum(length: number): string {
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) out += ALPHANUM[bytes[i]! % ALPHANUM.length];
  return out;
}

/** A monotonic nanosecond clock, truncated to 40 bits as the protocol expects. */
export function monotonicNsMod40(): number {
  return Number(process.hrtime.bigint() % (2n ** 40n));
}

export type CipherMode = 'encrypt' | 'decrypt';

/**
 * One direction of a session: the derived keys plus the long-lived cipher.
 * The app side encrypts, the device side decrypts.
 */
export class Encryption {
  readonly signKey: Buffer;

  readonly cryptoKey: Buffer;

  readonly ivSeed: Buffer;

  readonly mode: CipherMode;

  private readonly cipher: crypto.Cipher | crypto.Decipher;

  constructor(lanipKey: Buffer, msg: Buffer, mode: CipherMode) {
    this.signKey = buildKey(lanipKey, Buffer.concat([msg, Buffer.from('0', 'utf8')]));
    this.cryptoKey = buildKey(lanipKey, Buffer.concat([msg, Buffer.from('1', 'utf8')]));
    this.ivSeed = buildKey(lanipKey, Buffer.concat([msg, Buffer.from('2', 'utf8')]))
      .subarray(0, BLOCK_SIZE);
    this.mode = mode;
    this.cipher = mode === 'decrypt'
      ? crypto.createDecipheriv('aes-256-cbc', this.cryptoKey, this.ivSeed)
      : crypto.createCipheriv('aes-256-cbc', this.cryptoKey, this.ivSeed);
    // Never call .final(): the cipher is a stream that lives as long as the session.
    this.cipher.setAutoPadding(false);
  }

  /** Encrypt (app side) or decrypt (device side) one already block-aligned buffer. */
  update(buf: Buffer): Buffer {
    return this.cipher.update(buf);
  }

  sign(buf: Buffer): Buffer {
    return hmacDigest(this.signKey, buf);
  }
}

/** Which end of the conversation we are. Determines which key set encrypts. */
export type SessionRole = 'app' | 'device';

export interface SessionParams {
  random1: string;
  time1: number;
  random2: string;
  time2: number;
}

/**
 * Per-device session state.
 *
 * Both ends derive the same two key sets; they just use them in opposite
 * directions. Modelling the role explicitly lets the same class drive the app
 * and — in tests and the simulator — a stand-in air conditioner.
 */
export class LanCrypto {
  readonly lanipKey: string;

  readonly lanipKeyId: number;

  readonly role: SessionRole;

  random1 = '';

  time1 = 0;

  random2 = '';

  time2 = 0;

  /** Keys we encrypt and sign with. */
  outbound!: Encryption;

  /** Keys we decrypt and verify with. */
  inbound!: Encryption;

  constructor(lanipKey: string, lanipKeyId: number | string, role: SessionRole = 'app') {
    this.lanipKey = String(lanipKey);
    this.lanipKeyId = Number(lanipKeyId);
    this.role = role;
    this.establish({
      random1: '',
      time1: 0,
      random2: '',
      time2: 0,
    });
  }

  /** True once a key exchange has completed, i.e. the session keys are real. */
  get established(): boolean {
    return this.random1 !== '' && this.random2 !== '';
  }

  /** Consume the device's key_exchange payload and return our half of it. */
  update(key: KeyExchange): KeyExchangeReply {
    if (Number(key.key_id) !== this.lanipKeyId) {
      throw new KeyIdReplacedError(this.lanipKeyId, Number(key.key_id));
    }
    const reply: KeyExchangeReply = {
      random_2: randomAlphanum(16),
      time_2: monotonicNsMod40(),
    };
    this.establish({
      random1: String(key.random_1),
      time1: Number(key.time_1),
      random2: reply.random_2,
      time2: reply.time_2,
    });
    return reply;
  }

  /** Rebuild the session from known values (the device side, tests, replays). */
  establish({
    random1,
    time1,
    random2,
    time2,
  }: SessionParams): void {
    this.random1 = random1;
    this.time1 = time1;
    this.random2 = random2;
    this.time2 = time2;

    const lanipKey = Buffer.from(this.lanipKey, 'utf8');
    const r1 = Buffer.from(random1, 'utf8');
    const r2 = Buffer.from(random2, 'utf8');
    const t1 = Buffer.from(String(time1), 'utf8');
    const t2 = Buffer.from(String(time2), 'utf8');
    const appMsg = Buffer.concat([r1, r2, t1, t2]);
    const devMsg = Buffer.concat([r2, r1, t2, t1]);

    const [outboundMsg, inboundMsg] = this.role === 'app' ? [appMsg, devMsg] : [devMsg, appMsg];
    this.outbound = new Encryption(lanipKey, outboundMsg, 'encrypt');
    this.inbound = new Encryption(lanipKey, inboundMsg, 'decrypt');
  }

  /** {"enc": base64(cipher(pad(json))), "sign": base64(hmac(signKey, json))} */
  encryptAndSign(data: unknown): Envelope {
    const text = Buffer.from(JSON.stringify(data), 'utf8');
    return {
      enc: this.outbound.update(pad(text)).toString('base64'),
      sign: this.outbound.sign(text).toString('base64'),
    };
  }

  /** Inverse of encryptAndSign, verifying the signature over the *unpadded* plaintext. */
  decryptAndValidate<T = unknown>(data: Envelope): T {
    const enc = Buffer.from(String(data.enc), 'base64');
    if (enc.length === 0 || enc.length % BLOCK_SIZE !== 0) {
      throw new SignatureError(`Ciphertext is not block aligned (${enc.length} bytes).`);
    }
    const text = unpad(this.inbound.update(enc));
    const sign = this.inbound.sign(text);
    const claimed = Buffer.from(String(data.sign), 'base64');
    const message = text.toString('utf8');
    if (claimed.length !== sign.length || !crypto.timingSafeEqual(sign, claimed)) {
      throw new SignatureError(`Invalid signature for:\n${message}`);
    }
    try {
      return JSON.parse(message) as T;
    } catch (err) {
      throw new SignatureError(`Failed to decode message, ${(err as Error).message}:\n${message}`);
    }
  }
}
