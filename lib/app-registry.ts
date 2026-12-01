/*
 * Maps a mobile-app code to the Ayla application id/secret and the regional
 * Ayla servers used for cloud discovery.
 */

export const AYLA_USER_SERVERS: Record<string, string> = {
  us: 'user-field.aylanetworks.com',
  eu: 'user-field-eu.aylanetworks.com',
  cn: 'user-field.ayla.com.cn',
};

export const AYLA_DEVICES_SERVERS: Record<string, string> = {
  us: 'ads-field.aylanetworks.com',
  eu: 'ads-eu.aylanetworks.com',
  cn: 'ads-field.ayla.com.cn',
};

// Raw secret bytes, later base64url-encoded (unpadded) to build the Ayla
// app_secret. The wire vectors pin every one of them, so a transcription slip
// cannot pass unnoticed.
export const SECRET_MAP: Record<string, string> = {
  'oem-us': '1d67415054d1a9ece2a20119c00358136afcb591',
  'mid-us': 'de4378be0c71380b99b45a933efccc9a6798f814',
  'tornado-us': '874ff22e263b58fbf64cfd5271270f09360cfd29',
  'wwh-us': '28cb3977c5c9b7ab7b2a6b3854215962aacfd085',
  'winia-us': 'eb5fceb2c6ff60a9faa8721c0b48f8e237a755ec',
  'york-us': 'c6417f4879563cb2a2de3c1f7b63a90d749f79ef',
  'beko-eu': 'a9430adbf72b01e2580a65850689aa885a502b073e7e737bd31f0591268c818426e131ef3d73222aa4',
  'oem-eu': '611e7af5c40f187ee5ebb19fe4f52642fe2388cb3e064f2c79c106639d994ac278aceb8293e50d8964',
  'mid-eu': '0524e6ec57a3d142a084ab2af00480ceaee560c43e77f8c4f358f63cd2d2491421d098edf2abaec603',
  haxxair: 'd8af892d2d00ab4993836aab9a6358ac5e90663b',
  'fglair-cn': 'cdece0ed8eb462902fcb71cfc31bd62e77783a1e',
  'fglair-eu': '82915b541468889f04dd0589f904542cb2f78f75',
  'fglair-us': '55bf0c40bfe5162610ec32a3374782157ce72991',
  'field-us': 'c86208face38f8f181a5818f58b480c0dcf50a79',
  'huihe-us': 'a2bc5a33bc68fa372e60bcef30a370a1f0aff4d4',
  'denali-us': 'f127b04b20db5ad8343beb02a2ee0038da95fd93',
  'hisense-eu': 'c0ed4b2cff2b58faf67087aabc5688fb49b4cfad',
  'hisense-us': '7804dfef36088e060a97fced346dd8c7a33dce9f',
  'hismart-eu': '3007e90461a665c41c082b220d8477918fa82998',
  'hismart-us': 'd62b1fb062091947878caa6bd0f879f59333af70',
};

export const SECRET_ID_MAP: Record<string, string> = {
  haxxair: 'HAXXAIR',
  'field-us': 'pactera-field-f624d97f-us',
  'fglair-cn': 'FGLairField-cn',
  'fglair-eu': 'FGLair-eu',
  'fglair-us': 'CJIOSP',
  'huihe-us': 'huihe-d70b5148-field-us',
  'denali-us': 'DenaliAire',
  'hisense-eu': 'Hisense',
  'hisense-us': 'APP1',
  'hismart-eu': 'Hismart',
  'hismart-us': 'App1',
};

export const SECRET_ID_EXTRA_MAP: Record<string, string> = {
  'denali-us': 'iA',
  'hisense-eu': 'mw',
  'hisense-us': 'pg',
  'hismart-eu': 'fA',
  'hismart-us': 'Lg',
};

// Most ACs report Fahrenheit in their API. These do not:
export const CELSIUS_BASED_APPS = new Set(['fglair-eu', 'hisense-eu', 'hismart-eu', 'hismart-us']);

// Human readable names, as each vendor app presents itself.
export const APP_NAMES: Record<string, string> = {
  'beko-eu': 'Beko',
  'denali-us': 'Denali Aire',
  'field-us': 'HiSmart Air',
  'fglair-cn': 'FGLair China',
  'fglair-eu': 'FGLair',
  'fglair-us': 'FGLair US',
  haxxair: 'HAXXAIR WIFI REMOTE',
  'hisense-eu': 'HiSmart Life',
  'hisense-us': 'HiSmart Home',
  'hismart-eu': 'Smart-Living',
  'hismart-us': 'AI-Home',
  'huihe-us': 'SunHome',
  'mid-eu': 'WiFi AC',
  'mid-us': 'Smiling Air',
  'oem-eu': 'Hi-Smart AC',
  'oem-us': 'Hisense (OEM US)',
  'tornado-us': 'Tornado WiFi',
  'winia-us': 'Winia Air Conditioner HomeSmart',
  'wwh-us': 'Westinghouse',
  'york-us': 'YORK Smart',
};

export type TempType = 'C' | 'F';

export interface AppCredentials {
  appId: string;
  appSecret: string;
  region: string;
  userServer: string;
  devicesServer: string;
  tempType: TempType;
}

export function secretBytes(app: string): Buffer {
  const hex = SECRET_MAP[app];
  if (!hex) throw new Error(`Unknown app code "${app}".`);
  return Buffer.from(hex, 'hex');
}

/** Build the Ayla credentials for an app code. */
export function appCredentials(app: string): AppCredentials {
  const appPrefix = SECRET_ID_MAP[app] ?? `a-Hisense-${app}-field`;
  const extra = SECRET_ID_EXTRA_MAP[app];
  const appId = extra ? [appPrefix, extra, 'id'].join('-') : [appPrefix, 'id'].join('-');

  const secret = secretBytes(app).toString('base64')
    .replace(/=+$/, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  const appSecret = [appPrefix, secret].join('-');

  // Region is the app-code suffix, falling back to US.
  let region = app.slice(-2);
  if (!AYLA_USER_SERVERS[region]) region = 'us';

  return {
    appId,
    appSecret,
    region,
    userServer: AYLA_USER_SERVERS[region]!,
    devicesServer: AYLA_DEVICES_SERVERS[region]!,
    tempType: CELSIUS_BASED_APPS.has(app) ? 'C' : 'F',
  };
}

export interface AppListEntry {
  id: string;
  label: string;
  tempType: TempType;
}

/** Sorted by label — used to build the pairing dropdown. */
export function appList(): AppListEntry[] {
  return Object.keys(SECRET_MAP)
    .map((id): AppListEntry => ({
      id,
      label: `${APP_NAMES[id] ?? id} (${id})`,
      tempType: CELSIUS_BASED_APPS.has(id) ? 'C' : 'F',
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
}
