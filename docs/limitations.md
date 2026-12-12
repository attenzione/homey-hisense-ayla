# Known issues and limitations

What the app cannot do, what the units get in the way of, and what has not been tried on real
hardware yet.

## Known issues

- **Quiet and Sleep cancel each other when set from Homey.** The unit switches
  one off when the other is set over the LAN protocol; the vendor app hits the
  same wall. The remote can combine them: set sleep in Homey, then press Quiet on
  the remote, and Homey keeps showing both. Details and the fixes that were tried
  and ruled out are in [sleep-mode.md](sleep-mode.md).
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

## Not yet tested on hardware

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

## Deliberate omissions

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
