# Changelog

## [0.4.1](https://github.com/enemyrpg/fireside/compare/v0.4.0...v0.4.1) (2026-12-11)


### Documentation

* data collected by plugin 0.2.0 (queue per client, bank read at close) ([#76](https://github.com/enemyrpg/fireside/issues/76)) ([d8d5fd2](https://github.com/enemyrpg/fireside/commit/d8d5fd2558675d767cd6bad6661be72d7993b1f6))

## [0.4.0](https://github.com/enemyrpg/fireside/compare/v0.3.0...v0.4.0) (2026-12-11)


### Features

* **bank:** handle bank snapshots without carried items ([#73](https://github.com/enemyrpg/fireside/issues/73)) ([1da9f66](https://github.com/enemyrpg/fireside/commit/1da9f664d9aee66e5b448ad91b062015c4118c6a))
* **contract:** session summary, optional world and carried items (1.44.0) ([#70](https://github.com/enemyrpg/fireside/issues/70)) ([19579a6](https://github.com/enemyrpg/fireside/commit/19579a6a680c697abff3d3ddec350810085c4df1))
* **sessions:** play time from session summaries and AFK periods ([#72](https://github.com/enemyrpg/fireside/issues/72)) ([2cb8fd7](https://github.com/enemyrpg/fireside/commit/2cb8fd78821e020d5f5ff95b9af007af4f024b8d))
* **web:** online status and last synced without heartbeats ([#74](https://github.com/enemyrpg/fireside/issues/74)) ([a497871](https://github.com/enemyrpg/fireside/commit/a497871f753ea9e49e723a664a001c581c9d3393))


### Documentation

* batched sending without heartbeats ([#75](https://github.com/enemyrpg/fireside/issues/75)) ([91774e9](https://github.com/enemyrpg/fireside/commit/91774e9126fa7c5e3b9dee71ad4b6a93b8600fc8))

## [0.3.0](https://github.com/enemyrpg/fireside/compare/v0.2.3...v0.3.0) (2026-12-02)


### Features

* choose number format per user ([#64](https://github.com/enemyrpg/fireside/issues/64)) ([d53aa9b](https://github.com/enemyrpg/fireside/commit/d53aa9b7f678f14fba832ff3166fb2324251f7d4))
* store a number format per user and serve the LOCALE default ([#63](https://github.com/enemyrpg/fireside/issues/63)) ([0749864](https://github.com/enemyrpg/fireside/commit/0749864d1cc0a1b3865ec2ccb2a49bbd57881e3c))


### Bug fixes

* format the weekly bank change percent and read no-break spaces in gp input ([#61](https://github.com/enemyrpg/fireside/issues/61)) ([7d62946](https://github.com/enemyrpg/fireside/commit/7d6294628547b51a3b3c5b383701f87e42a10bb9))

## [0.2.3](https://github.com/enemyrpg/fireside/compare/v0.2.2...v0.2.3) (2026-11-28)


### Bug fixes

* base prices on hourly volume-weighted averages ([#52](https://github.com/enemyrpg/fireside/issues/52)) ([0db33de](https://github.com/enemyrpg/fireside/commit/0db33de89bf1b8ba14d25e816bfd45ece7801008))


### Documentation

* describe patch versions of the contract ([#53](https://github.com/enemyrpg/fireside/issues/53)) ([450af23](https://github.com/enemyrpg/fireside/commit/450af232bb1fc1fabc5101d3022675cc8ce84bb7))
* use issue types instead of type labels ([#50](https://github.com/enemyrpg/fireside/issues/50)) ([b21866c](https://github.com/enemyrpg/fireside/commit/b21866ce7ac4dea80fd59937a640292e506733cc))

## [0.2.2](https://github.com/enemyrpg/fireside/compare/v0.2.1...v0.2.2) (2026-11-26)


### Bug fixes

* **server:** keep raid split choices on the right drop ([#47](https://github.com/enemyrpg/fireside/issues/47)) ([36d606a](https://github.com/enemyrpg/fireside/commit/36d606a4afec79db9548ec9d6e13ff8586ebbe3a))
* **web:** keep Home's layout stable while cards load ([#43](https://github.com/enemyrpg/fireside/issues/43)) ([0a6bab6](https://github.com/enemyrpg/fireside/commit/0a6bab6f96452b19f362e3456247da8494573c82))


### Performance

* fetch wiki prices only when they are needed ([#45](https://github.com/enemyrpg/fireside/issues/45)) ([4af1778](https://github.com/enemyrpg/fireside/commit/4af1778b0c6ee5a41d883c92824211d3f824c149))

## [0.2.1](https://github.com/enemyrpg/fireside/compare/v0.2.0...v0.2.1) (2026-11-26)


### Bug fixes

* cache icons privately and skip the placeholder for loaded icons ([#39](https://github.com/enemyrpg/fireside/issues/39)) ([5dbb216](https://github.com/enemyrpg/fireside/commit/5dbb216d6a62c68c4bc2ec0eae491c62c1855b3b))


### Performance

* **web:** split the dashboard bundle by route ([#34](https://github.com/enemyrpg/fireside/issues/34)) ([0e01255](https://github.com/enemyrpg/fireside/commit/0e01255e23ea2ca06301186d44893b582445fa86))

## [0.2.0](https://github.com/enemyrpg/fireside/compare/v0.1.2...v0.2.0) (2026-11-24)


### Features

* **server:** compress database backups ([#31](https://github.com/enemyrpg/fireside/issues/31)) ([3e2fc88](https://github.com/enemyrpg/fireside/commit/3e2fc88ed757fbf210fca2e8046b1dff85583212))

## [0.1.2](https://github.com/enemyrpg/fireside/compare/v0.1.1...v0.1.2) (2026-11-24)


### Bug fixes

* harden code flagged by CodeQL ([#24](https://github.com/enemyrpg/fireside/issues/24)) ([a8627b8](https://github.com/enemyrpg/fireside/commit/a8627b8c72a1636c588cd4f238dd1581e30bfca2))
* **server:** one kill count observation per kill ([#29](https://github.com/enemyrpg/fireside/issues/29)) ([6f71902](https://github.com/enemyrpg/fireside/commit/6f719028d51ff5d4fb0f147400978d8c289f2a4e))
* **web:** evenly spaced x-axis labels in charts ([#30](https://github.com/enemyrpg/fireside/issues/30)) ([1f5a997](https://github.com/enemyrpg/fireside/commit/1f5a9979d3335b04a0d58b687117b380427a8b96))
* **web:** keep the top bar on one row on phones in landscape ([#28](https://github.com/enemyrpg/fireside/issues/28)) ([cf2f413](https://github.com/enemyrpg/fireside/commit/cf2f4133e48fe96997d271ea87d56f1b2a8a783c))

## [0.1.1](https://github.com/enemyrpg/fireside/compare/v0.1.0...v0.1.1) (2026-11-23)


### Bug fixes

* online state and live polling across world hops ([#20](https://github.com/enemyrpg/fireside/issues/20)) ([9ad1ba8](https://github.com/enemyrpg/fireside/commit/9ad1ba8666f3bc44e93427d1c41f491d3addf967))
* **server:** count ongoing AFK time as AFK ([#22](https://github.com/enemyrpg/fireside/issues/22)) ([46dd14a](https://github.com/enemyrpg/fireside/commit/46dd14a72cf20519821fcc5b0bc9ddc2498dc56a))
* **web:** price movers follow the chosen bank tab ([#19](https://github.com/enemyrpg/fireside/issues/19)) ([69f113f](https://github.com/enemyrpg/fireside/commit/69f113f875f87e33a768a78797ad7d215b9f44d5))


### Documentation

* label guide ([#17](https://github.com/enemyrpg/fireside/issues/17)) ([f653c2f](https://github.com/enemyrpg/fireside/commit/f653c2f73f5ae14932b8818b1fc3c9022ddd61bb))

## 0.1.0 (2026-11-22)


### Features

* API keys per computer for the RuneLite plugin, and a versioned API contract ([6cb2794](https://github.com/enemyrpg/fireside/commit/6cb279421ae5fedccb0bede791e33a6479563cf1))
* daily backups, restore and a CLI for keys, users and maintenance ([6cb2794](https://github.com/enemyrpg/fireside/commit/6cb279421ae5fedccb0bede791e33a6479563cf1))
* Docker image for linux/amd64 and linux/arm64, systemd units and remote access through Cloudflare Tunnel ([6cb2794](https://github.com/enemyrpg/fireside/commit/6cb279421ae5fedccb0bede791e33a6479563cf1))
* loot and kill counts with personal bests, pets, and the collection log through RuneProfile (optional) ([6cb2794](https://github.com/enemyrpg/fireside/commit/6cb279421ae5fedccb0bede791e33a6479563cf1))
* multi-user instances with invites, login with optional two-factor authentication, and local mode ([6cb2794](https://github.com/enemyrpg/fireside/commit/6cb279421ae5fedccb0bede791e33a6479563cf1))
* raids with purples, completions, best times and a split tracker ([6cb2794](https://github.com/enemyrpg/fireside/commit/6cb279421ae5fedccb0bede791e33a6479563cf1))
* sessions with world hops and AFK periods, screen time per day and week, and a weekly summary ([6cb2794](https://github.com/enemyrpg/fireside/commit/6cb279421ae5fedccb0bede791e33a6479563cf1))
* several OSRS accounts per user, a phone layout and installation as an app ([6cb2794](https://github.com/enemyrpg/fireside/commit/6cb279421ae5fedccb0bede791e33a6479563cf1))
* the bank as the game shows it, potion storage, what you carry, and net worth over time with optional OSRS Wiki prices ([6cb2794](https://github.com/enemyrpg/fireside/commit/6cb279421ae5fedccb0bede791e33a6479563cf1))
* XP and levels over time, quests and achievement diaries ([6cb2794](https://github.com/enemyrpg/fireside/commit/6cb279421ae5fedccb0bede791e33a6479563cf1))
