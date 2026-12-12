- feat: pick the fan speed from the unit's own steps instead of a percentage slider
  - the standard `fan_mode` picker now lists Automatic and each speed the unit has, Lowest to
    Highest, and replaces the Auto/Manual picker and the `fan_speed` slider
  - the slider suggested a precision the unit lacks: it snapped to the nearest step and jumped
    back when the unit reported
  - each device trims the mode and fan pickers from the driver manifest rather than from its
    stored options, so values an older version left behind cannot linger
