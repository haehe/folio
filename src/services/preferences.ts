export function readOption<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem('folio.ui.' + key) || 'null') ?? fallback
  } catch {
    return fallback
  }
}
export function remember(key: string, value: unknown) {
  try {
    localStorage.setItem('folio.ui.' + key, JSON.stringify(value))
  } catch {
    /* Preferences are optional. Vault write failures have their own error UI. */
  }
}

// Both surfaces share the same preference. Custom themes keep their plugin ID.
export function readTheme(): string {
  const theme = readOption<unknown>('theme', 'light')
  return typeof theme === 'string' && theme ? theme : 'light'
}

export function applyTheme(theme: string) {
  document.documentElement.dataset.theme = theme
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#101010' : '#fafaf8')
}

export function saveTheme(theme: string) {
  applyTheme(theme)
  remember('theme', theme)
}
