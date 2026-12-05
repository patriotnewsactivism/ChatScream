import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/** Item 26 shell/Node scripts must at least parse: a syntax error in a
 * rollback or staging script is only discovered at 2am otherwise. */
const SH_SCRIPTS = [
  'scripts/device-test/adb-smoke.sh',
  'scripts/staging/deploy-staging.sh',
  'scripts/staging/smoke-staging.sh',
  'scripts/rollback/rollback.sh',
];

const MJS_SCRIPTS = [
  'scripts/generate-media-fixtures.mjs',
  'scripts/device-test/validate-result.mjs',
  'scripts/device-test/record-result.mjs',
  'scripts/load/load-config.mjs',
  'scripts/load/ws-load.mjs',
  'scripts/load/http-load.mjs',
];

describe('item 26 ops scripts parse', () => {
  it.each(SH_SCRIPTS)('%s passes bash -n', (script) => {
    const target = path.resolve(__dirname, '../../', script);
    expect(fs.existsSync(target)).toBe(true);
    expect(() => execFileSync('bash', ['-n', target], { stdio: 'pipe' })).not.toThrow();
  });

  it.each(MJS_SCRIPTS)('%s passes node --check', (script) => {
    const target = path.resolve(__dirname, '../../', script);
    expect(fs.existsSync(target)).toBe(true);
    expect(() => execFileSync(process.execPath, ['--check', target], { stdio: 'pipe' })).not.toThrow();
  });

  it('adb-smoke dry-run validates without a device', () => {
    const target = path.resolve(__dirname, '../../scripts/device-test/adb-smoke.sh');
    const out = execFileSync('bash', [target, '--dry-run'], { encoding: 'utf8' });
    expect(out).toContain('dry-run: arg parsing OK');
  });

  it('staging and rollback scripts accept --dry-run', () => {
    const root = path.resolve(__dirname, '../../');
    const staging = execFileSync('bash', ['scripts/staging/deploy-staging.sh', '--dry-run'], {
      cwd: root,
      encoding: 'utf8',
    });
    expect(staging).toContain('[dry-run]');
    expect(staging).toContain('chatscream-app-staging');
    expect(staging).not.toContain('chatscream-app\n');
    const rollback = execFileSync('bash', ['scripts/rollback/rollback.sh', '--dry-run'], {
      cwd: root,
      encoding: 'utf8',
    });
    expect(rollback).toContain('[dry-run]');
  });

  it('device result CLI validates the template record', () => {
    const root = path.resolve(__dirname, '../../');
    const out = execFileSync(
      process.execPath,
      ['scripts/device-test/record-result.mjs', 'tests/device/device-result-template.json'],
      { cwd: root, encoding: 'utf8' },
    );
    expect(out).toContain('valid, verdict pass');
  });
});
