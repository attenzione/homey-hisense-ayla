import { describe, expect, test } from 'vitest';

import { isUnitAddress } from '#lib/ip.js';

describe('a unit address', () => {
  test('is a bare IPv4 address', () => {
    expect(isUnitAddress('192.168.1.50')).toBe(true);
    expect(isUnitAddress('10.0.0.5')).toBe(true);
  });

  test.each([
    '',
    ' 192.168.1.50',
    'aircon.local',
    '1.2.3.4/path',
    '1.2.3.4:80',
    'user@1.2.3.4',
    '1.2.3.4#',
    '256.1.1.1',
    '192.168.1',
    '3232235826',
    'fe80::1',
    null,
    undefined,
    3232235826,
  ])('is not %j', (value) => {
    expect(isUnitAddress(value)).toBe(false);
  });
});
