import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

const EXT_DIR = path.resolve(import.meta.dirname, '..');

test('extension content.js and background.js support draw, highlight, region_hash, fill_form, and workflow v2', async () => {
  const content = await fs.readFile(path.join(EXT_DIR, 'src', 'content.js'), 'utf8');
  const background = await fs.readFile(path.join(EXT_DIR, 'src', 'background.js'), 'utf8');

  for (const cmd of ['draw', 'highlight', 'region_hash', 'fill_form']) {
    assert.ok(content.includes(`case '${cmd}':`), `content.js missing case '${cmd}'`);
    assert.ok(background.includes(`case '${cmd}':`), `background.js missing case '${cmd}'`);
    assert.ok(background.includes(`'${cmd}'`), `background.js missing capability '${cmd}'`);
  }
  assert.ok(content.includes('if (subRes && subRes.ok === false) return subRes;'), 'fill_form must propagate submit errors');
  assert.ok(content.includes('pointerEvents: \'none\''), 'highlight ring must be click-through');
  assert.ok(content.includes('MutationObserver'), 'content.js wait_for must use MutationObserver');
  assert.ok(background.includes("step.type === 'if_visible'"), 'background.js workflow v2 missing if_visible');
  assert.ok(background.includes("el.checked ? 1 : 0"), 'background.js observe hash must include checked/focused/enabled parity');
});
