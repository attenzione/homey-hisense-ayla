- feat: pair a unit by signing in once to its mobile app account, or by entering its LAN key
  - cloud discovery reads each unit's `lanip_key` and `lanip_key_id`, and does not store the
    password
  - discovery supports 20 vendor app codes, listed in the README
  - Repair fetches the new key when the Ayla cloud rotates a unit's LAN key
