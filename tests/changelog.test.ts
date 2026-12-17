import test from 'node:test'
import assert from 'node:assert/strict'
import { APP_VERSION, CHANGELOG, compareSemver, unseenChangelog } from '../src/core/changelog'

test('current app version and latest changelog entry stay on 0.6.0', () => {
  assert.equal(APP_VERSION, '0.6.0')
  assert.equal(CHANGELOG[0]?.version, '0.6.0')
})

test('compareSemver orders semantic versions and tolerates a v prefix', () => {
  assert.equal(compareSemver('0.1.0', '0.1.1'), -1)
  assert.equal(compareSemver('0.1.1', '0.1.0'), 1)
  assert.equal(compareSemver('0.1.5', '0.1.5'), 0)
  assert.equal(compareSemver('0.2.0', '0.10.0'), -1)
  assert.equal(compareSemver('v0.1.4', '0.1.5'), -1)
  assert.equal(compareSemver('v0.1.5', '0.1.5'), 0)
})

test('compareSemver returns NaN for unparseable versions', () => {
  assert.ok(Number.isNaN(compareSemver('abc', '0.1.5')))
  assert.ok(Number.isNaN(compareSemver('0.1.5', 'x.y.z')))
  assert.ok(Number.isNaN(compareSemver('1.0', '0.1.5')))
})

test('unseenChangelog returns only the latest entry on first use', () => {
  assert.deepEqual(unseenChangelog(''), [CHANGELOG[0]])
  assert.deepEqual(unseenChangelog('   '), [CHANGELOG[0]])
})

test('unseenChangelog returns every entry newer than the last seen version', () => {
  assert.deepEqual(
    unseenChangelog('0.1.2', '0.1.5').map((e) => e.version),
    ['0.1.5', '0.1.4', '0.1.3'],
  )
  assert.deepEqual(
    unseenChangelog('0.1.3', '0.1.5').map((e) => e.version),
    ['0.1.5', '0.1.4'],
  )
})

test('unseenChangelog returns nothing when already up to date or ahead', () => {
  assert.deepEqual(unseenChangelog(CHANGELOG[0].version), [])
  assert.deepEqual(unseenChangelog('v0.1.5', '0.1.5'), [])
  assert.deepEqual(unseenChangelog('0.1.6', '0.1.5'), [])
})

test('unseenChangelog falls back to the latest entry for an invalid last-seen version', () => {
  assert.deepEqual(unseenChangelog('not-a-version', '0.1.5'), [CHANGELOG[0]])
})
