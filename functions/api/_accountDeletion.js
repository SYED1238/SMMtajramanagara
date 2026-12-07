/**
 * Shared Customer Account Deletion & Anonymization Engine (Server-Side Only)
 * Supports:
 * 1. Authenticated in-app deletion (POST /api/delete-account with Bearer JWT + confirm: true)
 * 2. Public web deletion requests with IP rate limiting & non-enumerating responses
 * 3. Signed 24h email verification token inspection & completion
 *
 * Purges auth accounts, active sessions, saved addresses, and deletion-request PII
 * while preserving financial/order records in anonymized form for GST/tax/fraud compliance.
 */
import crypto from 'node:crypto';
import { getSigningSecret, signPayload, verifySignedPayload } from './_auth.js';

const WEB_REQUEST_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const WEB_REQUEST_MAX_PER_IP = 5;
const VERIFY_TOKEN_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const MANUAL_REVIEW_RETENTION_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const DEFAULT_SITE_URL = 'https://smmtaj-ramanagara.foodbliz.in';
const DEFAULT_SUPPORT_EMAIL = 'support@smmtajimperia.foodbliz.in';

const webRequestRateMap = new Map();
const consumedDeletionTokens = new Set();

export const ALLOWED_ORIGINS = [
  'https://smmtaj-ramanagara.foodbliz.in',
  'https://smmtaj-ramanagara.pages.dev',
  'https://smm-taj.foodbliz01.workers.dev',
  'https://smmtaj-ramanagara.motionauralis.workers.dev',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:4173',
  'http://127.0.0.1:4173',
  'http://localhost:3000',
  'http://localhost:8788',
  'http://127.0.0.1:8788'
];

export function isOriginAllowed(origin) {
  if (!origin) return false;
  if (ALLOWED_ORIGINS.includes(origin)) return true;
  try {
    const url = new URL(origin);
    const host = url.hostname.toLowerCase();
    if (
      host === 'smmtaj-ramanagara.foodbliz.in' ||
      host === 'smmtaj-ramanagara.pages.dev' ||
      host.endsWith('.smmtaj-ramanagara.pages.dev') ||
      host === 'smm-taj.foodbliz01.workers.dev' ||
      host === 'smmtaj-ramanagara.motionauralis.workers.dev' ||
      host === 'localhost' ||
      host === '127.0.0.1'
    ) {
      return true;
    }
  } catch {}
  return false;
}

export function resetDeleteAccountRateLimit() {
  webRequestRateMap.clear();
  consumedDeletionTokens.clear();
}

function getEnvValue(env, key) {
  const fromEnv = env && env[key];
  if (fromEnv !== undefined && fromEnv !== null && String(fromEnv).trim() !== '') {
    return String(fromEnv).trim();
  }
  const fromProcess = typeof process !== 'undefined' && process.env ? process.env[key] : undefined;
  if (fromProcess !== undefined && fromProcess !== null && String(fromProcess).trim() !== '') {
    return String(fromProcess).trim();
  }
  return '';
}

function isProdEnv(env = null) {
  return (
    getEnvValue(env, 'NODE_ENV') === 'production' ||
    getEnvValue(env, 'ENVIRONMENT') === 'production'
  );
}

function isTestEnv(env = null) {
  return Boolean(
    getEnvValue(env, 'NODE_ENV') === 'test' ||
    getEnvValue(env, 'ENVIRONMENT') === 'test' ||
    (typeof process !== 'undefined' && process.env && process.env.npm_lifecycle_event === 'test') ||
    (typeof process !== 'undefined' && Array.isArray(process.argv) && process.argv.some((a) => a.includes('test')))
  );
}

function getHeader(headersOrReq, name) {
  if (!headersOrReq) return '';
  const headersObj = headersOrReq.headers ? headersOrReq.headers : headersOrReq;
  if (typeof headersObj.get === 'function') {
    return String(headersObj.get(name) || '').trim();
  }
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headersObj)) {
    if (String(k).toLowerCase() === lower && v !== undefined && v !== null) {
      return Array.isArray(v) ? String(v[0] || '').trim() : String(v).trim();
    }
  }
  return '';
}

export function getClientIp(reqOrHeaders) {
  const cfIp = getHeader(reqOrHeaders, 'cf-connecting-ip');
  if (cfIp) return cfIp;
  const realIp = getHeader(reqOrHeaders, 'x-real-ip');
  if (realIp) return realIp;
  const xff = getHeader(reqOrHeaders, 'x-forwarded-for');
  if (xff) return xff.split(',')[0].trim();
  const remoteAddr = reqOrHeaders?.socket?.remoteAddress || reqOrHeaders?.connection?.remoteAddress || '';
  return String(remoteAddr || '').trim() || 'unknown';
}

function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value || '')).digest('hex');
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function maskEmail(email) {
  const clean = String(email || '').trim().toLowerCase();
  const atIdx = clean.indexOf('@');
  if (atIdx <= 0) return '***';
  const local = clean.slice(0, atIdx);
  const domain = clean.slice(atIdx + 1);
  const head = local.slice(0, Math.min(2, local.length));
  return `${head}${'*'.repeat(Math.max(2, local.length - head.length))}@${domain}`;
}

