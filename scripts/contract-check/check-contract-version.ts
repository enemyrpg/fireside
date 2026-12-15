// Fails a pull request that changes the contract (schemas, fixtures, the
// package) while CONTRACT_VERSION is a version already published as a
// contract-v* tag. Run by the "Lint and type check" job:
//
//   node scripts/contract-check/check-contract-version.ts <base-commit>
//
// The first contract change after a Fireside release bumps the version;
// later ones in the same release keep it. The release workflow tags it
// (docs/decisions/0024-one-contract-release-per-fireside-release.md).
//
// Uses only Node's standard library, so it runs without `pnpm install`.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { contractProblem, contractVersionIn, publishedVersions } from './contract-check.ts';

const ROOT = resolve(import.meta.dirname, '..', '..');
const base = process.argv[2];
if (base === undefined || base === '') {
  console.error('Usage: node scripts/contract-check/check-contract-version.ts <base-commit>');
  process.exit(2);
}

const git = (...args: string[]) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' });

const changed = git('diff', '--name-only', base, 'HEAD').split('\n').filter(Boolean);
const version = contractVersionIn(readFileSync(join(ROOT, 'shared/src/contract.ts'), 'utf8'));
const published = publishedVersions(git('ls-remote', '--tags', 'origin', 'refs/tags/contract-v*'));

const problem = contractProblem(changed, version, published);
if (problem !== null) {
  console.error(`::error::${problem.replaceAll('\n', ' ')}`);
  process.exit(1);
}
console.log(`Contract version OK (${version ?? 'unknown'}).`);
