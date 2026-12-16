/**
 * Serverless API: Cashfree Webhook Handler
 * POST /api/cashfree-webhook
 * Cryptographically verifies and processes Cashfree payment notifications.
 */
import { verifyCashfreeWebhookSignature, recordVerifiedCashfreePayment, recordVerifiedCashfreeRefund, recordVerifiedCashfreePayoutWebhook } from './_cashfree.js';
import { invalidateRidersListCache } from './admin-store.js';
import { invalidateOrderActionMemoryCache } from './order-action.js';

export const config = {
  api: {
    bodyParser: false
  }
};

async function readRawBody(req) {
  if (typeof req.rawBody === 'string') return req.rawBody;
  if (typeof req.body === 'string') return req.body;
  if (Buffer.isBuffer(req.body)) return req.body.toString('utf8');
  if (req.body && typeof req.body === 'object') return JSON.stringify(req.body);
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  try {
    const signature = req.headers['x-webhook-signature'] || '';
    const timestamp = req.headers['x-webhook-timestamp'] || '';
    
    const rawBody = await readRawBody(req);

    let payload = {};
    try {
      payload = typeof req.body === 'object' && !Buffer.isBuffer(req.body) && req.body !== null
        ? req.body
        : JSON.parse(rawBody || '{}');
    } catch {
      payload = {};
    }
    const env = req.__testEnv || process.env;
    const eventType = String(payload.type || payload.event || '').trim();
    const webhookScope = eventType.toUpperCase().startsWith('TRANSFER_') ? 'payout' : 'pg';

    const isValid = verifyCashfreeWebhookSignature(signature, rawBody, timestamp, req.__testEnv || null, webhookScope);
    if (!isValid) {
      console.warn('[Cashfree Webhook] Invalid signature rejected');
      return res.status(401).json({ error: 'Unauthorized', message: 'Invalid webhook signature' });
    }

    const eventData = payload.data || {};

    // Process payout transfer webhooks (TRANSFER_SUCCESS, TRANSFER_FAILED, TRANSFER_REVERSED, etc.)
    if (eventType.startsWith('TRANSFER_')) {
      const transferObj = eventData.transfer || eventData;
      const transferId = String(transferObj.transfer_id || transferObj.transferId || eventData.transfer_id || eventData.transferId || '');
      const transferStatus = String(transferObj.status || eventData.status || eventType.replace('TRANSFER_', '')).toUpperCase();
      const utr = String(transferObj.transfer_utr || transferObj.utr || eventData.transfer_utr || eventData.utr || '');
      const amount = Number(transferObj.transfer_amount || transferObj.amount || eventData.transfer_amount || eventData.amount || 0);

      const isProdEnv = env?.NODE_ENV === 'production' || env?.ENVIRONMENT === 'production';
      const isTestWebhook = !isProdEnv && env?.NODE_ENV === 'test';

      try {
        const payoutRec = await recordVerifiedCashfreePayoutWebhook({
          transferId,
          transferStatus,
          amount,
          env: req.__testEnv || null,
          sb: (isTestWebhook && req?.sb) ? req.sb : null
        });
        if (payoutRec?.updated) {
          try {
            invalidateRidersListCache();
            invalidateOrderActionMemoryCache({ preserveSyncOrders: true });
          } catch {}
        }
      } catch (payoutErr) {
        console.error('[Cashfree Webhook] Payout update error:', payoutErr?.message);
        return res.status(500).json({
          success: false,
          retryable: true,
          error: 'Payout sync failed',
          message: payoutErr?.message
        });
      }

      return res.status(200).json({
        success: true,
        transferId,
        status: transferStatus,
        utr,
        amount,
        eventType,
        message: 'Payout transfer webhook acknowledged'
      });
    }

    // Process payment success
    if (eventType === 'PAYMENT_SUCCESS_WEBHOOK' || eventType === 'PAYMENT_CAPTURED') {
      const cfOrderId = String(eventData.order?.order_id || '');
      const cfPaymentId = String(eventData.payment?.cf_payment_id || '');
      const paymentAmount = Number(eventData.payment?.payment_amount || 0);
      const paymentStatus = String(eventData.payment?.payment_status || '').toUpperCase();
      const paymentCurrency = String(eventData.payment?.payment_currency || eventData.order?.order_currency || '').trim().toUpperCase();
      const paymentMethod = eventData.payment?.payment_group || 'upi';

      if (paymentStatus && paymentStatus !== 'SUCCESS') {
        return res.status(400).json({
          success: false,
          error: 'Payment not successful',
          message: `Payment status is ${paymentStatus}`
        });
      }

      if (paymentCurrency && paymentCurrency !== 'INR') {
        return res.status(400).json({
          success: false,
          error: 'Unsupported Currency',
          message: `Expected INR currency, received ${paymentCurrency}`
        });
      }

      const cleanOrderId = cfOrderId
        .replace(/^(?:order_|taj_|qb_|doorstep_|midpay_|cf_)+/, '')
        .replace(/_\d{4}$/, '');

      if (!cleanOrderId) {
        return res.status(400).json({ error: 'Invalid Order ID in webhook event' });
      }

      const isProdEnv = env?.NODE_ENV === 'production' || env?.ENVIRONMENT === 'production';
      const isTestWebhook = !isProdEnv && env?.NODE_ENV === 'test';

      // Safe update in Supabase if server-side client is available
      try {
        const recorded = await recordVerifiedCashfreePayment({
          cfOrderId,
          cfPaymentId,
          paymentAmount,
          cleanOrderId,
          env: req.__testEnv || null,
          sb: (isTestWebhook && req?.sb) ? req.sb : null
        });

        if (recorded?.idempotent) {
          return res.status(200).json({
            success: true,
            orderId: cleanOrderId,
            idempotent: true,
            message: 'Duplicate webhook acknowledged. Payment already recorded.'
          });
        }

        if (recorded?.conflictRefundInitiated) {
          try {
            invalidateOrderActionMemoryCache();
          } catch {}
          return res.status(200).json({
            success: true,
            orderId: cleanOrderId,
            conflictRefundInitiated: true,
            conflictReason: recorded.conflictReason,
            message: recorded.conflictReason || 'Order already settled; automatic refund initiated.'
          });
        }

        if (recorded?.amountMismatch) {
          console.warn(`[Cashfree Webhook] Amount discrepancy for order ${cleanOrderId}: paid ${recorded.paymentAmount}, expected ${recorded.orderTotal}`);
          return res.status(400).json({
            error: 'Amount Mismatch',
            message: `Payment amount (${recorded.paymentAmount}) does not match order total (${recorded.orderTotal})`
          });
        }

        if (!recorded?.updated && !recorded?.idempotent) {
          const isTestWithoutDb = Boolean(
            isTestWebhook &&
            !req?.sb &&
            (!process.env?.SUPABASE_URL && !process.env?.VITE_SUPABASE_URL)
          );
          if (!isTestWithoutDb) {
            console.warn(`[Cashfree Webhook] Order ${cleanOrderId} not yet persisted or not updated; requesting Cashfree retry.`);
            return res.status(500).json({
              success: false,
              retryable: true,
              error: 'Order not ready',
              message: `Order ${cleanOrderId} was not updated; retry required.`
            });
          }
        }
        try {
          invalidateOrderActionMemoryCache();
        } catch {}
      } catch (err) {
        console.error('[Cashfree Webhook] Supabase sync failure:', err.message);
        return res.status(500).json({
          success: false,
          retryable: true,
          error: 'Supabase sync failed',
          message: err.message
        });
      }

      return res.status(200).json({
        success: true,
        orderId: cleanOrderId,
        cfPaymentId,
        paymentAmount,
        paymentMethod,
        message: 'Payment verified successfully'
      });
    }

    // Process refund status webhook from Cashfree
    if (eventType === 'REFUND_STATUS_WEBHOOK') {
      const refundObj = eventData.refund || eventData;
      const cfOrderId = String(refundObj.order_id || eventData.order?.order_id || '');
      const cfRefundId = String(refundObj.cf_refund_id || '');
      const refundId = String(refundObj.refund_id || '');
      const refundStatus = String(refundObj.refund_status || '').toUpperCase();
      const refundArn = String(refundObj.refund_arn || refundObj.arn || '');
      const refundAmount = Number(refundObj.refund_amount || 0);

      const cleanOrderId = cfOrderId
        .replace(/^(?:order_|taj_|qb_|doorstep_|midpay_|cf_)+/, '')
        .replace(/_\d{4}$/, '');

      const isProdEnv = env?.NODE_ENV === 'production' || env?.ENVIRONMENT === 'production';
      const isTestWebhook = !isProdEnv && env?.NODE_ENV === 'test';
      let recordedRefund = null;
      try {
        recordedRefund = await recordVerifiedCashfreeRefund({
          cfOrderId,
          cfRefundId,
          refundId,
          refundStatus,
          refundArn,
          refundAmount,
          cleanOrderId,
          env: req.__testEnv || null,
          sb: (isTestWebhook && req?.sb) ? req.sb : null
        });

        if (recordedRefund?.idempotent) {
          return res.status(200).json({
            success: true,
            orderId: cleanOrderId,
            refundId,
            refundStatus,
            idempotent: true,
            message: 'Duplicate or stale refund webhook acknowledged.'
          });
        }

        if (!recordedRefund?.updated) {
          const isTestWithoutDb = Boolean(
            isTestWebhook &&
            !req?.sb &&
            (!process.env?.SUPABASE_URL && !process.env?.VITE_SUPABASE_URL)
          );
          if (!isTestWithoutDb) {
            console.warn(`[Cashfree Webhook] Refund for order ${cleanOrderId} not updated; requesting Cashfree retry.`);
            return res.status(500).json({
              success: false,
              retryable: true,
              error: 'Order refund not ready',
              message: `Order ${cleanOrderId} refund was not updated; retry required.`
            });
          }
        }
        try {
          invalidateOrderActionMemoryCache();
        } catch {}
      } catch (err) {
        console.error('[Cashfree Webhook] Refund sync failure:', err.message);
        return res.status(500).json({
          success: false,
          retryable: true,
          error: 'Refund sync failed',
          message: err.message
        });
      }

      return res.status(200).json({
        success: true,
        orderId: cleanOrderId,
        refundId,
        refundStatus,
        refundArn,
        message: `Refund webhook processed (${refundStatus})`
      });
    }

    // Default acknowledge for other Cashfree events
    return res.status(200).json({ success: true, eventType, message: 'Event acknowledged' });
  } catch (err) {
    console.error('[Cashfree Webhook Error]', err);
    return res.status(500).json({ error: 'Webhook processing error', message: err.message });
  }
}