function extractBearerToken(reqOrHeaders) {
  const authHeader = getHeader(reqOrHeaders, 'authorization');
  if (!authHeader) return '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : '';
}

export function isMissingTableError(err, tableName = '') {
  if (!err) return false;
  const code = String(err.code || '').trim();
  const msg = String(err.message || err.details || err.hint || '').toLowerCase();
  if (code === '42P01' || code === 'PGRST205') return true;
  if (
    tableName &&
    msg.includes(tableName.toLowerCase()) &&
    (msg.includes('does not exist') || msg.includes('schema cache') || msg.includes('could not find'))
  ) {
    return true;
  }
  return false;
}

const PII_ADDRESS_DETAIL_KEYS = new Set([
  'name',
  'customername',
  'customer_name',
  'recipientname',
  'recipient_name',
  'contactname',
  'contact_name',
  'phone',
  'customerphone',
  'customer_phone',
  'contactphone',
  'contact_phone',
  'mobile',
  'altphone',
  'alt_phone',
  'alternatephone',
  'alternate_phone',
  'email',
  'customeremail',
  'customer_email',
  'useremail',
  'user_email',
  'userid',
  'user_id',
  'address',
  'deliveryaddress',
  'delivery_address',
  'fulladdress',
  'full_address',
  'formattedaddress',
  'formatted_address',
  'addressline',
  'address_line',
  'fulltext',
  'flatno',
  'flat_no',
  'houseno',
  'house_no',
  'floor',
  'building',
  'block',
  'street',
  'area',
  'locality',
  'landmark',
  'city',
  'pincode',
  'postalcode',
  'postal_code',
  'zip',
  'lat',
  'lng',
  'latitude',
  'longitude',
  'coords',
  'coordinates',
  'ip',
  'ipaddress',
  'ip_address',
  'useragent',
  'user_agent',
  'deliverynote',
  'delivery_note',
  'instructions',
  'safedropnote',
  'safe_drop_note',
  'note'
]);

/**
 * Strips all customer personal identifiers from orders.address_details JSONB
 * while strictly preserving financial, GST/accounting, distance, prep, and refund fields.
 */
export function scrubOrderAddressDetails(rawDetails) {
  let base = {};
  if (rawDetails && typeof rawDetails === 'object' && !Array.isArray(rawDetails)) {
    base = { ...rawDetails };
  } else if (typeof rawDetails === 'string' && rawDetails.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(rawDetails);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        base = { ...parsed };
      }
    } catch {}
  }

  const cleaned = {};
  for (const [key, val] of Object.entries(base)) {
    if (PII_ADDRESS_DETAIL_KEYS.has(String(key).toLowerCase())) {
      continue;
    }
    cleaned[key] = val;
  }
  cleaned.accountDeleted = true;
  cleaned.anonymizedAt = new Date().toISOString();
  return cleaned;
}

export function createDeletionVerifyToken({ requestId, email, expiresInMs = VERIFY_TOKEN_TTL_MS }, env = null) {
  const now = Date.now();
  const payload = {
    purpose: 'account_deletion_verify',
    requestId: String(requestId || crypto.randomUUID()),
    email: String(email || '').trim().toLowerCase(),
    iat: now,
    exp: now + Number(expiresInMs),
    nonce: crypto.randomBytes(16).toString('hex')
  };
  return signPayload(payload, env);
}

export function verifyDeletionVerifyToken(token, env = null) {
  if (!token || typeof token !== 'string') {
    return { valid: false, error: 'Missing verification token.' };
  }
  const trimmed = token.trim();
  const parts = trimmed.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { valid: false, error: 'Invalid verification token format.' };
  }
  const payload = verifySignedPayload(trimmed, env);
  if (!payload || payload.purpose !== 'account_deletion_verify') {
    return { valid: false, error: 'Invalid or tampered verification link.' };
  }
  if (!payload.email || typeof payload.email !== 'string') {
    return { valid: false, error: 'Invalid verification token payload.' };
  }
  if (typeof payload.exp !== 'number' || Date.now() > payload.exp) {
    return { valid: false, error: 'This deletion verification link has expired (24-hour limit). Please request a new link.' };
  }
  const tokenHash = sha256Hex(trimmed);
  if (consumedDeletionTokens.has(tokenHash) || (payload.nonce && consumedDeletionTokens.has(payload.nonce))) {
    return { valid: false, error: 'This deletion verification link has already been used.' };
  }
  return { valid: true, payload, tokenHash };
}

function checkAndRecordIpRateLimit(ip) {
  const key = String(ip || 'unknown');
  const now = Date.now();
  const cutoff = now - WEB_REQUEST_WINDOW_MS;

  let timestamps = webRequestRateMap.get(key) || [];
  timestamps = timestamps.filter((t) => t > cutoff);

  if (timestamps.length >= WEB_REQUEST_MAX_PER_IP) {
    const oldest = timestamps[0] || now;
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + WEB_REQUEST_WINDOW_MS - now) / 1000));
    webRequestRateMap.set(key, timestamps);
    return { allowed: false, retryAfterSeconds };
  }

  timestamps.push(now);
  webRequestRateMap.set(key, timestamps);

  if (webRequestRateMap.size > 2000) {
    for (const [k, list] of webRequestRateMap.entries()) {
      const active = list.filter((t) => t > cutoff);
      if (active.length === 0) webRequestRateMap.delete(k);
      else webRequestRateMap.set(k, active);
    }
  }

  return { allowed: true, retryAfterSeconds: 0 };
}

