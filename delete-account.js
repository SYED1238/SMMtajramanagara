/**
 * Client controller for /delete-account.html & /delete-account
 * Handles:
 * 1. Public web deletion request form (email verification link OR manual support ticket)
 * 2. Signed ?verify_token=... inspection & final permanent confirmation
 */

const CUSTOMER_STORAGE_PREFIXES = [
  'smm-taj-customer-',
  'smm-taj-avatar-',
  'smm-taj-prefs-',
  'smm-taj-favs-',
  'smm-taj-cart-',
  'smm-taj-pending-',
  'smm-taj-tracked-orders-',
  'smm-taj-addresses-',
  'sb-'
];

function clearCustomerLocalBrowserState() {
  try {
    const keysToRemove = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const k = window.localStorage.key(i);
      if (!k || k === 'smm-taj-theme') continue;
      if (CUSTOMER_STORAGE_PREFIXES.some((prefix) => k.startsWith(prefix))) {
        keysToRemove.push(k);
      }
    }
    keysToRemove.forEach((k) => {
      try { window.localStorage.removeItem(k); } catch {}
    });
  } catch {}

  try {
    const sessionKeys = [];
    for (let i = 0; i < window.sessionStorage.length; i += 1) {
      const k = window.sessionStorage.key(i);
      if (k && (k.startsWith('smm_cf_tok_') || k.startsWith('sb-'))) {
        sessionKeys.push(k);
      }
    }
    sessionKeys.forEach((k) => {
      try { window.sessionStorage.removeItem(k); } catch {}
    });
  } catch {}
}

function setStatusBox(el, type, message) {
  if (!el) return;
  el.classList.remove('del-status-success', 'del-status-error', 'del-status-info', 'is-visible');
  if (!message) {
    el.textContent = '';
    return;
  }
  const typeClass =
    type === 'success'
      ? 'del-status-success'
      : type === 'error'
        ? 'del-status-error'
        : 'del-status-info';
  el.classList.add(typeClass, 'is-visible');
  el.textContent = message;
}

async function postDeleteAccountApi(payload) {
  const res = await fetch('/api/delete-account', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });

  let data = {};
  try {
    data = await res.json();
  } catch {
    data = {};
  }

  return {
    ok: res.ok,
    status: res.status,
    retryAfter: res.headers.get('Retry-After'),
    data
  };
}

function initYear() {
  const yearEl = document.getElementById('del-year');
  if (yearEl) {
    yearEl.textContent = String(new Date().getFullYear());
  }
}

function stripVerifyTokenFromUrl() {
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.has('verify_token')) {
      url.searchParams.delete('verify_token');
      window.history.replaceState({}, document.title, url.pathname + url.search + url.hash);
    }
  } catch {}
}

