- feat: control the unit through Homey's standard climate capabilities, so integrations that only
  understand standard ids can read and drive it
  - on/off, mode, target temperature (16-30 °C), measured temperature and humidity, fan, swing and
    turbo
  - `thermostat_mode` is widened with dry and fan-only
  - swing and turbo sit on the device tile's button row
  - units that report `t_control_value` are driven through that register, and a write changes
    only the field it sets
  - a device setting converts for units that work in Fahrenheit; Homey always shows Celsius
