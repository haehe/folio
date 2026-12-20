export const GITHUB_RELEASES_URL = 'https://github.com/haehe/folio/releases'

export interface ParsedSemver {
  major: number
  minor: number
  patch: number
  prerelease: string[]
}

export interface ReleaseSummary {
  version: string
  releaseNotes: string
  releaseUrl: string
  prerelease: boolean
  draft: boolean
}

export interface PickLatestReleaseOptions {
  allowPrerelease?: boolean
}

export function parseSemver(input: unknown): ParsedSemver | null {
  const match = /^\s*v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?\s*$/.exec(String(input))
  if (!match) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.').filter(Boolean) : [],
  }
}

export function comparePrereleaseParts(a: string, b: string): number {
  const leftNumeric = /^\d+$/.test(a)
  const rightNumeric = /^\d+$/.test(b)
  if (leftNumeric && rightNumeric) {
    const left = Number(a)
    const right = Number(b)
    if (left < right) return -1
    if (left > right) return 1
    return 0
  }
  if (leftNumeric) return -1
  if (rightNumeric) return 1
  if (a < b) return -1
  if (a > b) return 1
  return 0
}

export function compareSemver(a: unknown, b: unknown): number {
  const left = parseSemver(a)
  const right = parseSemver(b)
  if (!left || !right) return Number.NaN
  for (const key of ['major', 'minor', 'patch'] as const) {
    if (left[key] < right[key]) return -1
    if (left[key] > right[key]) return 1
  }
  const leftPrerelease = left.prerelease
  const rightPrerelease = right.prerelease
  if (!leftPrerelease.length && !rightPrerelease.length) return 0
  if (!leftPrerelease.length) return 1
  if (!rightPrerelease.length) return -1
  const length = Math.max(leftPrerelease.length, rightPrerelease.length)
  for (let index = 0; index < length; index++) {
    const leftPart = leftPrerelease[index]
    const rightPart = rightPrerelease[index]
    if (leftPart === undefined) return -1
    if (rightPart === undefined) return 1
    const compared = comparePrereleaseParts(leftPart, rightPart)
    if (compared) return compared
  }
  return 0
}

export function normalizeReleaseNotes(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (Array.isArray(value)) {
    return value
      .map((entry) => {
        if (!entry) return ''
        if (typeof entry === 'string') return entry
        return typeof (entry as { note?: unknown }).note === 'string'
          ? ((entry as { note: string }).note)
          : ''
      })
      .filter(Boolean)
      .join('\n\n')
      .trim()
  }
  return ''
}

export function normalizeReleaseUrl(version: unknown, explicitUrl?: unknown): string {
  if (typeof explicitUrl === 'string' && explicitUrl.startsWith(`${GITHUB_RELEASES_URL}/`)) return explicitUrl
  const cleanVersion = String(version || '').trim().replace(/^v/i, '')
  return cleanVersion ? `${GITHUB_RELEASES_URL}/tag/v${cleanVersion}` : GITHUB_RELEASES_URL
}

export function mapReleaseSummary(release: Record<string, unknown> | null | undefined): ReleaseSummary {
  const version = String(release?.tag_name ?? release?.version ?? '').trim().replace(/^v/i, '')
  return {
    version,
    releaseNotes: normalizeReleaseNotes(release?.body ?? release?.releaseNotes),
    releaseUrl: normalizeReleaseUrl(version, release?.html_url ?? release?.releaseUrl),
    prerelease: Boolean(release?.prerelease),
    draft: Boolean(release?.draft),
  }
}

export function pickLatestRelease(
  releases: unknown,
  options: PickLatestReleaseOptions = {},
): ReleaseSummary | null {
  const allowPrerelease = options.allowPrerelease !== false
  if (!Array.isArray(releases)) return null
  let latest: ReleaseSummary | null = null
  for (const raw of releases) {
    const release = mapReleaseSummary(raw as Record<string, unknown>)
    if (!release.version || release.draft) continue
    const parsed = parseSemver(release.version)
    if (!parsed) continue
    if (!allowPrerelease && (release.prerelease || parsed.prerelease.length > 0)) continue
    if (!latest || compareSemver(release.version, latest.version) > 0) latest = release
  }
  return latest
}
