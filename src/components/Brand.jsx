import { Moon, Sun } from 'lucide-react';

/** The Daylight mark: a sun resting on the horizon, drawn to match the day arc. */
export function BrandMark({ size = 28 }) {
  return <svg className="brand-mark" width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
    <path d="M5 21a11 11 0 0 1 22 0" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
    <circle cx="16" cy="13.5" r="4.2" className="brand-mark-sun" />
    <path d="M3 25.5h26" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
  </svg>;
}

export function Brand({ href = '#home', onDark = false }) {
  return <a className={`brand ${onDark ? 'brand-on-dark' : ''}`} href={href} aria-label="Daylight home">
    <BrandMark />
    <span className="brand-word">daylight</span>
  </a>;
}

export function ThemeToggle({ theme, onToggle, compact = false }) {
  const nextTheme = theme === 'dark' ? 'light' : 'dark';
  return <button className={`icon-button theme-toggle ${compact ? '' : 'with-label'}`} type="button" onClick={onToggle} aria-label={`Switch to ${nextTheme} theme`} title={`Switch to ${nextTheme} theme`}>
    {theme === 'dark' ? <Sun size={17} aria-hidden="true" /> : <Moon size={17} aria-hidden="true" />}
    {!compact && <span>{theme === 'dark' ? 'Light' : 'Dark'}</span>}
  </button>;
}
