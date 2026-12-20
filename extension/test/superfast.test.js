import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compactDomElements,
  matchSelectorOnElements,
  validateSelector,
  validateWaitForParams,
} from '../src/protocol.js';

test('extension validates selectors and wait_for params', () => {
  assert.doesNotThrow(() => validateSelector({ text: 'Submit' }));
  assert.doesNotThrow(() => validateSelector({ ref: 'e4', nth: 0 }));
  assert.throws(() => validateSelector({}));

  assert.doesNotThrow(() => validateWaitForParams({ textContains: 'Welcome', timeoutMs: 3000 }));
  assert.throws(() => validateWaitForParams({ timeoutMs: 3000 }));
});

test('extension compacts DOM elements and resolves exact before partial selectors', () => {
  const raw = [
    { className: 'DIV', text: '', contentDesc: '', clickable: false, center: { x: 0, y: 0 } },
    { className: 'BUTTON', text: 'Save Changes', clickable: true, center: { x: 100, y: 200 } },
    { className: 'BUTTON', text: 'Save', clickable: true, center: { x: 200, y: 200 } },
  ];
  const compacted = compactDomElements(raw, { compact: true });
  assert.equal(compacted.elements.length, 2);
  assert.equal(compacted.elements[0].ref, 'e1');
  assert.equal(compacted.elements[1].ref, 'e2');

  const exact = matchSelectorOnElements(compacted.elements, { text: 'Save' });
  assert.deepEqual(exact.map((e) => e.ref), ['e2']);

  const partial = matchSelectorOnElements(compacted.elements, { text: 'Save', contains: true });
  assert.deepEqual(partial.map((e) => e.ref), ['e1', 'e2']);
});
