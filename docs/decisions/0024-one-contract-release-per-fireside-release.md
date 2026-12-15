# 0024. One contract release per Fireside release

- **Date:** 2026-12-15
- **Status:** Accepted. Replaces the release part of
  [ADR 0007](0007-contract-package.md): when `CONTRACT_VERSION` is bumped and
  when a version is tagged.

## Context

[ADR 0007](0007-contract-package.md) bumps `CONTRACT_VERSION` in every pull
request that changes the contract, and a maintainer pushes a
`contract-v<version>` tag after each one. With several contract changes
between two Fireside releases (a feature built over a few pull requests),
that gives a published contract version per pull request. Most of them never
reach a Fireside release. Each tag is a manual step after the merge. Until it
is pushed, `main` reports a version that isn't published.

## Decision

- **One contract version per release cycle.** The first pull request after
  a Fireside release that changes the contract bumps `CONTRACT_VERSION` (minor
  for an addition, patch for a new meaning, major for a breaking change, as in
  ADR 0007). Later pull requests in the same cycle keep it, unless they need a
  bigger bump than the one already made (a major change after a minor one).
- **Tagged by the release.** When release-please creates a Fireside release
  (`v<version>`), `.github/workflows/release-please.yml` also creates the tag
  `contract-v<CONTRACT_VERSION>` on the release commit, unless that tag
  already exists. It uses the release App's token, so
  `release-contract.yml` runs and publishes the package as before.
  release-please itself still knows nothing about the contract
  ([ADR 0016](0016-release-setup.md)).
- **A published version is never changed.** The "Lint and type check" job
  fails a pull request that changes the contract (schemas, fixtures, the
  package builder or the version file) while `CONTRACT_VERSION` is already
  published as a `contract-v*` tag
  (`scripts/contract-check/check-contract-version.ts`). It also catches the
  first contract change after a release that forgot to bump.
- **Earlier when needed.** A maintainer can still push a `contract-v*` tag by
  hand between releases, for example when the plugin must pin a new version
  before the next Fireside release. The check then asks the next contract
  change to bump again.

## Consequences

- Contract versions follow Fireside releases: usually one new contract version
  per release, and none for a release without contract changes.
- Between releases, `main` reports a contract version that isn't published
  yet. That is fine: only released servers are run by others, and each of them
  reports a published version.
- No manual step after a contract change. The check makes a forgotten bump
  fail in the pull request instead of at release time.
