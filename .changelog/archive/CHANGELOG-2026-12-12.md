# Changelog

Notable changes to this app, newest first. Version numbers follow `version` in `app.json`.

## 0.1.0 - Unreleased

First version: local control of Hisense air conditioners with AEH-W4B1 or AEH-W4E1
WiFi modules, and other units built on the Ayla platform, from Homey Pro or a Homey
Self-Hosted Server running Homey 12.11.0 or later.

### Added

- **Local control over the Ayla LAN protocol.** The app runs an HTTP endpoint
  (callback port 8123 by default) that each unit registers with, opens an
  encrypted session on, and polls for queued commands. After pairing, the unit
  needs no internet access. Units are matched by source IP, so each needs a
  fixed address or DHCP reservation.
- **Two ways to pair.** Cloud discovery signs in once with the vendor-app
  account to read each unit's `lanip_key` and `lanip_key_id`, and does not store
  the password. Manual entry takes the key directly. Discovery supports 20 vendor
  app codes (Hisense, HiSmart, Beko, FGLair, York, Tornado, Winia and others; the
  full list is in the README).
- **Repair for rotated keys.** When the Ayla cloud rotates a unit's LAN key,
  Repair asks for the account password again and fetches the new key. It already
  knows which app the unit belongs to.
- **Climate controls on standard capabilities.** On/off, mode (`thermostat_mode`
  widened with dry and fan-only), target temperature (16-30 °C), measured
  temperature and humidity, fan (`fan_mode` and `fan_speed`), swing
  (`oscillating` and `swing_mode`) and turbo (`power_boost`). Integrations that
  only understand standard capability ids can read and drive them. Swing and
  turbo sit on the device tile's button row instead of Homey's collapsed list.
- **Custom controls where Homey has no standard capability.** Louvre angle,
  Quiet, Eco, Display, 8 °C heating and Sleep, plus filter-clean and fault alarms.
- **Sleep mode in three shapes, chosen per device.** Four profiles (General,
  Elderly, Young, Children), a single on/off button, or none, to match the unit's
  remote. The profiles and their quirks are in [docs/sleep-mode.md](docs/sleep-mode.md).
- **"Controls this unit has" device settings.** Units do not report which
  features they have, so each control can be switched off, and it then
  disappears from the device instead of silently doing nothing. Switching off
  Automatic mode also removes it from the mode picker.
- **Packed-register units.** Units that report `t_control_value` are driven
  through that register automatically. A write marks only the field it changes,
  so other settings running on the unit are kept.
- **Fahrenheit units.** A device setting converts for units that work in
  Fahrenheit internally; Homey always shows Celsius.
- **Flow cards.** Triggers: mode changed, fan speed changed, fault detected
  (with the fault name), fault cleared. Conditions: mode is, fan speed is, has a
  fault. Actions: set mode, set fan speed, set louvre angle, set sleep, set
  swing, refresh all values. The mode and fan cards offer every value the unit
  has; Homey's own `thermostat_mode` cards offer only the four stock modes.
- **App settings page.** Callback port, and an optional manual Homey IP for
  setups with several network interfaces or VLANs. A change applies immediately.
- **Fujitsu FGL and FGLB families.** Separate property tables, chosen from the
  model the unit reports. Ayla humidifiers are recognised and shown as
  unavailable with an explanation.
- **Offline tests and CI.** A protocol simulator (`lib/simulator.ts`) lets
  `test/e2e.test.ts` cover pairing, commands, status polls, packed-register units
  and re-keying after a restart without hardware. `test/parity.test.ts` checks
  key derivation, encryption, signatures, the register bit layout, property
  tables and command payloads byte for byte against captured vectors in
  `test/fixtures/wire-vectors.json`. GitHub Actions runs the dprint format
  check, lint, build, typecheck, tests and `homey app validate --level publish`
  on every push and pull request.

### Known issues

- **Quiet and Sleep cancel each other when set from Homey.** The unit switches
  one off when the other is set over the LAN protocol; the vendor app hits the
  same wall. The remote can combine them: set sleep in Homey, then press Quiet on
  the remote, and Homey keeps showing both. Details and the fixes that were tried
  and ruled out are in [docs/sleep-mode.md](docs/sleep-mode.md).
- **The unit overrides fan speed during sleep.** Entering a sleep profile drives
  the fan to its lowest speed, and turbo ends sleep. Both come from the unit, so
  a Flow that sets fan speed around sleep is overruled.
- **Some controls do nothing on the tested units.** On the AEH-W4E1 test
  hardware, louvre angle, Display and 8 °C heating are ignored over the LAN
  protocol, and Automatic mode falls back to Cool (the remote's own Smart button
  does the same). These are unit limitations; switch the controls off under
  "Controls this unit has".
- **Matter Bridge exposes only part of the unit.** Homey's Matter Bridge (0.9.0)
  presents it as a room air conditioner with mode, target and measured
  temperature, and humidity. Fan, swing, turbo and the custom controls are not
  bridged, and the dry and fan-only modes do not reach Matter.
- **Energy use is an estimate.** Homey's energy view uses a fixed approximation
  (1200 W on, 2 W off), not a measurement.
- **Dropdown settings show "-" in the Homey app.** Seen on a Homey Self-Hosted
  Server for other apps' devices too. The stored value is correct and takes
  effect.

### Not yet tested on hardware

Developed against two Hisense indoor units (DJ15YD00G and DJ25VE0BG on a
2AMW35U4RRA multi-split outdoor unit), both with AEH-W4E1 modules. Pairing via
cloud discovery, the encrypted session, power, mode, the packed register, sleep,
quiet and capability pruning work on that hardware. These parts rest on the
simulator and the protocol tables only:

- Flow cards, including the fault triggers
- Repair
- Changing the callback port while units are paired
- Manual LAN key pairing
- Fahrenheit units
- AEH-W4B1 modules, Fujitsu FGL and FGLB units, and the other brands

### Deliberate omissions

- **AEH-W4A1 modules and ConnectLife devices.** They use a different protocol.
- **Ayla humidifiers.** Recognised, not controlled.
- **Automatic feature detection.** A unit's property report leaves out controls
  that work, so a missing property is no evidence of a missing feature. The
  "Controls this unit has" settings replace detection.
- **MAC-based discovery.** The modules use locally administered MAC addresses
  with no vendor prefix, so Homey's `mac` discovery strategy cannot recognise
  them.
- **`onoff.*` sub-capabilities for Quiet, Eco, Display and 8 °C heating.**
  Sub-capabilities get no Flow cards and no icon of their own on the tile, so
  these stay custom capabilities.
- **Sleep profiles as thermostat modes.** Integrations would read them as HVAC
  modes, so sleep stays a separate capability.
