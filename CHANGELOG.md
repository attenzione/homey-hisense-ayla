# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), with each entry carrying its type as a prefix, and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

_Incoming fragments: see [.changelog/unreleased/](.changelog/unreleased/)_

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
