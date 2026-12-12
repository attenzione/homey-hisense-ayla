- feat: give the device tile one power toggle and a button with its own icon for every other
  switch
  - swing and turbo are custom buttons now: Homey's standard `oscillating` and `power_boost`
    show no icon as buttons, and an app cannot add one
  - new Flow cards replace the standard turbo and swing cards: "Turn turbo on/off", "Turbo is
    on" and "Swing is on"
  - every button icon is now a Material Symbols Outlined icon at weight 300
- refactor!: name the custom capabilities `ayla_*` instead of `ac_*`
  - Homey cannot load a device that holds a capability the app no longer defines, so a device
    paired earlier needs re-pairing, or one start of a build that still defines the `ac_*` ids
    to switch over; Flows and integrations that used the old ids need updating
