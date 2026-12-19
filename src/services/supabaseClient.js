import { createClient } from '@supabase/supabase-js';

const metaEnv = (typeof import.meta !== 'undefined' && import.meta.env) ? import.meta.env : {};
const SUPABASE_URL = String(metaEnv.VITE_SUPABASE_URL || '').trim().replace(/\/+$/, '');
const SUPABASE_ANON_KEY = String(metaEnv.VITE_SUPABASE_ANON_KEY || '').trim();
const R2_PUBLIC_URL = String(metaEnv.VITE_R2_PUBLIC_URL || '').trim().replace(/\/+$/, '');

export const supabase = (SUPABASE_URL && SUPABASE_ANON_KEY)
  ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true
      },
      realtime: {
        params: { eventsPerSecond: 10 }
      }
    })
  : null;

export function isSupabaseConfigured() {
  return Boolean(supabase);
}

export async function signInWithGoogle() {
  if (!supabase) {
    throw new Error('Supabase Auth is not configured.');
  }
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo: typeof window !== 'undefined' ? window.location.origin : undefined
    }
  });
  if (error) throw error;
  return data;
}

export async function signOutCustomer(options = undefined) {
  if (!supabase) return;
  const { error } = options
    ? await supabase.auth.signOut(options)
    : await supabase.auth.signOut();
  if (error) throw error;
}

export async function getCustomerSession() {
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession();
  return data?.session || null;
}

export async function updateCustomerMetadata(patch = {}) {
  if (!supabase || !patch || typeof patch !== 'object') return null;
  try {
    const { data: sessionData } = await supabase.auth.getSession();
    if (!sessionData?.session?.user) return null;
    const { data, error } = await supabase.auth.updateUser({
      data: patch
    });
    if (error) return null;
    return data?.user || null;
  } catch {
    return null;
  }
}

export function subscribeCustomerAuth(callback) {
  if (!supabase || typeof callback !== 'function') {
    return () => {};
  }
  const { data } = supabase.auth.onAuthStateChange((_event, session) => {
    try {
      callback(session || null);
    } catch {}
  });
  return () => {
    try {
      data?.subscription?.unsubscribe();
    } catch {}
  };
}

/**
 * Resolves stored asset paths, full HTTPS URLs, or bare R2 keys to a browser-loadable URL.
 */
export function resolveMediaUrl(rawPath, fallback = '/images/taj-logo.png') {
  const val = String(rawPath || '').trim();
  if (!val) return fallback;
  if (val.startsWith('http://') || val.startsWith('https://') || val.startsWith('data:') || val.startsWith('blob:')) {
    return val;
  }
  if (val.startsWith('/')) {
    return val;
  }
  const cleanKey = val.replace(/^\/+/, '');
  if (R2_PUBLIC_URL) {
    return `${R2_PUBLIC_URL}/${cleanKey}`;
  }
  return `/api/r2-image?key=${encodeURIComponent(cleanKey)}`;
}

/**
 * Subscribes to Postgres changes on a Supabase table and returns a cleanup callback.
 */
export function subscribeTableRealtime(channelName, table, onEvent, filter = undefined) {
  if (!supabase || !table || typeof onEvent !== 'function') {
    return () => {};
  }
  const pgConfig = { event: '*', schema: 'public', table };
  if (filter) pgConfig.filter = filter;

  const channel = supabase
    .channel(`${channelName}-${Date.now()}`)
    .on('postgres_changes', pgConfig, (payload) => {
      try {
        onEvent(payload);
      } catch {}
    })
    .subscribe();

  return () => {
    try {
      supabase.removeChannel(channel);
    } catch {}
  };
}

/**
 * Subscribes to Kitchen-In lightweight stock sync broadcasts ('kitchen_stock_sync')
 * so Customer & Admin portals patch availability in-place with zero full-menu re-fetches.
 */
export function subscribeKitchenStockSync(onStockEvent) {
  if (!supabase || typeof onStockEvent !== 'function') {
    return () => {};
  }
  const channel = supabase
    .channel('kitchen_stock_sync')
    .on('broadcast', { event: 'stock_toggled' }, (evt) => {
      try {
        if (evt?.payload) onStockEvent(evt.payload);
      } catch {}
    })
    .subscribe();

  return () => {
    try {
      supabase.removeChannel(channel);
    } catch {}
  };
}
