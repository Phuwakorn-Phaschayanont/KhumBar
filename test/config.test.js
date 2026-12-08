import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTimeOfDay } from '../src/config.js';

test('parseTimeOfDay reads 24 h HH:MM and rejects anything else', () => {
  assert.equal(parseTimeOfDay('00:00'), 0);
  assert.equal(parseTimeOfDay('12:04'), 12 * 60 + 4);
  assert.equal(parseTimeOfDay('7:30'), 7 * 60 + 30);
  assert.equal(parseTimeOfDay('23:59'), 23 * 60 + 59);
  for (const bad of ['24:00', '12:60', '12', 'noon', '', null, undefined, 1204]) {
    assert.equal(parseTimeOfDay(bad), null, String(bad));
  }
});
