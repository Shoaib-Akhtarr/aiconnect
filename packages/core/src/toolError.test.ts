// Tests of the words a failed tool's result carries.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isToolError, toolError } from './toolError.ts';

test('a failure is written after the prefix and read back as a failure', () => {
  assert.equal(toolError('City not found'), 'Tool error: City not found');
  assert.equal(isToolError(toolError('City not found')), true);
  assert.equal(isToolError('Sunny in Paris'), false);
});
