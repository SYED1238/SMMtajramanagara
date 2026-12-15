import { createClient } from '@supabase/supabase-js';

let envUrl = '';
let envKey = '';

try {
  if (typeof import.meta !== 'undefined' && import.meta.env) {
    // Strictly scope client environment variables to VITE_ prefix
    envUrl = (import.meta.env.VITE_SUPABASE_URL || '').trim();
    envKey = (import.meta.env.VITE_SUPABASE_ANON_KEY || '').trim();
  }
  if (!envUrl && typeof process !== 'undefined' && process.env) {
    envUrl = (process.env.VITE_SUPABASE_URL || '').trim();
    envKey = (process.env.VITE_SUPABASE_ANON_KEY || '').trim();
  }
} catch (e) {
  console.warn('[SupabaseClient] Could not read environment variables:', e);
}

// Strictly validate URL format and security (HTTPS only, valid origin)
function sanitizeSupabaseUrl(url) {
  if (!url || typeof url !== 'string') return '';
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return '';
    return parsed.origin;
  } catch {
    return '';
  }
}

export const SUPABASE_URL = sanitizeSupabaseUrl(envUrl);
export const SUPABASE_ANON_KEY = (envKey && envKey.trim().length > 15) ? envKey.trim() : '';

const isBrowser = typeof window !== 'undefined';

let client = null;
if (SUPABASE_URL && SUPABASE_ANON_KEY) {
  try {
    client = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: {
        persistSession: isBrowser,
        autoRefreshToken: isBrowser,
        detectSessionInUrl: isBrowser
      }
    });
  } catch (err) {
    console.warn('[SupabaseClient] Failed to initialize client:', err);
    client = null;
  }
}

export const supabase = client;
