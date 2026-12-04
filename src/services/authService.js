const SESSION_STORAGE_PREFIX = 'smm_taj_staff_session_';
const VALID_ROLES = ['admin', 'owner', 'rider', 'corner'];

function getStorageKey(role) {
  const cleanRole = VALID_ROLES.includes(role) ? role : 'admin';
  return `${SESSION_STORAGE_PREFIX}${cleanRole}`;
}

export function getAuthSession(role) {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(getStorageKey(role));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.token) return null;
    if (parsed.expiresAt && Date.now() > Number(parsed.expiresAt)) {
      window.localStorage.removeItem(getStorageKey(role));
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function getAuthToken(role) {
  return getAuthSession(role)?.token || '';
}

export function saveAuthSession(role, sessionData) {
  if (typeof window === 'undefined' || !sessionData?.token) return;
  const expiresInMs = (Number(sessionData.expiresIn) || 43200) * 1000;
  const payload = {
    token: sessionData.token,
    role: sessionData.role || role,
    riderPin: sessionData.riderPin || sessionData.rider?.pin || null,
    rider: sessionData.rider || null,
    cornerId: sessionData.cornerId || sessionData.corner?.id || null,
    corner: sessionData.corner || null,
    issuedAt: Date.now(),
    expiresAt: Date.now() + expiresInMs
  };
  try {
    window.localStorage.setItem(getStorageKey(role), JSON.stringify(payload));
  } catch {}
}

export function clearAuthSession(role) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(getStorageKey(role));
  } catch {}
}

export function buildAuthHeaders(role, extraHeaders = {}) {
  const token = getAuthToken(role);
  const headers = { ...extraHeaders };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
    headers['x-admin-token'] = token;
  }
  return headers;
}

export async function loginStaffPin({ pin, portal = 'admin', cornerId = null }) {
  const res = await fetch('/api/admin-auth', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      pin: String(pin || '').trim(),
      portal,
      ...(cornerId ? { cornerId: String(cornerId).trim().toLowerCase() } : {})
    })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.token) {
    const err = new Error(data?.error || 'Invalid PIN or authentication failed');
    err.status = res.status;
    err.payload = data;
    throw err;
  }
  const resolvedRole = VALID_ROLES.includes(data.role) ? data.role : portal;
  // Save under both resolvedRole and portal alias so owner PIN can authenticate Admin or Owner screens cleanly.
  saveAuthSession(resolvedRole, data);
  if (portal && portal !== resolvedRole && (resolvedRole === 'owner' && portal === 'admin')) {
    saveAuthSession(portal, data);
  }
  return data;
}

export async function refreshStaffSession(role) {
  const current = getAuthSession(role);
  if (!current?.token) return null;
  const res = await fetch('/api/admin-auth', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'refresh', token: current.token })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.token) {
    if (res.status === 401) clearAuthSession(role);
    return null;
  }
  saveAuthSession(role, data);
  return getAuthSession(role);
}

export async function ensureFreshSession(role) {
  const session = getAuthSession(role);
  if (!session) return null;
  const remaining = Number(session.expiresAt || 0) - Date.now();
  if (remaining > 0 && remaining < 20 * 60 * 1000) {
    return (await refreshStaffSession(role)) || session;
  }
  return session;
}
