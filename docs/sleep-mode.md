# Sleep mode

How `t_sleep` behaves on the Hisense AC family, including the one behaviour that
gets reported as a bug and is not one.

## The four profiles

`t_sleep` is an enum: `STOP`, `ONE`, `TWO`, `THREE`, `FOUR`. The unit accepts,
stores and echoes all five values, and Hisense's own HiSmart Life app exposes the
four profiles under demographic names. Each is a different overnight temperature
curve, relative to your setpoint:

| Wire    | Homey label | HiSmart Life name        | What the unit does overnight                                                                            |
| ------- | ----------- | ------------------------ | ------------------------------------------------------------------------------------------------------- |
| `STOP`  | Off         | —                        | No curve.                                                                                               |
| `ONE`   | General     | General sleep mode       | +1 °C after the first hour, +1 °C more after the second, then holds for six hours and switches off.     |
| `TWO`   | Elderly     | Sleep mode for the elder | The same two rises, then −1 °C after five hours, so the room does not become stuffy.                    |
| `THREE` | Young       | Sleep mode for the young | −1 °C during the first hour to shed body heat, then +1 °C after two hours and +1 °C again after four.   |
| `FOUR`  | Children    | Sleep mode for children  | Holds the setpoint with no sharp rises, on an extra-quiet fan profile, so a light sleeper is not woken. |

The remote shows the profile number on its screen as you cycle through them.

On the units this app was developed against — Hisense DJ15YD00G and DJ25VE0BG
indoor units on a 2AMW35U4RRA multi-split outdoor unit, both with AEH-W4E1
modules — the four curves produce no difference an occupant can notice, and the
remote carries a single Sleep button rather than a selector. That is why the
driver offers a per-device **Sleep mode** setting with three shapes: _Four
profiles_ (`ayla_sleep`, a picker), _Single on/off button_ (`ayla_sleep_on`, which
writes `ONE`), or _None_ (the capability is removed). See `SLEEP_CAPABILITY` in
`drivers/ayla/device.ts`.

## Quiet and Sleep cancel each other over the LAN protocol

Turning Quiet on switches Sleep off, and turning Sleep on switches Quiet off.
The unit does this itself, within seconds, and reports the change back
unprompted. No write available over the LAN protocol avoids it, so the driver
cannot present the two as independent switches.

**The combination itself is legal, and the remote can produce it.** Set a sleep
profile from Homey, then press Quiet on the remote, and the unit runs both: the
profile is normalised to `ONE`, so a Children profile comes back as General, but
sleep stays on and quiet takes effect. The Homey tile then correctly shows Quiet
on **and** Sleep General, because the unit reports both — quiet as bit 29 of
`t_control_value`, sleep as `t_sleep`.

So this is not blanket firmware policy: the infrared path and the LAN path are
handled differently inside the unit, and only the LAN path is destructive. The
HiSmart Life app hits the same wall, since it drives the unit over the same
protocol — so this is not something the driver is doing wrong. What
the driver can do, it already does — display the combination faithfully and
preserve it. With both running, a temperature change from Homey (a register
write marking only the temperature field) leaves quiet and sleep untouched.

### If you want both, set sleep in Homey and press Quiet on the remote

That is the only route. Afterwards Homey shows and keeps the combination, so it
is a one-off manual step rather than something that fights you.

### Ruled out, so nobody retries them

Each of these was implemented and tried against an AEH-W4E1 (reporting model
`Smart-1-110-eu`) before being discarded:

- **Sending the two in one message.** The Ayla payload carries an array of
  properties, and the unit does apply both. It cancels sleep moments later
  anyway.
- **Avoiding the register.** Quiet routed as a plain property write appears to
  work — quiet reads on, the profile survives — but that reading is the driver's
  own optimistic update. Asking the unit to report its full state shows the
  register's quiet bit still clear: the AEH-W4E1 has no `t_fan_mute` property at
  all, so the write went nowhere. Shipping it would leave Quiet doing
  nothing while Homey showed it on, which is worse than the conflict it appears
  to solve.
- **Treating bit 7 of `t_control_value` as a hidden sleep flag.** It belongs to
  no field in the layout and is cleared along with the change markers, which
  made it a plausible candidate. Preserving the unit's own value for it changed
  nothing. `CHANGE_FLAG_MASK` in `lib/control-value.ts` stands as it is.
- **Blaming register writes in general.** They are not the trigger; repeated
  temperature writes leave an active sleep profile alone. The conflict is
  specific to the fan.

## Protocol notes

- `t_sleep` is one of the three properties that must **never** be routed through
  `t_control_value` (`CONTROL_VALUE_EXEMPT` in `lib/device.ts`). The register has
  no field for it.
- Turbo clears it: `t_temp_heatcold='ON'` queues `t_sleep='STOP'` among its
  extras.
- Entering any sleep profile makes the unit drive `t_fan_speed` to `LOWER` on
  its own. A Flow that sets fan speed around sleep will be overruled by the unit.
- The unit reports `t_sleep` spontaneously; it is not one of the properties that
  only arrive through register fan-out.
- The AEH-W4E1 never reports `t_fan_mute`. Where that property is absent, Quiet
  is readable and writable **only** as bit 29 of `t_control_value`, so a status
  poll cannot confirm it and a raw property write cannot set it.
- That register bit does track the remote: press Quiet on the remote and bit 29
  goes to 1. Changes made with the remote are therefore visible to Homey, and the
  tile does not silently drift out of date.
