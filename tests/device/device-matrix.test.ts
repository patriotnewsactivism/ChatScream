import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error - plain .mjs helper, exercised through vitest; types are JSDoc-only.
import {
  DEVICE_CHECKLIST,
  DEVICE_MATRIX,
  deviceResultVerdict,
  validateDeviceResult,
} from '../../scripts/device-test/validate-result.mjs';

const template = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, 'device-result-template.json'), 'utf8'),
) as Record<string, unknown>;

describe('physical-device test matrix', () => {
  it('covers at least three vendors and API levels 33-35', () => {
    const vendors = new Set(DEVICE_MATRIX.map((d) => d.vendor));
    expect(vendors.size).toBeGreaterThanOrEqual(3);
    const apis = new Set(DEVICE_MATRIX.map((d) => d.apiLevel));
    expect(apis.has(33)).toBe(true);
    expect(apis.has(34)).toBe(true);
    expect(apis.has(35)).toBe(true);
    // Every matrix row names a role so a run can say what it was proving.
    for (const device of DEVICE_MATRIX) {
      expect(device.role.length).toBeGreaterThan(0);
    }
  });

  it('checklist covers the whole on-device pass', () => {
    expect(DEVICE_CHECKLIST).toContain('install');
    expect(DEVICE_CHECKLIST).toContain('launch');
    expect(DEVICE_CHECKLIST).toContain('go-live');
    expect(DEVICE_CHECKLIST).toContain('rotation');
    expect(DEVICE_CHECKLIST).toContain('battery-thermal');
    expect(DEVICE_CHECKLIST.length).toBeGreaterThanOrEqual(10);
  });

  it('accepts the example result template as valid with a pass verdict', () => {
    expect(validateDeviceResult(template)).toEqual([]);
    expect(deviceResultVerdict(template)).toBe('pass');
  });

  it('rejects a result missing required checks', () => {
    const bad = { ...template, checks: [{ id: 'install', status: 'pass' }] };
    const errors = validateDeviceResult(bad);
    expect(errors.some((e: string) => e.includes('missing required ids'))).toBe(true);
  });

  it('rejects a failing check with no explanation', () => {
    const bad = JSON.parse(JSON.stringify(template)) as typeof template;
    (bad.checks as Array<Record<string, unknown>>)[0] = { id: 'install', status: 'fail' };
    expect(validateDeviceResult(bad).some((e: string) => e.includes('needs a detail'))).toBe(true);
  });

  it('rejects a bad schema version, bad date, and bad API level', () => {
    expect(validateDeviceResult({ ...template, schemaVersion: 2 }).length).toBeGreaterThan(0);
    expect(validateDeviceResult({ ...template, runAt: 'yesterday' }).length).toBeGreaterThan(0);
    const badDevice = JSON.parse(JSON.stringify(template)) as typeof template;
    (badDevice.device as Record<string, unknown>).apiLevel = 19;
    expect(validateDeviceResult(badDevice).length).toBeGreaterThan(0);
  });

  it('verdict is fail when any check fails, invalid when malformed', () => {
    const failed = JSON.parse(JSON.stringify(template)) as typeof template;
    (failed.checks as Array<Record<string, unknown>>)[2] = {
      id: 'camera-preview',
      status: 'fail',
      detail: 'preview black on this device',
    };
    expect(deviceResultVerdict(failed)).toBe('fail');
    expect(deviceResultVerdict({ nope: true })).toBe('invalid');
  });
});
