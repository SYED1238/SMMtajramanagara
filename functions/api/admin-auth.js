/**
 * Cloudflare Pages Function: Admin Authentication Endpoint
 * POST /api/admin-auth
 * Validates the manager PIN against server-side configuration and issues
 * a cryptographically signed HMAC bearer token for privileged operations.
 */
import { verifyAdminPin, createAdminToken, signPayload, verifySignedPayload, getPinRole, safeEqual, signData, authenticateCornerPin, verifyCornerSessionActive, MAX_SESSION_LIFETIME_MS } from './_auth.js';
import { hydrateEnv, isOriginAllowed, jsonResponse } from './_adapter.js';

const FAILED_ATTEMPTS = new Map();
const MAX_ATTEMPTS = 5;
const LOCKOUT_WINDOW_MS = 15 * 60 * 1000;
const COOKIE_NAME = 'taj_auth_rl';

function parseCookies(cookieHeader) {
  if (!cookieHeader || typeof cookieHeader !== 'string') return {};
  const cookies = {};
  cookieHeader.split(';').forEach(c => {
    const idx = c.indexOf('=');
    if (idx > -1) {
      cookies[c.slice(0, idx).trim()] = c.slice(idx + 1).trim();
    }
  });
  return cookies;
}

function getClientIp(request) {
  return request.headers.get('cf-connecting-ip') ||
    request.headers.get('x-real-ip') ||
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    'unknown';
}

function recordFailedAttempt(clientIp, memRecord, cookieRecord, currentCount, now, corsHeaders, env) {
  const newCount = currentCount + 1;
  const firstAttempt = memRecord?.firstAttempt || cookieRecord?.firstAttempt || now;
  const newLockedUntil = newCount >= MAX_ATTEMPTS ? now + LOCKOUT_WINDOW_MS : 0;
  FAILED_ATTEMPTS.set(clientIp, { count: newCount, firstAttempt, lockedUntil: newLockedUntil });

  const maxAge = Math.ceil(LOCKOUT_WINDOW_MS / 1000);
  const signedCookie = signPayload({ ip: clientIp, count: newCount, firstAttempt, lockedUntil: newLockedUntil }, env);
  const isProd = (env && (env.NODE_ENV === 'production' || env.ENVIRONMENT === 'production')) ||
    (typeof process !== 'undefined' && process.env && (process.env.NODE_ENV === 'production' || process.env.ENVIRONMENT === 'production'));
  const secureFlag = isProd ? '; Secure' : '';
  corsHeaders.set('Set-Cookie', `${COOKIE_NAME}=${signedCookie}; HttpOnly; SameSite=Strict${secureFlag}; Path=/api/admin-auth; Max-Age=${maxAge}`);

  return {
    newCount,
    remainingAttempts: Math.max(0, MAX_ATTEMPTS - newCount),
    lockedOut: newCount >= MAX_ATTEMPTS
  };
}

