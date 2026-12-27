import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { compileIntent, verifyRequirement } from '@merlin/intent';
import { captureFor } from './fixtures/captures.mjs';
import { nextBuild } from './fixtures/replay.mjs';

test('held-out grid layout uses Chromium measurements for change and protection', async () => {
  const template = await readFile(new URL('./fixtures/parcel.html', import.meta.url), 'utf8');
  const html = variant => template.replace('{{variant}}', variant);
  const digest = variant => createHash('sha256').update(html(variant)).digest('hex');
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH ?? '/usr/bin/chromium',
    headless: true, chromiumSandbox: true, timeout: 15000,
  });
  try {
    const page = await browser.newPage({ viewport: { width: 768, height: 480 }, offline: true });
    page.setDefaultTimeout(8000);
    async function measure() {
      const { x, height } = await page.locator('button').boundingBox();
      const { width } = await page.locator('aside').boundingBox();
      return { print: { x, height }, tray: { width } };
    }
    await page.setContent(html(''));
    const input = captureFor({
      objects: await measure(), objectId: 'print',
      text: 'Move this right by 11 pixels but keep its height',
    });
    input.surface.artifact.sha256 = input.observation.payload.artifact.sha256 = digest('');
    input.protected = [{ objectId: 'tray', property: 'width' }];
    const proposal = compileIntent(input);
    assert.equal(proposal.status, 'proposed', proposal.message);
    const approved = { ...proposal.requirement, status: 'approved' };
    for (const [index, variant, expected] of [
      [0, '', [false, true, true]], [1, 'revised', [true, true, true]], [2, 'revised broken', [true, true, false]],
    ]) {
      const pin = nextBuild();
      pin.artifact.revision += index;
      pin.artifact.sha256 = digest(variant);
      const result = await verifyRequirement(approved, pin, {
        async reset(setupId) {
          assert.equal(setupId, 'harbor-initial');
          await page.setContent(html(variant));
        },
        async observe() {
          return { ...input.surface, artifact: pin.artifact, revision: pin.initialRevision,
            state: { objects: await measure() } };
        },
      });
      assert.equal(result.status, index === 1 ? 'passed' : 'failed', result.message);
      assert.deepEqual(result.checks.map(c => c.passed), expected);
    }
  } finally {
    await browser.close();
  }
});
