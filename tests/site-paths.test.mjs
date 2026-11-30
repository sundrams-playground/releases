import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeBase, sitePath, appPath} from '../shared/site-paths.mjs';

test('project hosting prefixes device, release and home URLs consistently', () => {
  assert.equal(sitePath('/', '/releases/'), '/releases/');
  assert.equal(sitePath('/devices/m30s/', '/releases'), '/releases/devices/m30s/');
  assert.equal(sitePath('/releases/test-build/', '/releases/'), '/releases/releases/test-build/');
  assert.equal(appPath('/releases/releases/test-build/', '/releases/'), '/releases/test-build/');
  assert.equal(appPath('/releases/', '/releases/'), '/');
  assert.equal(appPath('/releases', '/releases/'), '/');
});
test('a similar prefix or a path outside the project is not interpreted as a page', () => {
  assert.equal(appPath('/releases-old/devices/m30s/', '/releases/'), '/404');
  assert.equal(appPath('/devices/m30s/', '/releases/'), '/404');
});
test('root hosting keeps existing URLs and invalid base paths are rejected', () => {
  assert.equal(normalizeBase(), '/');
  assert.equal(sitePath('/devices/m30s/'), '/devices/m30s/');
  assert.equal(appPath('/devices/m30s/'), '/devices/m30s/');
  for (const value of ['https://example.com/', '//example.com/', '/a/../b/', '/a?x=y', '/a\\b/']) assert.throws(()=>normalizeBase(value));
});
