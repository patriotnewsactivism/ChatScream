/**
 * Validator for physical-device test result records (item 26).
 * Pure function, no I/O: the Vitest suite imports it, and
 * scripts/device-test/record-result.mjs reuses it from the CLI.
 * The schema lives in device-result.schema.json next to this file; the
 * checks below mirror it so a result can be validated without a JSON
 * Schema library on the device-test machine.
 */

export const DEVICE_MATRIX = [
  { vendor: 'Google', model: 'Pixel 7', apiLevel: 34, android: '14', role: 'reference' },
  { vendor: 'Google', model: 'Pixel 8', apiLevel: 35, android: '15', role: 'latest' },
  { vendor: 'Samsung', model: 'Galaxy S23', apiLevel: 34, android: '14', role: 'oem-skin' },
  { vendor: 'Samsung', model: 'Galaxy A54', apiLevel: 33, android: '13', role: 'mid-range' },
  { vendor: 'OnePlus', model: '11', apiLevel: 33, android: '13', role: 'oem-skin' },
];

export const DEVICE_CHECKLIST = [
  'install',
  'launch',
  'camera-preview',
  'mic-level',
  'go-live',
  'chat-overlay',
  'scream-alert',
  'background-foreground',
  'rotation',
  'battery-thermal',
];

/**
 * Validate a device-test result object. Returns an array of human-readable
 * problems; empty means valid.
 */
export function validateDeviceResult(result) {
  const errors = [];
  const fail = (msg) => errors.push(msg);
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    return ['result must be an object'];
  }
  const {
    schemaVersion,
    runId,
    runAt,
    appVersion,
    device,
    checks,
    notes,
  } = result;

  if (schemaVersion !== 1) fail('schemaVersion must be 1');
  if (typeof runId !== 'string' || runId.length === 0) fail('runId is required');
  if (typeof runAt !== 'string' || Number.isNaN(Date.parse(runAt))) fail('runAt must be an ISO date');
  if (typeof appVersion !== 'string' || appVersion.length === 0) fail('appVersion is required');

  if (!device || typeof device !== 'object') {
    fail('device is required');
  } else {
    if (typeof device.vendor !== 'string' || !device.vendor) fail('device.vendor is required');
    if (typeof device.model !== 'string' || !device.model) fail('device.model is required');
    if (!Number.isInteger(device.apiLevel) || device.apiLevel < 21) {
      fail('device.apiLevel must be an integer >= 21');
    }
    if (typeof device.android !== 'string' || !device.android) fail('device.android is required');
    if (device.serial !== undefined && typeof device.serial !== 'string') {
      fail('device.serial must be a string');
    }
  }

  if (!Array.isArray(checks) || checks.length === 0) {
    fail('checks must be a non-empty array');
  } else {
    const seen = new Set();
    for (const check of checks) {
      if (!check || typeof check !== 'object') {
        fail('each check must be an object');
        continue;
      }
      if (typeof check.id !== 'string' || !check.id) {
        fail('each check needs an id');
        continue;
      }
      if (seen.has(check.id)) fail(`duplicate check id: ${check.id}`);
      seen.add(check.id);
      if (!['pass', 'fail', 'skip', 'not-run'].includes(check.status)) {
        fail(`check ${check.id}: status must be pass|fail|skip|not-run`);
      }
      if (check.status === 'fail' && (typeof check.detail !== 'string' || !check.detail)) {
        fail(`check ${check.id}: a failing check needs a detail explaining why`);
      }
      if (check.durationMs !== undefined && (!Number.isFinite(check.durationMs) || check.durationMs < 0)) {
        fail(`check ${check.id}: durationMs must be a non-negative number`);
      }
    }
    const missing = DEVICE_CHECKLIST.filter((id) => !seen.has(id));
    if (missing.length > 0) fail(`checks missing required ids: ${missing.join(', ')}`);
  }

  if (notes !== undefined && typeof notes !== 'string') fail('notes must be a string');
  return errors;
}

/** Overall verdict for a validated result: fail if any check failed. */
export function deviceResultVerdict(result) {
  const errors = validateDeviceResult(result);
  if (errors.length > 0) return 'invalid';
  return result.checks.some((c) => c.status === 'fail') ? 'fail' : 'pass';
}
