# Hisense / Ayla Air Conditioner for Homey

Control HiSense air conditioners with **AEH-W4B1** or **AEH-W4E1** WiFi modules —
plus Fujitsu FGLair units and other Ayla-based rebrands — entirely over your
local network from Homey Pro or a Homey Self-Hosted Server.

The app speaks the reverse-engineered **Ayla Networks LAN protocol**. After a
one-time cloud sign-in to read each unit's local key, the air conditioner never
has to reach the internet again.

Works with units sold as Hisense, Beko, Westinghouse, Winia, Tornado, York,
Denali, Fujitsu and others. **Not** affiliated with any of them.

> The AEH-W4A1 module uses a different protocol and is not supported. Neither
> are ConnectLife app devices.

Developed and hardware-tested against two Hisense indoor units — a DJ15YD00G and
a DJ25VE0BG on a 2AMW35U4RRA multi-split outdoor unit — both fitted with AEH-W4E1
modules. Everything else rests on the protocol tables and the simulator, so
reports from other models are welcome.

## How it works

The protocol inverts the usual roles: the air conditioner is the client.

```text
Homey                                        Air conditioner
  │  POST/PUT http://<ac>/local_reg.json           │
  │  {"ip": <homey>, "port": 8123, ...}  ─────────▶│   every ~10 s
  │                                                │
  │◀───────── POST /local_lan/key_exchange.json ───│   negotiate session
  │◀───────── GET  /local_lan/commands.json    ────│   collect queued commands
  │◀───────── POST /local_lan/property/…       ────│   push state changes
```

Because of that, **the unit must be able to reach Homey over plain HTTP** on the
configured callback port. On a flat home network this just works; across VLANs
you need a firewall rule allowing AC → Homey on that port.

Devices are matched by **source IP**, so give each unit a static address or a
DHCP reservation.

## Setup

1. Set the unit up in its own mobile app first and connect it to your network.
2. In Homey: **Add device → Hisense Air Conditioner (LAN) → Air Conditioner**.
3. Choose one of:
   - **Find my units automatically** — pick the mobile app you used, then sign
     in on Homey's standard login screen. Sign-in is checked immediately; the
     per-unit key fetch runs behind a loading screen. The credentials are used
     once and never stored.
   - **Enter the LAN key myself** — if you already know `lanip_key` and
     `lanip_key_id`.

App-level **Settings** carry the callback port (default 8123) and an optional
manual IP for Homey, needed when Homey has several network interfaces.

If a unit stops responding with a key error, use **Repair** on the device and
sign in again: the Ayla cloud occasionally rotates the LAN key. Repair already
knows which app the unit belongs to, so it only asks for the credentials.

### Supported app codes

`beko-eu`, `denali-us`, `field-us`, `fglair-cn`, `fglair-eu`, `fglair-us`,
`haxxair`, `hisense-eu`, `hisense-us`, `hismart-eu`, `hismart-us`, `huihe-us`,
`mid-eu`, `mid-us`, `oem-eu`, `oem-us`, `tornado-us`, `winia-us`, `wwh-us`,
`york-us`.

## What you get

| Capability                        | Property                                             | Notes                                                                  |
| --------------------------------- | ---------------------------------------------------- | ---------------------------------------------------------------------- |
| On/off                            | `t_power`                                            |                                                                        |
| Mode                              | `t_work_mode`                                        | Standard `thermostat_mode`, widened to off, auto, cool, heat, dry, fan |
| Target temperature                | `t_temp`                                             | Always shown in °C; converted for Fahrenheit units                     |
| Measured temperature              | `f_temp_in`                                          |                                                                        |
| Humidity                          | `f_humidity`                                         | If the unit reports it                                                 |
| Fan speed                         | `t_fan_speed`                                        | Standard `fan_mode` (auto/manual) + `fan_speed` slider                 |
| Swing                             | `t_fan_power`, `t_fan_leftright`                     | Swing button + standard `swing_mode` (vertical, horizontal, both)      |
| Louvre angle                      | `t_swing_angle`                                      | sweep, auto, angle 1–6                                                 |
| Turbo                             | `t_temp_heatcold`                                    | Button                                                                 |
| Quiet, Eco, 8 °C heating, Display | `t_fan_mute`, `t_eco`, `t_temp_eight`, `t_backlight` |                                                                        |
| Sleep mode                        | `t_sleep`                                            | Off, or one of four profiles — see below                               |
| Filter alarm                      | `f_filterclean`                                      |                                                                        |
| Fault alarm                       | `f_e_*`                                              | Plus a Flow trigger carrying the fault name                            |

