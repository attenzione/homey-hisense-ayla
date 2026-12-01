import Homey from 'homey';

import { AylaController } from '#lib/controller.js';
import { DEFAULT_PORT } from '#lib/lan.js';

const SETTING_PORT = 'callbackPort';
const SETTING_LOCAL_IP = 'localIp';

/**
 * Owns the single LAN endpoint every paired unit talks to.
 *
 * The air conditioners connect *to* Homey, so the app has to run an HTTP server
 * and tell each unit where to find it. Devices attach themselves to the shared
 * controller as they initialise.
 */
export default class HisenseAylaApp extends Homey.App {

  controller!: AylaController;

  override async onInit(): Promise<void> {
    const port = this.#port();
    const localIp = await this.#localIp();

    this.controller = new AylaController({
      port,
      localIp,
      logger: { log: (...args) => this.log(...args), error: (...args) => this.error(...args) },
    });

    try {
      await this.controller.start();
      this.log(`LAN endpoint listening on ${localIp}:${port}`);
    } catch (err) {
      // A clashing port must not take the whole app down: devices still load
      // and the user can pick another port in the app settings.
      this.error(`Could not start the LAN endpoint: ${(err as Error).message}`);
    }

    // Saving the settings page writes both keys back to back; coalesce them so
    // the endpoint restarts once, not twice.
    let pending: ReturnType<typeof setTimeout> | null = null;
    this.homey.settings.on('set', (key: string) => {
      if (key !== SETTING_PORT && key !== SETTING_LOCAL_IP) return;
      if (pending) this.homey.clearTimeout(pending);
      pending = this.homey.setTimeout(() => {
        pending = null;
        void this.#applySettings();
      }, 250);
    });
  }

  override async onUninit(): Promise<void> {
    await this.controller?.stop();
  }

  #port(): number {
    const configured = Number(this.homey.settings.get(SETTING_PORT));
    return Number.isInteger(configured) && configured > 0 && configured < 65536
      ? configured
      : DEFAULT_PORT;
  }

  /**
   * Homey's address on the LAN. `getLocalAddress()` returns `ip:port`; the port
   * is Homey's own web server and irrelevant here. A manual override covers
   * multi-interface and VLAN setups where Homey picks the wrong side.
   */
  async #localIp(): Promise<string> {
    const override = String(this.homey.settings.get(SETTING_LOCAL_IP) ?? '').trim();
    if (override) return override;
    const address = await this.homey.cloud.getLocalAddress();
    return String(address).split(':')[0] ?? '';
  }

  async #applySettings(): Promise<void> {
    try {
      const port = this.#port();
      const localIp = await this.#localIp();
      await this.controller.reconfigure({ port, localIp });
      this.log(`LAN endpoint reconfigured to ${localIp}:${port}`);
    } catch (err) {
      this.error(`Could not apply the new settings: ${(err as Error).message}`);
    }
  }

}