export async function onRequest(context) {
  hydrateEnv(context);
  const { request, env } = context;
  const origin = request.headers.get('origin');

  const corsHeaders = new Headers();
  if (origin && isOriginAllowed(origin, env)) {
    corsHeaders.set('Access-Control-Allow-Origin', origin);
    corsHeaders.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
    corsHeaders.set('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-admin-token');
    corsHeaders.set('Access-Control-Allow-Credentials', 'true');
  }

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  if (request.method !== 'POST') {
    corsHeaders.set('Allow', 'POST, OPTIONS');
    return new Response(JSON.stringify({ error: 'Method not allowed' }), { status: 405, headers: corsHeaders });
  }

  const clientIp = getClientIp(request);
  const cookies = parseCookies(request.headers.get('cookie'));
  const cookiePayload = verifySignedPayload(cookies[COOKIE_NAME], env);

  const now = Date.now();
  let memRecord = FAILED_ATTEMPTS.get(clientIp);
  if (memRecord && now - memRecord.firstAttempt > LOCKOUT_WINDOW_MS) {
    FAILED_ATTEMPTS.delete(clientIp);
    memRecord = null;
  }

  const cookieRecord = (cookiePayload && cookiePayload.ip === clientIp && ((now - cookiePayload.firstAttempt < LOCKOUT_WINDOW_MS) || (cookiePayload.lockedUntil && now < cookiePayload.lockedUntil))) ? cookiePayload : null;
  const currentCount = Math.max(memRecord?.count || 0, cookieRecord?.count || 0);
  const lockedUntil = Math.max(memRecord?.lockedUntil || 0, cookieRecord?.lockedUntil || 0);

  if ((lockedUntil && now < lockedUntil) || currentCount >= MAX_ATTEMPTS) {
    const remainingSecs = Math.max(1, Math.ceil(((lockedUntil || (memRecord?.firstAttempt || now) + LOCKOUT_WINDOW_MS) - now) / 1000));
    corsHeaders.set('Retry-After', String(remainingSecs));
    return new Response(JSON.stringify({
      error: `Too many failed login attempts. Temporarily locked out. Please try again in ${Math.ceil(remainingSecs / 60)} minutes.`,
      lockedOut: true,
      retryAfterSeconds: remainingSecs
    }), { status: 429, headers: corsHeaders });
  }

  let body = {};
  try {
    body = await request.json();
  } catch {
    body = {};
  }

  const isRefresh = body?.action === 'refresh' || Boolean(body?.refreshToken);
  if (isRefresh) {
    const isProdEnv = (env && (env.NODE_ENV === 'production' || env.ENVIRONMENT === 'production')) ||
      (typeof process !== 'undefined' && process.env && (process.env.NODE_ENV === 'production' || process.env.ENVIRONMENT === 'production'));
    const isTestEnv = !isProdEnv && Boolean(
      (env && env.NODE_ENV === 'test') ||
      (typeof process !== 'undefined' && process.env && process.env.NODE_ENV === 'test')
    );
    const authHeader = request.headers.get('authorization');
    const rawToken = body?.token || body?.refreshToken || (authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null) || request.headers.get('x-admin-token');
    if (rawToken && typeof rawToken === 'string' && rawToken.includes('.')) {
      const parts = rawToken.split('.');
      if (parts.length === 2) {
        const [payloadB64, signature] = parts;
        const expectedSignature = signData(payloadB64, env);
        if (safeEqual(signature, expectedSignature)) {
          let payload = null;
          try {
            payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
          } catch {
            payload = null;
          }
          if (payload && ['admin', 'owner', 'rider', 'corner'].includes(payload.role)) {
            const maxRefreshAge = 24 * 60 * 60 * 1000;
            const firstIat = (typeof payload.firstIat === 'number' && payload.firstIat > 0)
              ? payload.firstIat
              : (typeof payload.iat === 'number' && payload.iat > 0 ? payload.iat : 0);
            if (
              typeof payload.iat === 'number' &&
              payload.iat > 0 &&
              (Date.now() - payload.iat < maxRefreshAge) &&
              firstIat > 0 &&
              (Date.now() - firstIat < MAX_SESSION_LIFETIME_MS)
            ) {
              if (payload.role === 'rider') {
                if (!payload.riderPin) {
                  recordFailedAttempt(clientIp, memRecord, cookieRecord, currentCount, now, corsHeaders, env);
                  return jsonResponse({ error: 'Rider session missing rider scope' }, 401, Object.fromEntries(corsHeaders.entries()));
                }
                const supabaseUrl = (env && (env.VITE_SUPABASE_URL || env.SUPABASE_URL)) ||
                  (typeof process !== 'undefined' && process.env && (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL));
                const serviceKey = (env && env.SUPABASE_SERVICE_ROLE_KEY) ||
                  (typeof process !== 'undefined' && process.env && process.env.SUPABASE_SERVICE_ROLE_KEY);
                if (supabaseUrl && serviceKey) {
                  try {
                    const { createClient } = await import('@supabase/supabase-js');
                    const sb = createClient(supabaseUrl, serviceKey);
                    const { data: dbRider, error } = await sb
                      .from('riders')
                      .select('pin, status')
                      .eq('pin', String(payload.riderPin).trim())
                      .maybeSingle();
                    if (error) {
                      return jsonResponse({ error: 'Authentication service temporarily unavailable' }, 503, Object.fromEntries(corsHeaders.entries()));
                    }
                    if (!dbRider || dbRider.status === 'inactive') {
                      recordFailedAttempt(clientIp, memRecord, cookieRecord, currentCount, now, corsHeaders, env);
                      return jsonResponse({ error: 'Rider account is deactivated or no longer exists' }, 401, Object.fromEntries(corsHeaders.entries()));
                    }
                  } catch {
                    return jsonResponse({ error: 'Authentication service temporarily unavailable' }, 503, Object.fromEntries(corsHeaders.entries()));
                  }
                } else if (!isProdEnv && isTestEnv && Array.isArray(body?.simulateDynamicRiders)) {
                  const matched = body.simulateDynamicRiders.find(r => r && String(r.pin).trim() === String(payload.riderPin).trim());
                  if (!matched || matched.status === 'inactive') {
                    recordFailedAttempt(clientIp, memRecord, cookieRecord, currentCount, now, corsHeaders, env);
                    return jsonResponse({ error: 'Rider account is deactivated or no longer exists' }, 401, Object.fromEntries(corsHeaders.entries()));
                  }
                } else if (isProdEnv) {
                  return jsonResponse({ error: 'Authentication service temporarily unavailable' }, 503, Object.fromEntries(corsHeaders.entries()));
                }
              }
              let refreshedCorner = null;
              if (payload.role === 'corner') {
                if (!payload.cornerId) {
                  recordFailedAttempt(clientIp, memRecord, cookieRecord, currentCount, now, corsHeaders, env);
                  return jsonResponse({ error: 'Corner session missing corner scope' }, 401, Object.fromEntries(corsHeaders.entries()));
                }
                const supabaseUrl = (env && (env.VITE_SUPABASE_URL || env.SUPABASE_URL)) ||
                  (typeof process !== 'undefined' && process.env && (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL));
                const serviceKey = (env && env.SUPABASE_SERVICE_ROLE_KEY) ||
                  (typeof process !== 'undefined' && process.env && process.env.SUPABASE_SERVICE_ROLE_KEY);
                const cornerCheck = await verifyCornerSessionActive(payload.cornerId, {
                  supabaseUrl,
                  serviceKey,
                  cornersList: (!isProdEnv && isTestEnv) ? body?.simulateCorners : null
                });
                if (cornerCheck.dbError) {
                  return jsonResponse({ error: 'Authentication service temporarily unavailable' }, 503, Object.fromEntries(corsHeaders.entries()));
                }
                if (!cornerCheck.valid) {
                  recordFailedAttempt(clientIp, memRecord, cookieRecord, currentCount, now, corsHeaders, env);
                  return jsonResponse({ error: 'Corner counter is deactivated or no longer exists' }, 401, Object.fromEntries(corsHeaders.entries()));
                }
                refreshedCorner = cornerCheck.corner;
              }
              const extraPayload = {
                firstIat,
                ...(payload.role === 'rider' && payload.riderPin ? { riderPin: payload.riderPin } : {}),
                ...(payload.role === 'corner' && payload.cornerId ? { cornerId: payload.cornerId } : {})
              };
              const refreshedToken = createAdminToken(undefined, payload.role, env, extraPayload);
              return jsonResponse({
                success: true,
                token: refreshedToken,
                role: payload.role,
                ...(payload.riderPin ? { riderPin: payload.riderPin } : {}),
                ...(payload.role === 'corner' && payload.cornerId ? { cornerId: payload.cornerId, ...(refreshedCorner ? { corner: refreshedCorner } : {}) } : {}),
                expiresIn: 43200
              }, 200, Object.fromEntries(corsHeaders.entries()));
            }
          }
        }
      }
    }
    recordFailedAttempt(clientIp, memRecord, cookieRecord, currentCount, now, corsHeaders, env);
    return jsonResponse({ error: 'Invalid or expired session. Please re-authenticate.' }, 401, Object.fromEntries(corsHeaders.entries()));
  }

  const inputPin = body?.pin;
  if (!inputPin || typeof inputPin !== 'string') {
    return jsonResponse({ error: 'Manager passcode required' }, 400, Object.fromEntries(corsHeaders.entries()));
  }

  const portalHint = String(body?.portal || '').trim().toLowerCase();
  const requestedCornerId = body?.cornerId ? String(body.cornerId).trim().toLowerCase() : null;
  const isProdEnv = (env && (env.NODE_ENV === 'production' || env.ENVIRONMENT === 'production')) ||
    (typeof process !== 'undefined' && process.env && (process.env.NODE_ENV === 'production' || process.env.ENVIRONMENT === 'production'));
  const isTestEnv = !isProdEnv && Boolean(
    (env && env.NODE_ENV === 'test') ||
    (typeof process !== 'undefined' && process.env && process.env.NODE_ENV === 'test')
  );

  let role = portalHint === 'corner' ? null : getPinRole(inputPin, env);
  let dynamicRiderRecord = null;
  let dynamicCornerRecord = null;

  // Always query Supabase public.riders when (portalHint !== 'corner' && (!role || role === 'rider')) so full rider profile is hydrated
  if (portalHint !== 'corner') {
    if (!role || role === 'rider') {
    const supabaseUrl = (env && (env.VITE_SUPABASE_URL || env.SUPABASE_URL)) ||
      (typeof process !== 'undefined' && process.env && (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL));
    const serviceKey = (env && env.SUPABASE_SERVICE_ROLE_KEY) ||
      (typeof process !== 'undefined' && process.env && process.env.SUPABASE_SERVICE_ROLE_KEY);

    if (supabaseUrl && serviceKey) {
      try {
        const { createClient } = await import('@supabase/supabase-js');
        const sb = createClient(supabaseUrl, serviceKey);
        const { data: dbRider, error } = await sb
          .from('riders')
          .select('pin, name, phone, vehicle, status, avatar, avatar_img, max_active_orders, cash_settled_at, payout_paid_at, payout_amount_paid, trips, earnings, cash_handover_status, cash_handover_amount, cash_handover_requested_at')
          .eq('pin', String(inputPin).trim())
          .maybeSingle();

        if (error) {
          if (role === 'rider') {
            return jsonResponse({ error: 'Unable to verify rider account right now' }, 503, Object.fromEntries(corsHeaders.entries()));
          }
        } else if (dbRider && dbRider.status === 'inactive') {
          recordFailedAttempt(clientIp, memRecord, cookieRecord, currentCount, now, corsHeaders, env);
          return jsonResponse({
            error: 'Account is deactivated. Please contact restaurant management.',
            inactive: true
          }, 401, Object.fromEntries(corsHeaders.entries()));
        } else if (dbRider && dbRider.status !== 'inactive') {
          role = 'rider';
          dynamicRiderRecord = dbRider;
        }
      } catch (err) {
        console.warn('[AdminAuth] Error checking dynamic riders table:', err?.message);
        if (role === 'rider') {
          return jsonResponse({ error: 'Unable to verify rider account right now' }, 503, Object.fromEntries(corsHeaders.entries()));
        }
      }
    } else if (!isProdEnv && isTestEnv && body?.simulateDynamicRiders) {
      const dynamicList = body.simulateDynamicRiders;
      const matched = Array.isArray(dynamicList) ? dynamicList.find(r => String(r.pin).trim() === String(inputPin).trim()) : null;
      if (matched) {
        if (matched.status === 'inactive') {
          recordFailedAttempt(clientIp, memRecord, cookieRecord, currentCount, now, corsHeaders, env);
          return jsonResponse({
            error: 'Account is deactivated. Please contact restaurant management.',
            inactive: true
          }, 401, Object.fromEntries(corsHeaders.entries()));
        }
        role = 'rider';
        dynamicRiderRecord = matched;
      }
    }
    }
  }

  // Authenticate Outside Corner PINs when portalHint === 'corner' or no admin/owner/rider matched
  if (portalHint === 'corner' || !role) {
    const supabaseUrl = (env && (env.VITE_SUPABASE_URL || env.SUPABASE_URL)) ||
      (typeof process !== 'undefined' && process.env && (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL));
    const serviceKey = (env && env.SUPABASE_SERVICE_ROLE_KEY) ||
      (typeof process !== 'undefined' && process.env && process.env.SUPABASE_SERVICE_ROLE_KEY);
    const cornerAuth = await authenticateCornerPin(inputPin, {
      cornerId: requestedCornerId,
      supabaseUrl,
      serviceKey,
      cornersList: (!isProdEnv && isTestEnv) ? body?.simulateCorners : null
    });
    if (cornerAuth.matched && cornerAuth.corner) {
      role = 'corner';
      dynamicCornerRecord = cornerAuth.corner;
    }
  }

  if (!role) {
    const { remainingAttempts, lockedOut } = recordFailedAttempt(
      clientIp,
      memRecord,
      cookieRecord,
      currentCount,
      now,
      corsHeaders,
      env
    );
    const errorMsg = remainingAttempts > 0
      ? `Invalid passcode. ${remainingAttempts} attempt${remainingAttempts === 1 ? '' : 's'} remaining.`
      : 'Passcode limit reached. Access temporarily locked for 15 minutes.';

    return jsonResponse({
      error: errorMsg,
      remainingAttempts,
      lockedOut
    }, 401, Object.fromEntries(corsHeaders.entries()));
  }

  // Clear rate limits upon successful login
  FAILED_ATTEMPTS.delete(clientIp);
  const secureFlag = isProdEnv ? '; Secure' : '';
  corsHeaders.set('Set-Cookie', `${COOKIE_NAME}=; HttpOnly; SameSite=Strict${secureFlag}; Path=/api/admin-auth; Max-Age=0`);

  const extraPayload = role === 'rider'
    ? { riderPin: String(inputPin).trim() }
    : (role === 'corner' && dynamicCornerRecord?.id ? { cornerId: dynamicCornerRecord.id } : {});
  const token = createAdminToken(undefined, role, env, extraPayload);
  let safeRiderProfile = null;
  if (role === 'rider') {
    const cleanPinStr = String(inputPin).trim();
    safeRiderProfile = {
      pin: cleanPinStr,
      name: dynamicRiderRecord?.name || 'Delivery Partner',
      phone: dynamicRiderRecord?.phone || '',
      vehicle: dynamicRiderRecord?.vehicle || 'Bike',
      status: dynamicRiderRecord?.status || 'online'
    };
    if (dynamicRiderRecord?.avatar) safeRiderProfile.avatar = dynamicRiderRecord.avatar;
    if (dynamicRiderRecord?.avatar_img || dynamicRiderRecord?.avatarImg) {
      safeRiderProfile.avatarImg = dynamicRiderRecord?.avatar_img || dynamicRiderRecord?.avatarImg;
    }
    const maxActive = dynamicRiderRecord?.max_active_orders ?? dynamicRiderRecord?.maxActiveOrders;
    if (maxActive !== undefined) safeRiderProfile.maxActiveOrders = maxActive;
    if (dynamicRiderRecord?.cash_settled_at !== undefined || dynamicRiderRecord?.cashSettledAt !== undefined) {
      safeRiderProfile.cashSettledAt = dynamicRiderRecord.cash_settled_at ?? dynamicRiderRecord.cashSettledAt;
    }
    if (dynamicRiderRecord?.payout_paid_at !== undefined || dynamicRiderRecord?.payoutPaidAt !== undefined) {
      safeRiderProfile.payoutPaidAt = dynamicRiderRecord.payout_paid_at ?? dynamicRiderRecord.payoutPaidAt;
    }
    if (dynamicRiderRecord?.payout_amount_paid !== undefined || dynamicRiderRecord?.payoutAmountPaid !== undefined) {
      safeRiderProfile.payoutAmountPaid = dynamicRiderRecord.payout_amount_paid ?? dynamicRiderRecord.payoutAmountPaid;
    }
    if (dynamicRiderRecord?.trips !== undefined) safeRiderProfile.trips = dynamicRiderRecord.trips;
    if (dynamicRiderRecord?.earnings !== undefined) safeRiderProfile.earnings = dynamicRiderRecord.earnings;
    if (dynamicRiderRecord?.cash_handover_status || dynamicRiderRecord?.cashHandoverStatus) {
      safeRiderProfile.cashHandoverStatus = dynamicRiderRecord.cash_handover_status || dynamicRiderRecord.cashHandoverStatus;
    }
    if (dynamicRiderRecord?.cash_handover_amount !== undefined || dynamicRiderRecord?.cashHandoverAmount !== undefined) {
      safeRiderProfile.cashHandoverAmount = dynamicRiderRecord.cash_handover_amount ?? dynamicRiderRecord.cashHandoverAmount;
    }
    if (dynamicRiderRecord?.cash_handover_requested_at || dynamicRiderRecord?.cashHandoverRequestedAt) {
      safeRiderProfile.cashHandoverRequestedAt = dynamicRiderRecord.cash_handover_requested_at || dynamicRiderRecord.cashHandoverRequestedAt;
    }
  }

  return jsonResponse({
    success: true,
    token,
    role,
    ...(role === 'rider' ? { riderPin: String(inputPin).trim(), rider: safeRiderProfile } : {}),
    ...(role === 'corner' && dynamicCornerRecord ? { cornerId: dynamicCornerRecord.id, corner: dynamicCornerRecord } : {}),
    expiresIn: 43200
  }, 200, Object.fromEntries(corsHeaders.entries()));
}
