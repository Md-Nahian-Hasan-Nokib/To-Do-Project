import { Brand, ThemeToggle } from './Brand';

export default function SetupRequired({ theme, onToggleTheme }) {
  return <main className="setup-page">
    <header className="setup-topbar"><Brand /><ThemeToggle theme={theme} onToggle={onToggleTheme} /></header>
    <article className="setup-card">
      <h1>Connect Daylight to Supabase</h1>
      <p className="setup-lede">The app is running but can’t find your Supabase project settings. Add them once to turn on accounts and cloud sync.</p>
      <ol className="setup-steps">
        <li><span className="setup-step-body"><a href="https://supabase.com/dashboard" target="_blank" rel="noreferrer">Create or open your Supabase project</a>, then run <code>supabase/schema.sql</code> in its SQL Editor.</span></li>
        <li><span className="setup-step-body">In the project folder (the one containing <code>package.json</code>), open the local settings file:<pre><code>notepad .env.local</code></pre></span></li>
        <li><span className="setup-step-body">Add your project URL and <strong>publishable key</strong>, save the file, then stop and restart the dev server.<pre><code>VITE_SUPABASE_URL=https://your-project.supabase.co{'\n'}VITE_SUPABASE_ANON_KEY=sb_publishable_your-key</code></pre></span></li>
      </ol>
      <p className="setup-hint">Use the real values from your Supabase dashboard, not these examples. Never put a service-role or secret key in this frontend app.</p>
    </article>
  </main>;
}
