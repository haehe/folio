import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  compareSemver,
  mapReleaseSummary,
  normalizeReleaseNotes,
  normalizeReleaseUrl,
  parseSemver,
  pickLatestRelease,
} from '../src/core/releases.ts'

describe('core releases semver helpers', () => {
  it('parses and compares stable and prerelease versions', () => {
    assert.deepEqual(parseSemver('v0.8.0-beta.2'), {
      major: 0,
      minor: 8,
      patch: 0,
      prerelease: ['beta', '2'],
    })
    assert.equal(compareSemver('0.8.0', '0.7.9'), 1)
    assert.equal(compareSemver('0.8.0-beta.2', '0.8.0-beta.10'), -1)
    assert.equal(compareSemver('0.8.0', '0.8.0-rc.1'), 1)
    assert.equal(compareSemver('0.7.0', '0.7.0'), 0)
  })

  it('picks latest release honoring prerelease and draft filters', () => {
    const releases = [
      { tag_name: 'v0.7.0', body: 'stable', prerelease: false, draft: false },
      { tag_name: 'v0.8.0-rc.1', body: 'rc', prerelease: true, draft: false },
      { tag_name: 'v0.9.0', body: 'draft', prerelease: false, draft: true },
    ]
    assert.equal(pickLatestRelease(releases, { allowPrerelease: false })?.version, '0.7.0')
    assert.equal(pickLatestRelease(releases, { allowPrerelease: true })?.version, '0.8.0-rc.1')
  })

  it('normalizes release notes and github urls', () => {
    assert.equal(normalizeReleaseNotes([{ note: 'a' }, 'b']), 'a\n\nb')
    assert.equal(
      normalizeReleaseUrl('0.8.0', 'https://evil.example/tag'),
      'https://github.com/haehe/folio/releases/tag/v0.8.0',
    )
    const mapped = mapReleaseSummary({ tag_name: 'v0.8.0', body: 'notes' })
    assert.equal(mapped.version, '0.8.0')
    assert.equal(mapped.releaseNotes, 'notes')
  })
})
