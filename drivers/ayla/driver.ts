import Homey from 'homey';

import { appCredentials, appList } from '#lib/app-registry.js';
import { AylaCloud, type DiscoveredDevice, DiscoveryError } from '#lib/discovery.js';
import { isUnitAddress } from '#lib/ip.js';
import { familyForModel } from '#lib/properties.js';
import type AylaDevice from './device.js';

interface PairDevice {
  name: string;
  data: { id: string };
  store: {
    lanipKey: string;
    lanipKeyId: number;
    model: string;
    appCode: string;
    dsn?: string;
    keepAlive?: number;
  };
  settings: {
    ip: string;
    port: number;
    temp_type: 'C' | 'F';
    model: string;
    mac: string;
    dsn: string;
    app_code: string;
    lanip_key_id: string;
  };
}

interface ManualEntry {
  name: string;
  app: string;
  ip: string;
  mac: string;
  lanipKey: string;
  lanipKeyId: string | number;
  model: string;
  tempType: 'C' | 'F';
}

function toPairDevice(device: DiscoveredDevice): PairDevice {
  return {
    name: device.name,
    data: { id: device.mac },
    store: {
      lanipKey: device.lanipKey,
      lanipKeyId: device.lanipKeyId,
      model: device.model,
      appCode: device.app,
      dsn: device.dsn,
      keepAlive: device.keepAlive,
    },
    settings: {
      ip: device.ip,
      port: 80,
      temp_type: device.tempType,
      model: device.model || 'unknown',
      mac: device.mac,
      dsn: device.dsn ?? '',
      app_code: device.app,
      lanip_key_id: String(device.lanipKeyId),
    },
  };
}

export default class AylaDriver extends Homey.Driver {
  override async onInit(): Promise<void> {
    this.#registerFlowCards();
  }

  #registerFlowCards(): void {
    const flow = this.homey.flow;

    // Triggers carrying an argument only fire for the matching value.
    flow.getDeviceTriggerCard('work_mode_changed')
      .registerRunListener(async (args: { mode: string }, state: { mode: string }) => (
        args.mode === state.mode
      ));
    flow.getDeviceTriggerCard('fan_speed_changed')
      .registerRunListener(async (args: { speed: string }, state: { speed: string }) => (
        args.speed === state.speed
      ));

    flow.getConditionCard('work_mode_is')
      .registerRunListener(async ({ device, mode }: { device: AylaDevice; mode: string }) => (
        device.currentModeId() === mode
      ));
    flow.getConditionCard('fan_speed_is')
      .registerRunListener(async ({ device, speed }: { device: AylaDevice; speed: string }) => (
        device.currentFanSpeedId() === speed
      ));
    flow.getConditionCard('has_fault')
      .registerRunListener(async ({ device }: { device: AylaDevice }) => device.hasAnyFault());
    flow.getConditionCard('turbo_is_on')
      .registerRunListener(async ({ device }: { device: AylaDevice }) => (
        device.getCapabilityValue('ayla_turbo') === true
      ));
    flow.getConditionCard('swing_is_on')
      .registerRunListener(async ({ device }: { device: AylaDevice }) => (
        device.getCapabilityValue('ayla_swing') === true
      ));

