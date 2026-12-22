# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), with each entry carrying its type as a prefix, and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

_Incoming fragments: see [.changelog/unreleased/](.changelog/unreleased/)_

## [0.3.0] - 2026-12-22

- fix: draw the airflow waves on the device icon closer together and further to the right (#27)
- fix: verify the Ayla cloud's certificates when signing in, so nobody in between can read the account password or LAN keys (#25)
- fix: accept only a valid IPv4 address for an air conditioner (#25)
- feat: give the app a new App Store page, with a tagline, a living room photo and its own device icon (#24)
- chore: update eslint (10.16.0 → 10.17.0) (#23)

## [0.2.1] - 2026-12-12

- feat: show a Hisense wall unit on a white background when adding an air conditioner (#21)

## [0.2.0] - 2026-12-12

- chore: get the app ready for the Homey App Store (#19)
- build: write Markdown one line per paragraph, and have dprint unwrap it (#18)
- feat: refresh the app's artwork with Hisense branding (#17)
- feat: pick the fan speed from the unit's own steps instead of a percentage slider (#16)
- feat: give the device tile one power toggle and a button with its own icon for every other switch (#15)
- refactor!: name the custom capabilities `ayla_*` instead of `ac_*` (#15)
- chore: update @types/node (22.20.7 → 22.20.8) (#14)
- chore: update typescript-eslint (8.74.0 → 8.75.0) (#12)

## [0.1.0] - 2026-12-12

- build: adopt shipitto for changelog fragments, pull requests and releases (#11)
- ci: check every push to main and every pull request that is ready for review (#11)
- docs: collect the app's known issues and limitations in one page, linked from the README (#11)
- build: format the repository with dprint, and check the formatting in CI (#9, #10)
- chore: update dependencies (7) (#4, #5, #6, #8)
- chore: add a funding file, so the repository shows GitHub's Sponsor button (#7)
- chore: update GitHub Actions (3) (#3)
- ci: propose npm and GitHub Actions updates every week with Dependabot (#2)
- test: cover pairing, commands, status polls and re-keying without hardware, through a protocol simulator (#1)
- feat: control Hisense and other Ayla-based air conditioners from Homey over the local network, with no internet access needed after pairing
- feat: pair a unit by signing in once to its mobile app account, or by entering its LAN key
- feat: control the unit through Homey's standard climate capabilities, so integrations that only understand standard ids can read and drive it
- feat: add the controls Homey has no standard capability for, and let each device switch off the ones its unit lacks
- feat: add Flow cards that offer every mode and fan speed the unit has, and triggers for its faults
- feat: support Fujitsu FGL and FGLB units, with the property table chosen from the model the unit reports
