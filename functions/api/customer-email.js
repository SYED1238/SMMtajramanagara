/**
 * Cloudflare Pages Function: Customer Welcome & Transactional Email Trigger
 * POST /api/customer-email
 *
 * Security:
 * - action = 'send_welcome' (default): Requires a valid Supabase customer JWT
 *   in Authorization: Bearer <access_token>. Verifies token directly with
 *   Supabase Auth (/auth/v1/user) and enforces a strict 7-day cooldown per email.
 * - action = 'send_test': Strictly gated to authenticated Owner session token
 *   (verifyAdminToken role === 'owner').
 */
import { verifyAdminToken } from './_auth.js';
import { hydrateEnv, isOriginAllowed, jsonResponse } from './_adapter.js';
import {
  getEmailSupabaseCreds,
  isResendTestEnv,
  normalizeCustomerEmail,
  sendWelcomeEmailIfEligible,
  sendViaResend,
  buildWelcomeEmail,
  buildOrderConfirmedEmail,
  buildPaymentReceiptEmail,
  buildDeliveredInvoiceEmail,
  getResendConfig
} from './_resend.js';

async function verifySupabaseCustomerSession(accessToken, env = null) {
  const token = String(accessToken || '').trim();
  if (!token || token.length < 16) {
    return { valid: false, error: 'Missing or invalid Bearer token' };
  }

  const isTest = isResendTestEnv(env);
  if (isTest && typeof env?.__testVerifySupabaseUser === 'function') {
    return env.__testVerifySupabaseUser(token);
  }

  const { supabaseUrl, anonKey, serviceKey } = getEmailSupabaseCreds(env);
  const apiKey = anonKey || serviceKey;
  if (!supabaseUrl || !apiKey) {
    return { valid: false, error: 'Supabase Auth verification is not configured' };
  }

  try {
    const cleanUrl = supabaseUrl.replace(/\/+$/, '');
    const resp = await fetch(`${cleanUrl}/auth/v1/user`, {
      method: 'GET',
      headers: {
        apikey: apiKey,
        Authorization: `Bearer ${token}`
      },
      signal: (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) ? AbortSignal.timeout(4000) : undefined
    });
    if (!resp.ok) {
      return { valid: false, error: 'Invalid or expired customer session' };
    }
    const user = await resp.json().catch(() => null);
    if (!user || !user.id || !user.email) {
      return { valid: false, error: 'Authenticated user has no verified email address' };
    }
    return { valid: true, user };
  } catch (err) {
    return { valid: false, error: err?.message || 'Unable to verify customer session' };
  }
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
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  if (request.method !== 'POST') {
    corsHeaders.set('Allow', 'POST, OPTIONS');
    return jsonResponse({ error: 'Method Not Allowed' }, 405, Object.fromEntries(corsHeaders.entries()));
  }

  try {
    let body = {};
    try {
      const rawText = await request.text();
      if (rawText && rawText.trim()) {
        body = JSON.parse(rawText);
      }
    } catch {
      return jsonResponse({ error: 'Malformed JSON payload' }, 400, Object.fromEntries(corsHeaders.entries()));
    }
    body = body && typeof body === 'object' ? body : {};

    const action = String(body?.action || 'send_welcome').trim();

    if (action === 'send_test') {
      const ownerAuth = verifyAdminToken(request, env, ['owner']);
      if (!ownerAuth.valid) {
        return jsonResponse(
          { error: ownerAuth.error || 'Owner authentication required for test email dispatch' },
          403,
          Object.fromEntries(corsHeaders.entries())
        );
      }

      const recipient = normalizeCustomerEmail(body?.to || body?.email);
      if (!recipient) {
        return jsonResponse(
          { error: 'Valid recipient email address is required' },
          400,
          Object.fromEntries(corsHeaders.entries())
        );
      }

      const template = String(body?.template || 'welcome').trim();
      const cfg = getResendConfig(env);
      const sampleOrder = {
        id: body?.orderId || '#TAJ-TEST01',
        customer_name: body?.customerName || 'SMM Taj Guest',
        customer_email: recipient,
        customer_phone: '9876543210',
        delivery_address: 'Old BM Road, Opp. Railway Station, Ramanagara 562159',
        pickup_code: '1001',
        payment_method: body?.isCashfreePaidReceipt ? 'Online' : 'Cash on Delivery (COD)',
        payment_status: body?.isCashfreePaidReceipt || template === 'payment_receipt' ? 'Paid' : 'Cash on Delivery',
        is_paid_online: Boolean(body?.isCashfreePaidReceipt || template === 'payment_receipt'),
        cf_order_id: 'order_test_resend_check',
        cf_payment_id: 'cf_pay_test_9901',
        total: '₹320',
        cash_collected: template === 'order_delivered_invoice' && !body?.isCashfreePaidReceipt ? 320 : 0,
        delivered_at: Date.now(),
        items: [
          { name: 'Special Chicken Biryani', quantity: 1, price: 220, total: 220 },
          { name: 'Chicken Kabab (Half)', quantity: 1, price: 120, total: 120 }
        ],
        address_details: {
          subtotal: 340,
          discount: 20,
          appliedPromo: 'TAJ20',
          deliveryFee: 0,
          platformFee: 0
        }
      };

      let built;
      if (template === 'order_confirmed') {
        built = buildOrderConfirmedEmail({ order: sampleOrder, appUrl: cfg.appUrl, isCashfreePaidReceipt: Boolean(body?.isCashfreePaidReceipt) });
      } else if (template === 'payment_receipt') {
        built = buildPaymentReceiptEmail({ order: sampleOrder, appUrl: cfg.appUrl });
      } else if (template === 'order_delivered_invoice') {
        built = buildDeliveredInvoiceEmail({ order: sampleOrder, appUrl: cfg.appUrl });
      } else {
        built = buildWelcomeEmail({
          customerName: body?.customerName || 'SMM Taj Partner',
          recipientEmail: recipient,
          appUrl: cfg.appUrl
        });
      }

      const sendRes = await sendViaResend({
        to: recipient,
        subject: built.subject,
        html: built.html,
        text: built.text,
        tags: [{ name: 'type', value: `test_${template}` }],
        env,
        fetchFn: env?.__testFetchFn || null,
        allowTestSend: Boolean(body?.allowTestSend)
      });

      if (!sendRes.success) {
        return jsonResponse(
          { success: false, error: sendRes.error || sendRes.reason || 'Failed to send test email' },
          sendRes.skipped ? 400 : 502,
          Object.fromEntries(corsHeaders.entries())
        );
      }

      return jsonResponse({
        success: true,
        sent: true,
        id: sendRes.id,
        to: recipient,
        template,
        from: cfg.fromEmail
      }, 200, Object.fromEntries(corsHeaders.entries()));
    }

    if (action !== 'send_welcome') {
      return jsonResponse({ error: `Unknown action: ${action}` }, 400, Object.fromEntries(corsHeaders.entries()));
    }

    const authHeader = request.headers.get('authorization') || '';
    const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!bearerMatch) {
      return jsonResponse({ error: 'Unauthorized: Bearer session token required' }, 401, Object.fromEntries(corsHeaders.entries()));
    }

    const sessionCheck = await verifySupabaseCustomerSession(bearerMatch[1], env);
    if (!sessionCheck.valid || !sessionCheck.user) {
      return jsonResponse({ error: sessionCheck.error || 'Unauthorized customer session' }, 401, Object.fromEntries(corsHeaders.entries()));
    }

    const user = sessionCheck.user;
    const customerName =
      user.user_metadata?.full_name ||
      user.user_metadata?.name ||
      user.email.split('@')[0] ||
      'Foodie';

    const result = await sendWelcomeEmailIfEligible({
      email: user.email,
      userId: user.id,
      customerName,
      env,
      sb: env?.__testSupabaseClient || null,
      fetchFn: env?.__testFetchFn || null,
      nowMs: typeof env?.__testNowMs === 'number' ? env.__testNowMs : Date.now(),
      allowTestSend: Boolean(env?.__testAllowSend)
    });

    return jsonResponse(result, 200, Object.fromEntries(corsHeaders.entries()));
  } catch (err) {
    console.error('[CustomerEmail] Error:', err?.message || err);
    return jsonResponse({ error: 'Failed to process email request' }, 500, Object.fromEntries(corsHeaders.entries()));
  }
}
