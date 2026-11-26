import { createClient } from '@supabase/supabase-js';

const projectUrl = import.meta.env.VITE_SUPABASE_URL;
const publishableKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

const hasExampleValues = projectUrl?.includes('your-project') || publishableKey?.includes('your-supabase-publishable-key') || publishableKey?.includes('your-key');
const hasSecretKey = publishableKey?.startsWith('sb_secret_');
export const isConfigured = Boolean(projectUrl && publishableKey && !hasExampleValues && !hasSecretKey);

export const supabase = createClient(
  projectUrl || 'https://example.supabase.co',
  publishableKey || 'missing-public-key',
  {
    auth: {
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: true,
    },
  },
);
