import { isIPv4 } from 'node:net';

/**
 * Whether a value is usable as an air conditioner's address.
 *
 * The address ends up in the URL we announce ourselves to, so anything but a
 * bare IPv4 address (a hostname, a port, a path, credentials) could point Homey
 * at another host. Nothing is lost by refusing hostnames: units are recognised
 * by the source IP of their requests, so a hostname never matched one.
 */
export function isUnitAddress(value: unknown): value is string {
  return typeof value === 'string' && isIPv4(value);
}
