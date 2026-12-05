#!/usr/bin/env node
/**
 * Validate a device-test result JSON file against the item 26 validator
 * (scripts/device-test/validate-result.mjs, the executable mirror of
 * device-result.schema.json).
 *
 * Usage: node scripts/device-test/record-result.mjs <result.json>
 * Exit 0 when valid, 1 when invalid (problems printed), 2 on bad usage.
 */
import fs from 'node:fs';
import { deviceResultVerdict, validateDeviceResult } from './validate-result.mjs';

const file = process.argv[2];
if (!file) {
  console.error('usage: node scripts/device-test/record-result.mjs <result.json>');
  process.exit(2);
}
let result;
try {
  result = JSON.parse(fs.readFileSync(file, 'utf8'));
} catch (err) {
  console.error(`cannot read ${file}: ${err.message}`);
  process.exit(2);
}
const errors = validateDeviceResult(result);
if (errors.length > 0) {
  console.error(`invalid device result ${file}:`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}
console.log(`${file}: valid, verdict ${deviceResultVerdict(result)}`);
