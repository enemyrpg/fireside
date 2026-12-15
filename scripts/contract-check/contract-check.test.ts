import { describe, expect, it } from 'vitest';
import {
  contractProblem,
  contractVersionIn,
  isContractFile,
  publishedVersions,
} from './contract-check.ts';

describe('isContractFile', () => {
  it.each([
    ['shared/src/schemas/api/auth.ts', true],
    ['shared/fixtures/api/health-response/valid/health.json', true],
    ['shared/src/contract.ts', true],
    ['shared/src/contract-package/build.ts', true],
    ['shared/src/schemas/api/auth.test.ts', false],
    ['shared/src/contract.test.ts', false],
    ['shared/src/game/skills.ts', false],
    ['server/src/routes/auth.ts', false],
    ['docs/api.md', false],
  ])('%s → %s', (path, expected) => {
    expect(isContractFile(path)).toBe(expected);
  });
});

describe('contractVersionIn', () => {
  it('reads the version', () => {
    expect(contractVersionIn("export const CONTRACT_VERSION = '1.45.0';\n")).toBe('1.45.0');
    expect(contractVersionIn('export const OTHER = 1;')).toBeNull();
  });
});

describe('publishedVersions', () => {
  it('reads contract tags and nothing else', () => {
    const output = [
      'a1b2\trefs/tags/contract-v1.44.0',
      'c3d4\trefs/tags/contract-v1.42.1',
      'e5f6\trefs/tags/v0.4.0',
      'a7b8\trefs/tags/contract-v1.43.0^{}',
      '',
    ].join('\n');
    expect([...publishedVersions(output)].sort()).toEqual(['1.42.1', '1.44.0']);
  });
});

describe('contractProblem', () => {
  const published = new Set(['1.44.0']);

  it('lets through changes that leave the contract alone', () => {
    expect(contractProblem(['server/src/app.ts', 'docs/api.md'], '1.44.0', published)).toBeNull();
    expect(
      contractProblem(['shared/src/schemas/api/auth.test.ts'], '1.44.0', published),
    ).toBeNull();
  });

  it('lets through a contract change on a version not yet published', () => {
    expect(contractProblem(['shared/src/schemas/api/auth.ts'], '1.45.0', published)).toBeNull();
  });

  it('refuses a contract change on a published version', () => {
    const problem = contractProblem(
      ['shared/fixtures/api/x/valid/a.json', 'server/src/app.ts'],
      '1.44.0',
      published,
    );
    expect(problem).toMatch(
      /^The contract changed, but CONTRACT_VERSION 1\.44\.0 is already published/,
    );
    expect(problem).toContain('Changed: shared/fixtures/api/x/valid/a.json');
    expect(problem).not.toContain('server/src/app.ts');
  });

  it('refuses when the version cannot be read', () => {
    expect(contractProblem(['shared/src/contract.ts'], null, published)).toMatch(/not found/);
  });
});