    flow.getActionCard('set_work_mode')
      .registerRunListener(async ({ device, mode }: { device: AylaDevice; mode: string }) => (
        device.setWorkMode(mode)
      ));
    flow.getActionCard('set_fan_speed')
      .registerRunListener(async ({ device, speed }: { device: AylaDevice; speed: string }) => (
        device.setFanSpeed(speed)
      ));
    flow.getActionCard('set_swing_angle')
      .registerRunListener(async ({ device, angle }: { device: AylaDevice; angle: string }) => (
        device.setEnumCapability('ayla_swing_angle', angle)
      ));
    flow.getActionCard('set_sleep')
      .registerRunListener(async ({ device, sleep }: { device: AylaDevice; sleep: string }) => (
        device.setSleep(sleep)
      ));
    flow.getActionCard('set_swing')
      .registerRunListener(async ({ device, swing }: {
        device: AylaDevice;
        swing: 'off' | 'vertical' | 'horizontal' | 'both';
      }) => device.setSwing(swing));
    flow.getActionCard('set_turbo')
      .registerRunListener(async ({ device, state }: { device: AylaDevice; state: 'on' | 'off' }) => (
        device.setTurbo(state === 'on')
      ));
    flow.getActionCard('refresh_state')
      .registerRunListener(async ({ device }: { device: AylaDevice }) => device.refreshState());
  }

  /** Best-effort MAC lookup for accounts where the cloud omits it. */
  #resolveMac = async (ip: string): Promise<string | null> => {
    try {
      return await this.homey.arp.getMAC(ip);
    } catch {
      return null;
    }
  };

  /**
   * Two routes in: cloud discovery, or a hand-typed LAN key.
   *
   * The cloud route picks the app code on our own view, hands over to Homey's
   * `login_credentials` view for the password, and then does the slow part —
   * one request per unit plus a LAN key fetch each — behind the `loading` view.
   * Splitting it that way means a wrong password is reported instantly instead
   * of after a full enumeration.
   */
  override async onPair(session: Homey.Driver.PairSession): Promise<void> {
    let pending: PairDevice[] = [];
    let cloud: AylaCloud | null = null;
    let app = 'hisense-eu';
    let filter = '';
    // The loading view has no way to report a failure, so the message is handed
    // to the view we bounce back to.
    let lastError: string | null = null;

    // The pairing views report their own boot path and failures here; without
    // it a broken view is indistinguishable from a working one.
    session.setHandler('view_log', async (message: string) => {
      this.log('[pair view]', message);
      return true;
    });

    session.setHandler('list_apps', async () => appList());

    session.setHandler('last_error', async () => {
      const message = lastError;
      lastError = null;
      return message;
    });

    session.setHandler('set_app', async (input: { app: string; filter?: string }) => {
      // Throws for an unknown code, which the view surfaces to the user.
      appCredentials(input.app);
      app = input.app;
      filter = input.filter?.trim() ?? '';
      return true;
    });

    session.setHandler('login', async ({ username, password }: {
      username: string;
      password: string;
    }) => {
      cloud = await this.#signIn(app, username, password);
      return true;
    });

    session.setHandler('showView', async (viewId: string) => {
      if (viewId !== 'loading') return;
      try {
        if (!cloud) throw new Error(this.homey.__('pair.missing_credentials'));
        pending = (await this.#enumerate(cloud, filter)).map(toPairDevice);
        await session.nextView();
      } catch (err) {
        // The loading template has no back button; return to the account view,
        // which picks the message up and shows it.
        lastError = (err as Error).message;
        await session.showView('cloud_app');
      }
    });

    session.setHandler('manual_device', async (input: ManualEntry) => {
      pending = [toPairDevice(this.#fromManual(input))];
      return pending.length;
    });

    session.setHandler('list_devices', async () => pending);
  }

  /**
   * Repair re-runs discovery for an already paired unit. Units occasionally get
   * a new LAN key from the cloud, which shows up as a rejected key exchange.
   * The app code is already known, so this only asks for the credentials again.
   */
  override async onRepair(session: Homey.Driver.PairSession, device: Homey.Device): Promise<void> {
    session.setHandler('login', async ({ username, password }: {
      username: string;
      password: string;
    }) => {
      const store = device.getStore() as { appCode?: string };
      const cloud = await this.#signIn(store.appCode ?? 'hisense-eu', username, password);
      const found = await this.#enumerate(cloud);
      const mac = (device.getData() as { id: string }).id;
      const match = found.find((entry) => entry.mac === mac);
      if (!match) {
        throw new Error(this.homey.__('pair.not_in_account'));
      }

      await device.setStoreValue('lanipKey', match.lanipKey);
      await device.setStoreValue('lanipKeyId', match.lanipKeyId);
      if (match.keepAlive !== undefined) await device.setStoreValue('keepAlive', match.keepAlive);
      await device.setSettings({
        ip: match.ip,
        lanip_key_id: String(match.lanipKeyId),
      });
      return true;
    });
  }

  /** Step one: prove the credentials work. Fast, and the usual failure point. */
  async #signIn(app: string, email: string, password: string): Promise<AylaCloud> {
    if (!app || !email || !password) {
      throw new Error(this.homey.__('pair.missing_credentials'));
    }
    try {
      return await AylaCloud.signIn({ app, email, password });
    } catch (err) {
      this.error('Sign-in failed:', err);
      throw err instanceof DiscoveryError ? new Error(this.#discoveryMessage(err)) : err;
    }
  }

  /** DiscoveryError carries a code; show it in the user's language when we can. */
  #discoveryMessage(err: DiscoveryError): string {
    const key = `pair.discovery.${err.code}`;
    const translated = this.homey.__(key, err.params);
    return translated && translated !== key ? translated : err.message;
  }

  /** Step two: the slow enumeration, run behind the loading view. */
  async #enumerate(cloud: AylaCloud, filter?: string): Promise<DiscoveredDevice[]> {
    try {
      const found = await cloud.devices({
        deviceFilter: filter?.trim() || undefined,
        resolveMac: this.#resolveMac,
      });
      const supported = found.filter((entry) => familyForModel(entry.model) !== 'humidifier');
      if (supported.length === 0) {
        throw new Error(this.homey.__('pair.only_humidifiers'));
      }
      return supported;
    } catch (err) {
      this.error('Discovery failed:', err);
      throw err instanceof DiscoveryError ? new Error(this.#discoveryMessage(err)) : err;
    }
  }

  #fromManual(input: ManualEntry): DiscoveredDevice {
    const mac = String(input.mac ?? '').replace(/[^0-9a-fA-F]/g, '').toLowerCase();
    if (mac.length !== 12) throw new Error(this.homey.__('pair.bad_mac'));
    const ip = String(input.ip ?? '').trim();
    if (!isUnitAddress(ip)) throw new Error(this.homey.__('pair.bad_ip'));
    if (!input.lanipKey?.trim()) throw new Error(this.homey.__('pair.bad_key'));
    const lanipKeyId = Number(input.lanipKeyId);
    if (!Number.isInteger(lanipKeyId)) throw new Error(this.homey.__('pair.bad_key_id'));

    // Validates the app code, and gives us a sane temperature-unit default.
    const credentials = appCredentials(input.app);

    return {
      name: input.name?.trim() || 'Air Conditioner',
      dsn: '',
      ip,
      mac,
      model: input.model?.trim() || 'AEH-W4E1',
      lanipKey: input.lanipKey.trim(),
      lanipKeyId,
      tempType: input.tempType ?? credentials.tempType,
      app: input.app,
    };
  }
}