function resolveSafeSiteOrigin(reqOrHeaders, requestUrl, env = null) {
  const configured = getEnvValue(env, 'PUBLIC_SITE_URL') || getEnvValue(env, 'SITE_URL');
  if (configured) {
    try {
      const u = new URL(configured);
      if (isOriginAllowed(u.origin)) return u.origin;
    } catch {}
  }

  const originHeader = getHeader(reqOrHeaders, 'origin');
  if (originHeader && isOriginAllowed(originHeader)) {
    return originHeader.replace(/\/+$/, '');
  }

  if (requestUrl) {
    try {
      const u = new URL(requestUrl);
      if (isOriginAllowed(u.origin)) return u.origin;
    } catch {}
  }

  return DEFAULT_SITE_URL;
}

async function sendTransactionalEmail({ to, subject, html, text, env = null, meta = {} }) {
  if (isTestEnv(env) && typeof globalThis.__TEST_ACCOUNT_DELETION_EMAIL_SENDER__ === 'function') {
    await globalThis.__TEST_ACCOUNT_DELETION_EMAIL_SENDER__({ to, subject, html, text, meta });
    return { sent: true, provider: 'test_hook' };
  }

  const supportEmail = getEnvValue(env, 'SUPPORT_EMAIL') || DEFAULT_SUPPORT_EMAIL;
  const resendKey = getEnvValue(env, 'RESEND_API_KEY');
  const fromEmail =
    getEnvValue(env, 'RESEND_FROM_EMAIL') ||
    getEnvValue(env, 'EMAIL_FROM') ||
    `SMM Taj Imperia <${supportEmail}>`;

  if (resendKey) {
    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resendKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          from: fromEmail,
          to: Array.isArray(to) ? to : [to],
          subject,
          html,
          text,
          reply_to: supportEmail
        })
      });
      if (res.ok) {
        return { sent: true, provider: 'resend' };
      }
      const errText = await res.text().catch(() => '');
      console.error(`[DeleteAccount] Resend email error (${res.status}):`, errText.slice(0, 200));
      return { sent: false, provider: 'resend', error: `HTTP ${res.status}` };
    } catch (err) {
      console.error('[DeleteAccount] Resend network error:', err?.message || err);
      return { sent: false, provider: 'resend', error: err?.message || 'network_error' };
    }
  }

  const webhookUrl = getEnvValue(env, 'EMAIL_WEBHOOK_URL') || getEnvValue(env, 'TRANSACTIONAL_EMAIL_WEBHOOK_URL');
  if (webhookUrl) {
    try {
      const webhookSecret = getEnvValue(env, 'EMAIL_WEBHOOK_SECRET');
      const res = await fetch(webhookUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(webhookSecret ? { Authorization: `Bearer ${webhookSecret}` } : {})
        },
        body: JSON.stringify({
          from: fromEmail,
          to: Array.isArray(to) ? to : [to],
          subject,
          html,
          text,
          replyTo: supportEmail,
          meta
        })
      });
      if (res.ok) {
        return { sent: true, provider: 'webhook' };
      }
      return { sent: false, provider: 'webhook', error: `HTTP ${res.status}` };
    } catch (err) {
      return { sent: false, provider: 'webhook', error: err?.message || 'network_error' };
    }
  }

  console.warn('[DeleteAccount] Transactional email provider not configured (RESEND_API_KEY / EMAIL_WEBHOOK_URL missing).');
  return { sent: false, reason: 'email_provider_unconfigured' };
}

async function findAuthUserByEmail(sb, targetEmail) {
  const cleanEmail = String(targetEmail || '').trim().toLowerCase();
  if (!cleanEmail) return null;
  let page = 1;
  const perPage = 1000;
  for (let i = 0; i < 20; i++) {
    const { data, error } = await sb.auth.admin.listUsers({ page, perPage });
    if (error) throw error;
    const users = Array.isArray(data?.users) ? data.users : [];
    const hit = users.find((u) => String(u?.email || '').trim().toLowerCase() === cleanEmail);
    if (hit) return hit;
    if (users.length < perPage || !data?.nextPage) break;
    page += 1;
  }
  return null;
}

async function fetchUserLinkedOrders(sb, { userId, userEmail, verifiedPhone }) {
  const byId = new Map();
  const queries = [];

  if (userId) {
    queries.push(sb.from('orders').select('*').eq('user_id', String(userId)));
  }
  if (userEmail) {
    queries.push(sb.from('orders').select('*').ilike('customer_email', String(userEmail).trim().toLowerCase()));
  }
  if (verifiedPhone) {
    const cleanPh = String(verifiedPhone).replace(/\D/g, '').slice(-10);
    if (cleanPh.length === 10) {
      queries.push(sb.from('orders').select('*').eq('customer_phone', cleanPh));
    }
  }

  for (const q of queries) {
    const { data, error } = await q;
    if (error) throw error;
    for (const row of data || []) {
      if (row?.id) byId.set(row.id, row);
    }
  }

  return Array.from(byId.values());
}

