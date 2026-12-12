- feat: control Hisense and other Ayla-based air conditioners from Homey over the local network,
  with no internet access needed after pairing
  - each unit registers with the app's HTTP endpoint (callback port 8123 by default), opens an
    encrypted session on it and polls for queued commands
  - units are matched by source IP, so each needs a fixed address or a DHCP reservation
  - an app settings page sets the callback port, and a manual Homey IP for setups with several
    network interfaces or VLANs; a change applies at once
