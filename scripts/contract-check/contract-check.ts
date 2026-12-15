// Pure parts of check-contract-version.ts, tested in contract-check.test.ts.

/** Files that make up the contract package: schemas, fixtures and the version. Tests don't. */
export function isContractFile(path: string): boolean {
  if (path.endsWith('.test.ts')) return false;
  return (
    path.startsWith('shared/src/schemas/') ||
    path.startsWith('shared/fixtures/') ||
    path.startsWith('shared/src/contract-package/') ||
    path === 'shared/src/contract.ts'
  );
}

/** `CONTRACT_VERSION` from the text of shared/src/contract.ts, or `null`. */
export function contractVersionIn(source: string): string | null {
  return /export const CONTRACT_VERSION = '(\d+\.\d+\.\d+)';/.exec(source)?.[1] ?? null;
}

/** Contract versions published as `contract-v<version>` tags, from `git ls-remote --tags`. */
export function publishedVersions(lsRemote: string): Set<string> {
  const versions = new Set<string>();
  for (const line of lsRemote.split('\n')) {
    const match = /\srefs\/tags\/contract-v(\d+\.\d+\.\d+)$/.exec(line.trim());
    if (match?.[1]) versions.add(match[1]);
  }
  return versions;
}

/**
 * The problem with a change, or `null`. A pull request that changes the
 * contract while `CONTRACT_VERSION` is already published would change a
 * published version (docs/decisions/0024-one-contract-release-per-fireside-release.md).
 */
export function contractProblem(
  changedFiles: readonly string[],
  version: string | null,
  published: ReadonlySet<string>,
): string | null {
  const changed = changedFiles.filter(isContractFile);
  if (changed.length === 0) return null;
  if (version === null) return 'CONTRACT_VERSION not found in shared/src/contract.ts';
  if (!published.has(version)) return null;
  return [
    `The contract changed, but CONTRACT_VERSION ${version} is already published (tag contract-v${version}).`,
    'Bump it in shared/src/contract.ts: minor for an addition, patch for a new meaning, major for a breaking change.',
    `Changed: ${changed.join(', ')}`,
  ].join('\n');
}