async function deleteUserAddresses(sb, { userId, userEmail }) {
  let deletedCount = 0;

  if (userId) {
    const { data, error } = await sb
      .from('user_addresses')
      .delete()
      .eq('user_id', String(userId))
      .select('id');
    if (error && !isMissingTableError(error, 'user_addresses')) {
      throw error;
    }
    if (Array.isArray(data)) deletedCount += data.length;
  }

  if (userEmail) {
    const cleanEmail = String(userEmail).trim().toLowerCase();
    const { data, error } = await sb
      .from('user_addresses')
      .delete()
      .ilike('user_email', cleanEmail)
      .select('id');
    if (error && !isMissingTableError(error, 'user_addresses')) {
      throw error;
    }
    if (Array.isArray(data)) deletedCount += data.length;
  }

  return deletedCount;
}

async function scrubCodBlocksForUser(sb, { userId }) {
  if (!userId) return;
  const uid = String(userId);
  try {
    const { error: delErr } = await sb
      .from('cod_blocked_customers')
      .delete()
      .eq('block_key', `uid:${uid}`);
    if (delErr && !isMissingTableError(delErr, 'cod_blocked_customers')) {
      throw delErr;
    }

    const { error: updErr } = await sb
      .from('cod_blocked_customers')
      .update({
        user_id: null,
        customer_name: 'Deleted Customer',
        updated_at: new Date().toISOString()
      })
      .eq('user_id', uid);
    if (updErr && !isMissingTableError(updErr, 'cod_blocked_customers')) {
      throw updErr;
    }
  } catch (err) {
    if (!isMissingTableError(err, 'cod_blocked_customers')) {
      throw err;
    }
  }
}

