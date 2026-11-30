import { Monitor, Moon, Sun } from 'lucide-react'
import { useState } from 'react'
import { getTheme, nextTheme, setTheme, type Theme } from '@/lib/theme'
import { IconButton } from './ui'

export function ThemeButton({ className }: { className?: string }) {
  const [t, setT] = useState<Theme>(getTheme)
  const label = t === '' ? 'Theme: system' : t === 'light' ? 'Theme: light' : 'Theme: dark'
  return (
    <IconButton label={label} className={className} onClick={() => { const n = nextTheme(t); setTheme(n); setT(n) }}>
      {t === '' ? <Monitor className="size-4" /> : t === 'light' ? <Sun className="size-4" /> : <Moon className="size-4" />}
    </IconButton>
  )
}
