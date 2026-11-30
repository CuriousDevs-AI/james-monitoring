export type Theme = '' | 'light' | 'dark'
const KEY = 'jm:theme'   // shared with the classic console

export function getTheme(): Theme {
  try { return (localStorage.getItem(KEY) as Theme) || '' } catch { return '' }
}
export function setTheme(t: Theme) {
  try { if (t) localStorage.setItem(KEY, t); else localStorage.removeItem(KEY) } catch { /* private mode */ }
  if (t) document.documentElement.dataset.theme = t
  else delete document.documentElement.dataset.theme
}
export function nextTheme(t: Theme): Theme { return t === '' ? 'light' : t === 'light' ? 'dark' : '' }
