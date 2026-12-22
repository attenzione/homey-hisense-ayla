/**
 * One-shot cloud discovery.
 *
 * Signs in to the Ayla cloud with the vendor-app credentials purely to read
 * each unit's `lanip_key` / `lanip_key_id`. After that the AC can be firewalled
 * off the internet: everything else in this app is local.
 */

import { appCredentials, type TempType } from './app-registry.js';
import { HttpError, requestJson } from './http.js';
import { isUnitAddress } from './ip.js';

const USER_AGENT = 'Dalvik/2.1.0 (Linux; U; Android 9.0; SM-G850F Build/LRX22G)';
const TIMEOUT_MS = 15_000;

export interface DiscoveryCredentials {
  /** App code, e.g. 'hisense-eu'. */
  app: string;
  email: string;
  password: string;
}

export interface DiscoveryOptions {
  /** Only return the device with this exact `product_name`. */
  deviceFilter?: string;
  /** Also fetch the full property list (slow; useful for debugging). */
  includeProperties?: boolean;
  /** Fallback when the cloud does not know the unit's MAC — e.g. Homey's ARP table. */
  resolveMac?: (ip: string) => Promise<string | null>;
}

export interface DiscoveredDevice {
  name: string;
  dsn: string;
  ip: string;
  mac: string;
  model: string;
  swVersion?: string;
  lanipKey: string;
  lanipKeyId: number;
  tempType: TempType;
  app: string;
  /** Seconds the unit keeps our registration alive; drives the keep-alive rate. */
  keepAlive?: number;
  properties?: unknown;
}

export type DiscoveryErrorCode =
  | 'sign_in_rejected'
  | 'sign_in_failed'
  | 'no_devices'
  | 'no_mac'
  | 'no_ip'
  | 'no_filter_match';

/**
 * Carries a stable `code` plus interpolation params so the Homey driver can
 * translate it; the English message doubles as the CLI/fallback text.
 */
export class DiscoveryError extends Error {
  readonly code: DiscoveryErrorCode;

  readonly params: Record<string, string>;

  constructor(
    code: DiscoveryErrorCode,
    message: string,
    options: { cause?: unknown; params?: Record<string, string> } = {},
  ) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'DiscoveryError';
    this.code = code;
    this.params = options.params ?? {};
  }
}

interface SignInResponse {
  access_token: string;
}
interface AylaDevice {
  device: {
    dsn: string;
    product_name: string;
    /** Not guaranteed: the cloud may have no address for a unit. */
    lan_ip?: string | null;
    mac?: string;
    oem_model?: string;
    model?: string;
    sw_version?: string;
  };
}
/** GET /apiv1/dsns/{dsn}/lan.json — see docs.aylanetworks.com "Get LAN data". */
interface LanResponse {
  lanip: {
    lanip_key: string;
    lanip_key_id: number;
    /** Seconds before the unit drops an un-refreshed local_reg record. */
    keep_alive?: number;
    auto_sync?: number;
    status?: string;
  };
}

async function signIn(
  { app, email, password }: DiscoveryCredentials,
  userServer: string,
  appId: string,
  appSecret: string,
): Promise<string> {
  try {
    const response = await requestJson<SignInResponse>(`https://${userServer}/users/sign_in.json`, {
      method: 'POST',
      timeoutMs: TIMEOUT_MS,
      headers: {
        Accept: 'application/json',
        Connection: 'Keep-Alive',
        Authorization: 'none',
        'User-Agent': USER_AGENT,
        Host: userServer,
        'Accept-Encoding': 'gzip',
      },
      body: { user: { email, password, application: { app_id: appId, app_secret: appSecret } } },
    });
    if (!response.access_token) {
      throw new DiscoveryError('sign_in_failed', 'Sign-in response contained no access token.', {
        params: { message: 'no access token' },
      });
    }
    return response.access_token;
  } catch (err) {
    if (err instanceof HttpError && (err.status === 401 || err.status === 404)) {
      throw new DiscoveryError(
        'sign_in_rejected',
        `Sign-in rejected for app code "${app}". Check the email, password and that the app code `
          + 'matches the mobile app the unit was set up with.',
        { cause: err, params: { app } },
      );
    }
    throw err instanceof DiscoveryError ? err : new DiscoveryError(
      'sign_in_failed',
      `Failed to sign in to the Ayla cloud: ${(err as Error).message}`,
      { cause: err, params: { message: (err as Error).message } },
    );
  }
}