async function scrubAccountDeletionRequests(sb, {
  requestId = null,
  userId = null,
  emailHash = null,
  verifyTokenHash = null,
  requestType = 'in_app'
}) {
  const nowIso = new Date().toISOString();
  const scrubbedPayload = {
    status: 'completed',
    user_id: null,
    email: null,
    email_hash: null,
    phone: null,
    account_identifier: null,
    reason: null,
    verification_token_hash: null,
    ip_hash: null,
    metadata: {},
    completed_at: nowIso,
    updated_at: nowIso
  };

  try {
    let updatedAny = false;
    const matchQueries = [];
    if (requestId) {
      matchQueries.push(sb.from('account_deletion_requests').update(scrubbedPayload).eq('id', String(requestId)).select('id'));
    }
    if (verifyTokenHash) {
      matchQueries.push(sb.from('account_deletion_requests').update(scrubbedPayload).eq('verification_token_hash', verifyTokenHash).select('id'));
    }
    if (userId) {
      matchQueries.push(sb.from('account_deletion_requests').update(scrubbedPayload).eq('user_id', String(userId)).select('id'));
    }
    if (emailHash) {
      matchQueries.push(sb.from('account_deletion_requests').update(scrubbedPayload).eq('email_hash', emailHash).select('id'));
    }

    for (const q of matchQueries) {
      const { data, error } = await q;
      if (error) {
        if (isMissingTableError(error, 'account_deletion_requests')) return;
        throw error;
      }
      if (Array.isArray(data) && data.length > 0) updatedAny = true;
    }

    if (!updatedAny && requestType === 'in_app') {
      const refId = `DEL-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
      const { error: insErr } = await sb.from('account_deletion_requests').insert([
        {
          id: crypto.randomUUID(),
          reference_id: refId,
          request_type: 'in_app',
          ...scrubbedPayload,
          requested_at: nowIso
        }
      ]);
      if (insErr && !isMissingTableError(insErr, 'account_deletion_requests')) {
        console.warn('[DeleteAccount] Audit insert warning:', insErr.message || insErr);
      }
    }
  } catch (err) {
    if (!isMissingTableError(err, 'account_deletion_requests')) {
      console.warn('[DeleteAccount] Request scrub warning:', err?.message || err);
    }
  }
}

async function isRequestTokenAlreadyCompleted(sb, { requestId, tokenHash }) {
  if (!sb) return false;
  try {
    if (requestId) {
      const { data, error } = await sb
        .from('account_deletion_requests')
        .select('id, status')
        .eq('id', String(requestId))
        .maybeSingle();
      if (error) {
        if (isMissingTableError(error, 'account_deletion_requests')) return false;
        return false;
      }
      if (data && data.status === 'completed') return true;
    }
    if (tokenHash) {
      const { data, error } = await sb
        .from('account_deletion_requests')
        .select('id, status')
        .eq('verification_token_hash', tokenHash)
        .maybeSingle();
      if (error) {
        if (isMissingTableError(error, 'account_deletion_requests')) return false;
        return false;
      }
      if (data && data.status === 'completed') return true;
    }
  } catch {}
  return false;
}

async function executeVerifiedAccountDeletion({
  sb,
  user = null,
  userEmail = '',
  userId = null,
  verifiedPhone = null,
  accessToken = '',
  requestType = 'in_app',
  requestId = null,
  verifyTokenHash = null
}) {
  const effectiveUserId = user?.id || userId || null;
  const effectiveEmail = String(user?.email || userEmail || '').trim().toLowerCase() || null;

  // 1. Delete saved delivery addresses linked to this user
  const deletedAddressesCount = await deleteUserAddresses(sb, {
    userId: effectiveUserId,
    userEmail: effectiveEmail
  });

  // 2. Anonymize linked orders in-place (preserving financial totals, items, payment & corner accounting)
  const linkedOrders = await fetchUserLinkedOrders(sb, {
    userId: effectiveUserId,
    userEmail: effectiveEmail,
    verifiedPhone
  });

  let anonymizedOrdersCount = 0;
  for (const order of linkedOrders) {
    const scrubbedDetails = scrubOrderAddressDetails(order.address_details);
    const { error: updErr } = await sb
      .from('orders')
      .update({
        user_id: null,
        customer_name: 'Deleted Customer',
        customer_email: null,
        customer_phone: null,
        delivery_address: 'Removed (Account Deleted)',
        lat: null,
        lng: null,
        tracking_token: null,
        address_details: scrubbedDetails
      })
      .eq('id', order.id);

    if (updErr) throw updErr;
    anonymizedOrdersCount += 1;
  }

  // 3. Scrub UID/name from cod_blocked_customers without breaking phone-based fraud blocks
  await scrubCodBlocksForUser(sb, { userId: effectiveUserId });

  // 4. Revoke active sessions and permanently delete auth.users row
  if (effectiveUserId) {
    if (accessToken && typeof sb.auth?.admin?.signOut === 'function') {
      try {
        await sb.auth.admin.signOut(accessToken, 'global');
      } catch {}
    }

    const { error: delAuthErr } = await sb.auth.admin.deleteUser(effectiveUserId, false);
    if (delAuthErr) {
      const msg = String(delAuthErr.message || '').toLowerCase();
      const status = Number(delAuthErr.status || 0);
      if (!(status === 404 || msg.includes('not found'))) {
        throw delAuthErr;
      }
    }
  }

  // 5. Scrub PII from deletion request / notification log rows
  await scrubAccountDeletionRequests(sb, {
    requestId,
    userId: effectiveUserId,
    emailHash: effectiveEmail ? sha256Hex(effectiveEmail) : null,
    verifyTokenHash,
    requestType
  });

  return {
    deletedAddressesCount,
    anonymizedOrdersCount
  };
}

function getSupabaseCreds(env = null) {
  const supabaseUrl = (getEnvValue(env, 'VITE_SUPABASE_URL') || getEnvValue(env, 'SUPABASE_URL')).replace(/\/+$/, '');
  const serviceKey = getEnvValue(env, 'SUPABASE_SERVICE_ROLE_KEY');
  return { supabaseUrl, serviceKey };
}

export async function handleAccountDeletionRequest({
  method = 'GET',
  req = null,
  headers = {},
  body = {},
  requestUrl = '',
  env = null,
  onMutationSuccess = null
} = {}) {
  const origin = getHeader(req || headers, 'origin');
  const corsHeaders = {
    'Cache-Control': 'no-store, no-cache, must-revalidate'
  };
  if (origin && isOriginAllowed(origin)) {
    corsHeaders['Access-Control-Allow-Origin'] = origin;
    corsHeaders['Access-Control-Allow-Methods'] = 'POST, OPTIONS';
    corsHeaders['Access-Control-Allow-Headers'] = 'Content-Type, Authorization, x-admin-token';
    corsHeaders['Access-Control-Allow-Credentials'] = 'true';
  }

  const upperMethod = String(method || 'GET').toUpperCase();
  if (upperMethod === 'OPTIONS') {
    return { status: 200, headers: corsHeaders, body: null };
  }

  if (upperMethod !== 'POST') {
    return {
      status: 405,
      headers: { ...corsHeaders, Allow: 'POST, OPTIONS' },
      body: { error: 'Method not allowed' }
    };
  }

  const safeBody = (body && typeof body === 'object' && !Array.isArray(body)) ? body : {};
  const rawAction = String(safeBody.action || '').trim();
  const hasVerifyTokenParam = Boolean(safeBody.verifyToken || safeBody.verify_token);
  const bearerToken = extractBearerToken(req || headers);

  let mode = rawAction;
  if (!mode) {
    mode = (hasVerifyTokenParam && !bearerToken) ? 'confirm_web_deletion' : 'delete_authenticated';
  }

  const { supabaseUrl, serviceKey } = getSupabaseCreds(env);
  const supportEmail = getEnvValue(env, 'SUPPORT_EMAIL') || DEFAULT_SUPPORT_EMAIL;

  // =========================================================================
  // MODE 1: AUTHENTICATED IN-APP ACCOUNT DELETION
  // =========================================================================
  if (mode === 'delete_authenticated') {
    if (!bearerToken) {
      return {
        status: 401,
        headers: corsHeaders,
        body: { error: 'Unauthorized: Active customer session Bearer token is required.' }
      };
    }

    if (!supabaseUrl || !serviceKey) {
      return {
        status: 503,
        headers: corsHeaders,
        body: { error: 'Account deletion service is unavailable: missing database service credentials.' }
      };
    }

    try {
      const { createClient } = await import('@supabase/supabase-js');
      const sb = createClient(supabaseUrl, serviceKey);

      const { data: authData, error: authErr } = await sb.auth.getUser(bearerToken);
      const user = authData?.user || null;
      if (authErr || !user || !user.id) {
        return {
          status: 401,
          headers: corsHeaders,
          body: { error: 'Unauthorized: Invalid or expired login session. Please sign in again.' }
        };
      }

      if (safeBody.confirm !== true) {
        return {
          status: 400,
          headers: corsHeaders,
          body: { error: 'Explicit confirmation (confirm: true) is required to permanently delete your account.' }
        };
      }

      const verifiedPhone = user.phone_confirmed_at && user.phone ? user.phone : null;
      const result = await executeVerifiedAccountDeletion({
        sb,
        user,
        userEmail: user.email,
        userId: user.id,
        verifiedPhone,
        accessToken: bearerToken,
        requestType: 'in_app'
      });

      if (typeof onMutationSuccess === 'function') {
        try { await onMutationSuccess(); } catch {}
      }

      return {
        status: 200,
        headers: corsHeaders,
        body: {
          success: true,
          deleted: true,
          anonymizedOrdersCount: result.anonymizedOrdersCount,
          deletedAddressesCount: result.deletedAddressesCount,
          message: 'Your SMM Taj Imperia account has been permanently deleted.'
        }
      };
    } catch (err) {
      console.error('[DeleteAccount] Authenticated deletion failed:', err?.message || err);
      return {
        status: 500,
        headers: corsHeaders,
        body: {
          error: isProdEnv(env)
            ? 'Unable to complete account deletion right now. Please try again or contact support.'
            : (err?.message || 'Unable to complete account deletion.')
        }
      };
    }
  }

  // =========================================================================
  // MODE 2: PUBLIC WEB DELETION REQUEST FORM
  // =========================================================================
  if (mode === 'request_web_deletion') {
    const clientIp = getClientIp(req || headers);
    const rateCheck = checkAndRecordIpRateLimit(clientIp);
    if (!rateCheck.allowed) {
      return {
        status: 429,
        headers: {
          ...corsHeaders,
          'Retry-After': String(rateCheck.retryAfterSeconds)
        },
        body: {
          error: `Too many deletion requests from this IP address. Please wait ${rateCheck.retryAfterSeconds} seconds before trying again.`,
          retryAfterSeconds: rateCheck.retryAfterSeconds
        }
      };
    }

    if (safeBody.confirm !== true) {
      return {
        status: 400,
        headers: corsHeaders,
        body: { error: 'You must check the confirmation box acknowledging permanent account deletion.' }
      };
    }

    const email = String(safeBody.email || '').trim().toLowerCase();
    const rawPhone = String(safeBody.phone || '').trim();
    const phoneDigits = rawPhone.replace(/\D/g, '');
    const accountId = String(safeBody.accountId || safeBody.account_id || safeBody.accountIdentifier || '').trim().slice(0, 128);
    const reason = String(safeBody.reason || '').trim().slice(0, 500);

    if (email && (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 254)) {
      return {
        status: 400,
        headers: corsHeaders,
        body: { error: 'Please enter a valid email address.' }
      };
    }

    if (rawPhone && (phoneDigits.length < 10 || phoneDigits.length > 15)) {
      return {
        status: 400,
        headers: corsHeaders,
        body: { error: 'Please enter a valid phone number (at least 10 digits) or leave it blank.' }
      };
    }

    if (!email && !rawPhone && (!accountId || accountId.length < 4)) {
      return {
        status: 400,
        headers: corsHeaders,
        body: { error: 'Please enter your email address, registered phone number, or account ID.' }
      };
    }

    if ((!supabaseUrl || !serviceKey) && isProdEnv(env)) {
      return {
        status: 503,
        headers: corsHeaders,
        body: { error: 'Account deletion service is temporarily unavailable. Please email ' + supportEmail + '.' }
      };
    }

    let sb = null;
    if (supabaseUrl && serviceKey) {
      const { createClient } = await import('@supabase/supabase-js');
      sb = createClient(supabaseUrl, serviceKey);
    }

    const requestId = crypto.randomUUID();
    const referenceId = `DEL-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    const now = Date.now();
    const ipHash = sha256Hex(`${clientIp}:${getSigningSecret(env)}`);

    if (email) {
      const verifyToken = createDeletionVerifyToken({ requestId, email, expiresInMs: VERIFY_TOKEN_TTL_MS }, env);
      const safeOrigin = resolveSafeSiteOrigin(req || headers, requestUrl, env);
      const verifyUrl = `${safeOrigin}/delete-account.html?verify_token=${encodeURIComponent(verifyToken)}`;

      if (sb) {
        try {
          const { error: insErr } = await sb.from('account_deletion_requests').insert([
            {
              id: requestId,
              reference_id: referenceId,
              request_type: 'email_verification',
              status: 'pending_verification',
              email,
              email_hash: sha256Hex(email),
              phone: phoneDigits || null,
              account_identifier: accountId || null,
              reason: reason || null,
              verification_token_hash: sha256Hex(verifyToken),
              ip_hash: ipHash,
              requested_at: new Date(now).toISOString(),
              expires_at: new Date(now + VERIFY_TOKEN_TTL_MS).toISOString(),
              updated_at: new Date(now).toISOString()
            }
          ]);
          if (insErr && !isMissingTableError(insErr, 'account_deletion_requests')) {
            console.warn('[DeleteAccount] Could not log web verification request:', insErr.message || insErr);
          }
        } catch {}
      }

      const safeRef = escapeHtml(referenceId);
      const safeSupport = escapeHtml(supportEmail);
      const safeVerifyUrl = escapeHtml(verifyUrl);

      await sendTransactionalEmail({
        to: email,
        subject: 'Confirm Account Deletion — SMM Taj Imperia',
        html: `
          <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px; color: #0F172A; border: 1px solid #E2E8F0; border-radius: 16px;">
            <h2 style="margin: 0 0 12px; color: #341320;">Confirm Your SMM Taj Imperia Account Deletion</h2>
            <p style="margin: 0 0 14px; line-height: 1.6;">We received a request to permanently delete the <strong>SMM Taj Imperia</strong> account associated with this email address.</p>
            <p style="margin: 0 0 18px; line-height: 1.6;">Click the button below within <strong>24 hours</strong> to review and confirm permanent deletion. Opening this link alone does not delete your data until you confirm on the page.</p>
            <p style="margin: 0 0 22px;">
              <a href="${safeVerifyUrl}" style="display: inline-block; background: #112A25; color: #FFFFFF; font-weight: 700; text-decoration: none; padding: 12px 22px; border-radius: 999px;">Review &amp; Confirm Deletion</a>
            </p>
            <p style="margin: 0 0 12px; font-size: 13px; color: #475569;">Reference ID: <strong>${safeRef}</strong></p>
            <p style="margin: 0 0 12px; font-size: 13px; color: #475569;">If you did not request this, you can safely ignore this email — your account will remain unchanged.</p>
            <p style="margin: 0; font-size: 12px; color: #64748B;">Privacy Support: <a href="mailto:${safeSupport}">${safeSupport}</a></p>
          </div>
        `,
        text: `Confirm Your SMM Taj Imperia Account Deletion\n\nOpen this 24-hour verification link to confirm permanent deletion:\n${verifyUrl}\n\nReference ID: ${referenceId}\nIf you did not request this, ignore this email.\nPrivacy Support: ${supportEmail}`,
        env,
        meta: { type: 'account_deletion_verification', referenceId }
      });

      // Strictly non-enumerating response: never disclose whether the email exists and never return verifyToken/verifyUrl
      return {
        status: 200,
        headers: corsHeaders,
        body: {
          success: true,
          status: 'verification_sent',
          referenceId,
          message: `If an SMM Taj Imperia account is associated with that email address, we have sent a 24-hour verification link. Open the link to confirm permanent deletion. Reference ID: ${referenceId}.`
        }
      };
    }

    // Non-email / phone-only / account-ID-only request: never auto-delete; log & notify support
    if (sb) {
      try {
        const { error: insErr } = await sb.from('account_deletion_requests').insert([
          {
            id: requestId,
            reference_id: referenceId,
            request_type: 'manual_support_review',
            status: 'pending_manual_review',
            phone: phoneDigits || null,
            account_identifier: accountId || null,
            reason: reason || null,
            ip_hash: ipHash,
            requested_at: new Date(now).toISOString(),
            expires_at: new Date(now + MANUAL_REVIEW_RETENTION_MS).toISOString(),
            updated_at: new Date(now).toISOString()
          }
        ]);
        if (insErr && !isMissingTableError(insErr, 'account_deletion_requests')) {
          console.warn('[DeleteAccount] Could not log manual support request:', insErr.message || insErr);
        }
      } catch {}
    }

    await sendTransactionalEmail({
      to: supportEmail,
      subject: `[Manual Account Deletion Review] ${referenceId} — SMM Taj Imperia`,
      html: `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; padding: 20px;">
          <h2 style="margin: 0 0 10px;">Manual Account Deletion Verification Required</h2>
          <p><strong>Reference ID:</strong> ${escapeHtml(referenceId)}</p>
          <p><strong>Submitted Phone:</strong> ${escapeHtml(phoneDigits || 'Not provided')}</p>
          <p><strong>Submitted Account ID:</strong> ${escapeHtml(accountId || 'Not provided')}</p>
          <p><strong>Reason:</strong> ${escapeHtml(reason || 'Not provided')}</p>
          <p>Verify ownership before processing deletion and scrubbing PII.</p>
        </div>
      `,
      text: `Manual Account Deletion Review Required\nReference ID: ${referenceId}\nSubmitted Phone: ${phoneDigits || 'Not provided'}\nSubmitted Account ID: ${accountId || 'Not provided'}\nReason: ${reason || 'Not provided'}`,
      env,
      meta: { type: 'manual_support_review', referenceId }
    });

    return {
      status: 200,
      headers: corsHeaders,
      body: {
        success: true,
        status: 'pending_support_review',
        referenceId,
        message: `Your deletion request has been logged for manual ownership verification (Reference: ${referenceId}). Our privacy team has been notified. For updates, contact ${supportEmail} with this reference ID.`
      }
    };
  }

  // =========================================================================
  // MODE 3: INSPECT SIGNED ?verify_token=... BEFORE USER CONFIRMS
  // =========================================================================
  if (mode === 'inspect_verify_token') {
    const rawToken = String(safeBody.verifyToken || safeBody.verify_token || '').trim();
    const verified = verifyDeletionVerifyToken(rawToken, env);
    if (!verified.valid) {
      return {
        status: 401,
        headers: corsHeaders,
        body: { valid: false, error: verified.error }
      };
    }

    if (supabaseUrl && serviceKey) {
      try {
        const { createClient } = await import('@supabase/supabase-js');
        const sb = createClient(supabaseUrl, serviceKey);
        const used = await isRequestTokenAlreadyCompleted(sb, {
          requestId: verified.payload.requestId,
          tokenHash: verified.tokenHash
        });
        if (used) {
          return {
            status: 401,
            headers: corsHeaders,
            body: { valid: false, error: 'This deletion verification link has already been used.' }
          };
        }
      } catch {}
    }

    return {
      status: 200,
      headers: corsHeaders,
      body: {
        valid: true,
        maskedEmail: maskEmail(verified.payload.email),
        expiresAt: verified.payload.exp
      }
    };
  }

  // =========================================================================
  // MODE 4: COMPLETE WEB ACCOUNT DELETION USING SIGNED 24H TOKEN
  // =========================================================================
  if (mode === 'confirm_web_deletion') {
    const rawToken = String(safeBody.verifyToken || safeBody.verify_token || '').trim();
    const verified = verifyDeletionVerifyToken(rawToken, env);
    if (!verified.valid) {
      return {
        status: 401,
        headers: corsHeaders,
        body: { error: verified.error }
      };
    }

    if (safeBody.confirm !== true) {
      return {
        status: 400,
        headers: corsHeaders,
        body: { error: 'Explicit confirmation (confirm: true) is required to complete permanent deletion.' }
      };
    }

    if (!supabaseUrl || !serviceKey) {
      return {
        status: 503,
        headers: corsHeaders,
        body: { error: 'Account deletion service is unavailable: missing database service credentials.' }
      };
    }

    try {
      const { createClient } = await import('@supabase/supabase-js');
      const sb = createClient(supabaseUrl, serviceKey);

      const alreadyCompleted = await isRequestTokenAlreadyCompleted(sb, {
        requestId: verified.payload.requestId,
        tokenHash: verified.tokenHash
      });
      if (alreadyCompleted) {
        return {
          status: 401,
          headers: corsHeaders,
          body: { error: 'This deletion verification link has already been used.' }
        };
      }

      const targetEmail = String(verified.payload.email).trim().toLowerCase();
      const matchedUser = await findAuthUserByEmail(sb, targetEmail);
      const verifiedPhone = matchedUser?.phone_confirmed_at && matchedUser?.phone ? matchedUser.phone : null;

      const result = await executeVerifiedAccountDeletion({
        sb,
        user: matchedUser,
        userEmail: targetEmail,
        userId: matchedUser?.id || null,
        verifiedPhone,
        requestType: 'email_verification',
        requestId: verified.payload.requestId,
        verifyTokenHash: verified.tokenHash
      });

      consumedDeletionTokens.add(verified.tokenHash);
      if (verified.payload.nonce) consumedDeletionTokens.add(verified.payload.nonce);
      if (consumedDeletionTokens.size > 5000) {
        consumedDeletionTokens.clear();
      }

      if (typeof onMutationSuccess === 'function') {
        try { await onMutationSuccess(); } catch {}
      }

      return {
        status: 200,
        headers: corsHeaders,
        body: {
          success: true,
          deleted: true,
          anonymizedOrdersCount: result.anonymizedOrdersCount,
          deletedAddressesCount: result.deletedAddressesCount,
          message: 'Your SMM Taj Imperia account and personal data have been permanently deleted.'
        }
      };
    } catch (err) {
      console.error('[DeleteAccount] Web token deletion failed:', err?.message || err);
      return {
        status: 500,
        headers: corsHeaders,
        body: {
          error: isProdEnv(env)
            ? 'Unable to complete account deletion right now. Please try again or contact support.'
            : (err?.message || 'Unable to complete account deletion.')
        }
      };
    }
  }

  return {
    status: 400,
    headers: corsHeaders,
    body: { error: `Unsupported action: ${mode}` }
  };
}
