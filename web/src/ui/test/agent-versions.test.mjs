import test from 'node:test';
import assert from 'node:assert/strict';
import { previousExtensionVersion } from '../agent-versions.js';
test('first active version has no previous version even when newer versions are retained', () => {
  assert.equal(previousExtensionVersion({ version: 1, versions: [{ version: 1 }, { version: 2 }] }), null);
});
test('rollback chooses the nearest older retained version independent of array order', () => {
  assert.equal(previousExtensionVersion({ activeVersion: 5, versions: [{ version: 2 }, { version: 6 }, { version: 1 }, { version: 4 }] }), 4);
});
test('disabled or invalid extensions never offer a previous-version action', () => {
  for (const entry of [null, { version: null, versions: [{ version: 1 }] }, { version: 1 }, { version: 1, versions: [] }]) assert.equal(previousExtensionVersion(entry), null);
});