function initVerificationFlow(verifyToken) {
  const section = document.getElementById('verify-token-section');
  const loadingMsg = document.getElementById('verify-loading-msg');
  const validPanel = document.getElementById('verify-valid-panel');
  const maskedEmailEl = document.getElementById('verify-masked-email');
  const expiryNoteEl = document.getElementById('verify-expiry-note');
  const confirmCheckbox = document.getElementById('verify-confirm-checkbox');
  const confirmBtn = document.getElementById('verify-confirm-btn');
  const cancelBtn = document.getElementById('verify-cancel-btn');
  const statusBox = document.getElementById('verify-status-box');
  const backWrap = document.getElementById('verify-back-wrap');
  const resetBtn = document.getElementById('verify-reset-btn');
  const requestSection = document.getElementById('web-request-section');

  if (!section) return;
  section.classList.add('is-visible');
  if (requestSection) {
    requestSection.classList.add('del-hidden');
  }

  const returnToRequestForm = () => {
    stripVerifyTokenFromUrl();
    section.classList.remove('is-visible');
    if (requestSection) {
      requestSection.classList.remove('del-hidden');
      requestSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  if (cancelBtn) cancelBtn.addEventListener('click', returnToRequestForm);
  if (resetBtn) resetBtn.addEventListener('click', returnToRequestForm);

  postDeleteAccountApi({
    action: 'inspect_verify_token',
    verifyToken
  })
    .then(({ ok, data }) => {
      if (loadingMsg) loadingMsg.classList.add('del-hidden');

      if (!ok || !data?.valid) {
        if (backWrap) backWrap.classList.remove('del-hidden');
        setStatusBox(
          statusBox,
          'error',
          data?.error || 'This verification link is invalid, expired, or has already been used.'
        );
        return;
      }

      if (maskedEmailEl && data.maskedEmail) {
        maskedEmailEl.textContent = data.maskedEmail;
      }
      if (expiryNoteEl && data.expiresAt) {
        const formatted = new Date(data.expiresAt).toLocaleString();
        expiryNoteEl.textContent = `(Verification expires: ${formatted})`;
      }
      if (validPanel) validPanel.classList.remove('del-hidden');
    })
    .catch(() => {
      if (loadingMsg) loadingMsg.classList.add('del-hidden');
      if (backWrap) backWrap.classList.remove('del-hidden');
      setStatusBox(
        statusBox,
        'error',
        'Unable to validate your verification link right now. Please check your connection and reload.'
      );
    });

  if (confirmBtn) {
    confirmBtn.addEventListener('click', async () => {
      setStatusBox(statusBox, '', '');

      if (!confirmCheckbox?.checked) {
        setStatusBox(
          statusBox,
          'error',
          'Please check the confirmation box above before confirming permanent deletion.'
        );
        return;
      }

      confirmBtn.disabled = true;
      const originalLabel = confirmBtn.textContent;
      confirmBtn.textContent = 'Deleting Account...';

      try {
        const { ok, data } = await postDeleteAccountApi({
          action: 'confirm_web_deletion',
          verifyToken,
          confirm: true
        });

        if (!ok || !data?.success) {
          setStatusBox(
            statusBox,
            'error',
            data?.error || 'Could not complete deletion. Your account has not been altered.'
          );
          confirmBtn.disabled = false;
          confirmBtn.textContent = originalLabel;
          return;
        }

        clearCustomerLocalBrowserState();
        stripVerifyTokenFromUrl();
        if (validPanel) validPanel.classList.add('del-hidden');
        if (backWrap) backWrap.classList.remove('del-hidden');
        setStatusBox(
          statusBox,
          'success',
          data.message || 'Your SMM Taj Imperia account and personal data have been permanently deleted.'
        );
      } catch {
        setStatusBox(
          statusBox,
          'error',
          'Network error while confirming deletion. Please try again.'
        );
        confirmBtn.disabled = false;
        confirmBtn.textContent = originalLabel;
      }
    });
  }
}

function initWebDeletionForm() {
  const form = document.getElementById('web-deletion-form');
  const emailInput = document.getElementById('del-email');
  const phoneInput = document.getElementById('del-phone');
  const accountIdInput = document.getElementById('del-account-id');
  const reasonSelect = document.getElementById('del-reason');
  const confirmCheckbox = document.getElementById('del-confirm-checkbox');
  const submitBtn = document.getElementById('del-submit-btn');
  const statusEl = document.getElementById('del-form-status');

  if (!form || !submitBtn) return;

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    setStatusBox(statusEl, '', '');

    const email = String(emailInput?.value || '').trim();
    const phone = String(phoneInput?.value || '').trim();
    const accountId = String(accountIdInput?.value || '').trim();
    const reason = String(reasonSelect?.value || '').trim();
    const confirm = Boolean(confirmCheckbox?.checked);

    if (!email && !phone && !accountId) {
      setStatusBox(
        statusEl,
        'error',
        'Please provide your email address, registered phone number, or account ID.'
      );
      return;
    }

    if (!confirm) {
      setStatusBox(
        statusEl,
        'error',
        'Please check the confirmation box acknowledging permanent deletion.'
      );
      return;
    }

    submitBtn.disabled = true;
    const prevLabel = submitBtn.textContent;
    submitBtn.textContent = 'Submitting Request...';

    try {
      const { ok, status, retryAfter, data } = await postDeleteAccountApi({
        action: 'request_web_deletion',
        email,
        phone,
        accountId,
        reason,
        confirm
      });

      if (status === 429) {
        const waitSec = retryAfter || data?.retryAfterSeconds || 'a few';
        setStatusBox(
          statusEl,
          'error',
          data?.error || `Too many requests from this IP address. Please retry after ${waitSec} seconds.`
        );
        return;
      }

      if (!ok || !data?.success) {
        setStatusBox(
          statusEl,
          'error',
          data?.error || 'Could not submit your deletion request. Please verify your details and try again.'
        );
        return;
      }

      form.reset();
      setStatusBox(
        statusEl,
        data.status === 'verification_sent' ? 'success' : 'info',
        data.message || 'Your deletion request has been submitted.'
      );
    } catch {
      setStatusBox(
        statusEl,
        'error',
        'Network error submitting your request. Please try again or email support@smmtajimperia.foodbliz.in.'
      );
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = prevLabel;
    }
  });
}

document.addEventListener('DOMContentLoaded', () => {
  initYear();
  initWebDeletionForm();

  const params = new URLSearchParams(window.location.search);
  const verifyToken = String(params.get('verify_token') || '').trim();
  if (verifyToken) {
    initVerificationFlow(verifyToken);
  }
});
