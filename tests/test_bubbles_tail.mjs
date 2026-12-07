import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { tailAmount, tailPath } from '../web/views/bubbles/motion.js';

test('tail waits 160 ms, then retracts over 160 ms after the next same-side line arrives', () => {
  assert.equal(tailAmount(1000, 1000, false), 1);
  assert.equal(tailAmount(1160, 1000, false), 1);
  assert.equal(tailAmount(1240, 1000, false), 0.5);
  assert.equal(tailAmount(1320, 1000, false), 0);
  assert.equal(tailAmount(1000, 1000, true), 0);
  assert.equal(tailAmount(999, 1000, true), 1);
  assert.equal(tailAmount(5000, null, false), 1);
});

test('tail geometry mirrors its side and collapses at zero', () => {
  assert.equal(tailPath(1, 1), 'M 4.50 -0.18 Q 2.16 0.27 0.58 1.19 Q 0.16 1.30 0.40 0.79 Q 1.15 0.09 1.26 -1.80 Z');
  assert.match(tailPath(1, -1), /^M -4\.50 -0\.18/);
  assert.equal(tailPath(0, 1), 'M 3.60 -0.36 Q 3.60 -0.36 3.60 -0.36 Q 3.60 -0.36 3.60 -0.36 Q 3.60 -0.36 3.60 -0.36 Z');
});