Mode uses Homey's own `thermostat_mode` capability, widened through
`capabilitiesOptions` with the two modes a plain thermostat lacks — dry and
fan-only — so the native climate UI and third-party integrations work as usual.
The app also ships its own mode and fan Flow cards, because the auto-generated
`thermostat_mode` cards only offer the four stock values.

Wherever Homey has a standard capability for a control, the app uses it, so
integrations that only understand standard ids can read and drive it. Louvre
angle and the sleep profiles have no standard equivalent. Quiet, eco, display
and 8 °C heating could only become `onoff.*` sub-capabilities, which lose their
own icon on the device tile and get no Flow cards, so they stay custom. Swing
and turbo have standard capabilities (`oscillating`, `power_boost`), but those
default to toggles, and as tile buttons they show no icon, which an app cannot
add. Power is the tile's one toggle and every other switch a button with its own
icon, so swing and turbo are custom too, with their own Flow cards. As of version 0.9.0, Homey's Matter Bridge exposes the unit as a room
air conditioner with mode, target and measured temperature, and humidity. It
doesn't bridge any of the other controls, standard or custom.

Flow cards cover mode/fan changes and faults as triggers, mode/fan/fault and
whether turbo or swing is on as conditions, and mode, fan speed, louvre angle,
sleep, swing, turbo and a state refresh as actions.

Units that report a packed `t_control_value` register are driven through it
automatically — several models only respond that way.

Sleep is the one control with real depth to it: four overnight temperature
curves, a per-device setting for units whose remote only has a single Sleep
button, and a firmware quirk that makes Quiet and Sleep cancel each other. All
of it, including what was ruled out, is in [docs/sleep-mode.md](docs/sleep-mode.md).

Known issues, the parts not yet tested on hardware, and what the app leaves out on
purpose are in [docs/limitations.md](docs/limitations.md).

## Development

TypeScript, native ESM, no runtime dependencies. pnpm is the package manager;
its version is pinned in `packageManager`, so Corepack picks the right one up on
its own. Vitest runs the tests straight from the sources, so there is no build
step in front of `pnpm test`.

```bash
pnpm install
pnpm test             # vitest: parity + end-to-end tests
pnpm run test:watch
pnpm run typecheck    # tsc over app, lib, drivers and tests
pnpm run format       # dprint fmt: formats TypeScript, JSON, Markdown and YAML in place
pnpm run format:check # dprint check: reports unformatted files, changes nothing (CI runs it)
pnpm run build        # tsc into .homeybuild/
homey app validate --level publish
homey app run
```

### Testing without an air conditioner

`lib/simulator.ts` implements the other half of the protocol — registration, key
exchange, command polling and datapoint pushes — so the whole stack can run with
no hardware present.

`test/e2e.test.ts` drives the whole stack against that simulator, so pairing,
commands, echoes, status polls, packed-register units and re-keying after a
restart are all covered offline.

### Protocol parity

`test/fixtures/wire-vectors.json` holds a captured set of known-good protocol
outputs; `test/parity.test.ts` asserts this implementation reproduces them byte
for byte — key derivation, the chained AES-CBC stream, signatures,
zero padding, the control-value bit fields, the Ayla app credentials, the
property tables and the command payloads. A disagreement there means the two
implementations differ about bytes on the wire, which is the one failure a real
air conditioner answers with silence.

### Artwork

The six store PNGs are committed at the exact sizes Homey checks. Both tile sets
are framed out of one master image, `assets/source/app-tile.png`, so they can be
re-rendered from a single source rather than edited by hand.

All artwork must be original. Manufacturer logos and app icons belong to their
owners, and this app is not affiliated with any of them.

## Credits and licence

Ported from [cvladan/hassio-hacs-hisense-aircon](https://github.com/cvladan/hassio-hacs-hisense-aircon),
itself a fork of [deiger/AirCon](https://github.com/deiger/AirCon). Both are
GPL-3.0, and so is this app — see [LICENSE](LICENSE).

Not affiliated with Hisense, Ayla Networks, Fujitsu, their subsidiaries or
resellers.