/**
 * An authenticated Ayla cloud session.
 *
 * Signing in and enumerating devices are separate steps because they cost very
 * different amounts of time: sign-in is one request and can answer "wrong
 * password" immediately, while enumeration is one request per unit plus a LAN
 * key fetch each. The pairing flow shows a loading view for the second part.
 */
export class AylaCloud {
  readonly app: string;

  readonly #devicesServer: string;

  readonly #tempType: TempType;

  readonly #headers: Record<string, string>;

  private constructor(app: string, devicesServer: string, tempType: TempType, accessToken: string) {
    this.app = app;
    this.#devicesServer = devicesServer;
    this.#tempType = tempType;
    this.#headers = {
      Accept: 'application/json',
      Connection: 'Keep-Alive',
      Authorization: `auth_token ${accessToken}`,
      'User-Agent': USER_AGENT,
      Host: devicesServer,
      'Accept-Encoding': 'gzip',
    };
  }

  /** Validates the credentials and returns a session. They are not retained. */
  static async signIn(credentials: DiscoveryCredentials): Promise<AylaCloud> {
    const {
      appId,
      appSecret,
      userServer,
      devicesServer,
      tempType,
    } = appCredentials(credentials.app);
    const accessToken = await signIn(credentials, userServer, appId, appSecret);
    return new AylaCloud(credentials.app, devicesServer, tempType, accessToken);
  }

  async #get<T>(path: string): Promise<T> {
    return requestJson<T>(
      `https://${this.#devicesServer}${path}`,
      { headers: this.#headers, timeoutMs: TIMEOUT_MS },
    );
  }

  /**
   * Every device on the account that has a usable address, with its LAN key.
   * A unit without one is skipped, so an old or offline unit does not keep the
   * others from being added.
   */
  async devices(options: DiscoveryOptions = {}): Promise<DiscoveredDevice[]> {
    const devices = await this.#get<AylaDevice[]>('/apiv1/devices.json');
    if (!Array.isArray(devices) || devices.length === 0) {
      throw new DiscoveryError('no_devices', 'No devices are configured in this vendor app account.');
    }

    const found: DiscoveredDevice[] = [];
    const withoutAddress: string[] = [];
    for (const entry of devices) {
      const data = entry.device;
      if (options.deviceFilter && options.deviceFilter !== data.product_name) continue;

      const ip = data.lan_ip;
      if (!isUnitAddress(ip)) {
        withoutAddress.push(data.product_name);
        continue;
      }

      const { lanip } = await this.#get<LanResponse>(`/apiv1/dsns/${data.dsn}/lan.json`);

      let mac = data.mac ?? null;
      if (!mac && options.resolveMac) {
        // Some accounts omit the MAC; fall back to a local ARP lookup.
        mac = await options.resolveMac(ip).catch(() => null);
        if (mac === '00:00:00:00:00:00') mac = null;
      }
      if (!mac) {
        throw new DiscoveryError(
          'no_mac',
          `The cloud did not report a MAC address for "${data.product_name}" (${ip}) and `
            + 'it could not be resolved locally. Make sure the unit is powered on and on the same '
            + 'network.',
          { params: { name: data.product_name, ip } },
        );
      }

      found.push({
        name: data.product_name,
        dsn: data.dsn,
        ip,
        mac: mac.replace(/:/g, '').toLowerCase(),
        model: data.oem_model ?? data.model ?? '',
        swVersion: data.sw_version,
        lanipKey: lanip.lanip_key,
        lanipKeyId: lanip.lanip_key_id,
        keepAlive: lanip.keep_alive,
        tempType: this.#tempType,
        app: this.app,
        ...(options.includeProperties
          ? { properties: await this.#get(`/apiv1/dsns/${data.dsn}/properties.json`) }
          : {}),
      });
    }

    if (found.length === 0 && withoutAddress.length > 0) {
      const name = withoutAddress.join(', ');
      throw new DiscoveryError(
        'no_ip',
        `The cloud did not report a valid IP address for ${name}. Make sure the unit is powered on `
          + 'and connected to your network, then try again.',
        { params: { name } },
      );
    }
    if (found.length === 0) {
      throw new DiscoveryError(
        'no_filter_match',
        `No device matched the name filter "${options.deviceFilter}".`,
        { params: { filter: options.deviceFilter ?? '' } },
      );
    }
    return found;
  }
}

/** Sign in and enumerate in one call, for the CLI and one-shot use. */
export async function discover(
  credentials: DiscoveryCredentials,
  options: DiscoveryOptions = {},
): Promise<DiscoveredDevice[]> {
  const cloud = await AylaCloud.signIn(credentials);
  return cloud.devices(options);
}
