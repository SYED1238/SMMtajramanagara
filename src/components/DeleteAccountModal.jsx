import React, { useEffect, useRef, useState } from 'react';
import { X, Trash2, AlertTriangle, CheckCircle2, ShieldAlert, Loader2 } from 'lucide-react';
import { useModalScrollLock } from '../utils/scrollLock';

export function DeleteAccountModal({
  open,
  userEmail = '',
  userName = '',
  onConfirmDelete,
  onClose,
}) {
  const [acknowledged, setAcknowledged] = useState(false);
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const pushedHistoryRef = useRef(false);
  const submittingRef = useRef(false);

  useEffect(() => {
    submittingRef.current = submitting;
  }, [submitting]);

  useModalScrollLock(open);

  useEffect(() => {
    if (!open) {
      setAcknowledged(false);
      setReason('');
      setErrorMessage('');
      setSubmitting(false);
      return undefined;
    }

    if (typeof document === 'undefined' || typeof window === 'undefined') return undefined;

    try {
      window.history.pushState({ tajModal: 'delete-account' }, '');
      pushedHistoryRef.current = true;
    } catch {
      pushedHistoryRef.current = false;
    }

    const onKeyDown = (e) => {
      if (e.key === 'Escape' && !submittingRef.current) {
        onClose?.();
      }
    };

    const onPopState = () => {
      if (pushedHistoryRef.current) {
        pushedHistoryRef.current = false;
        if (!submittingRef.current) {
          onClose?.();
        } else {
          try {
            window.history.pushState({ tajModal: 'delete-account' }, '');
            pushedHistoryRef.current = true;
          } catch {}
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('popstate', onPopState);

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('popstate', onPopState);

      if (pushedHistoryRef.current) {
        pushedHistoryRef.current = false;
        if (window.history.state?.tajModal === 'delete-account') {
          try {
            window.history.back();
          } catch {}
        }
      }
    };
  }, [open, onClose]);

  if (!open) return null;

  const handleRequestClose = () => {
    if (submitting) return;
    onClose?.();
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (submitting) return;

    setErrorMessage('');
    if (!acknowledged) {
      setErrorMessage('Please check the confirmation box above before deleting your account.');
      return;
    }

    setSubmitting(true);
    try {
      await onConfirmDelete?.({ reason: reason.trim() });
    } catch (err) {
      setErrorMessage(
        err?.message || 'Unable to delete your account right now. Your session has not been signed out.'
      );
      setSubmitting(false);
    }
  };

  return (
    <div
      data-scroll-lock-overlay="open"
      className="taj-modal-backdrop fixed inset-0 z-50 bg-[#180B10]/65 backdrop-blur-[3px] flex items-end md:items-center justify-center md:p-6"
      onClick={handleRequestClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="delete-account-modal-title"
    >
      <div
        className="w-full md:max-w-[500px] max-h-[90vh] overflow-y-auto bg-[var(--taj-bg)] rounded-t-[28px] md:rounded-[28px] shadow-2xl animate-sheet-up border border-[var(--taj-border)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="md:hidden pt-2.5 flex justify-center">
          <span className="w-10 h-1 rounded-full bg-[var(--taj-border)]" />
        </div>

        {/* Header */}
        <div className="px-5 pt-4 pb-3 flex items-start justify-between gap-3 border-b border-[var(--taj-border)]">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-2xl bg-[#FEE2E2] dark:bg-[#7F1D1D]/40 text-[#DC2626] dark:text-[#FCA5A5] flex items-center justify-center shrink-0">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div>
              <h3
                id="delete-account-modal-title"
                className="text-[17px] font-extrabold text-[var(--taj-ink)] leading-snug"
              >
                Delete SMM Taj Imperia Account
              </h3>
              <p className="text-[11.5px] text-[var(--taj-ink-muted)] mt-0.5">
                {userEmail
                  ? `Signed in as ${userEmail}`
                  : userName
                    ? `Account: ${userName}`
                    : 'Permanent account & personal data removal'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleRequestClose}
            disabled={submitting}
            aria-label="Close delete account modal"
            className="w-8 h-8 rounded-full taj-pill flex items-center justify-center text-[var(--taj-ink)] cursor-pointer disabled:opacity-45"
          >
            <X className="w-4 h-4 stroke-[2.4]" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          {/* Immediate deletion vs Anonymized retention disclosure */}
          <div className="grid grid-cols-1 gap-2.5">
            <div className="rounded-2xl p-3.5 bg-[#FEF2F2] dark:bg-[#7F1D1D]/20 border border-[#FECACA] dark:border-[#991B1B]/50">
              <div className="flex items-center gap-2 text-[12px] font-extrabold text-[#B91C1C] dark:text-[#FCA5A5] mb-1.5">
                <Trash2 className="w-3.5 h-3.5" />
                <span>Permanently Deleted Immediately</span>
              </div>
              <ul className="text-[11.5px] text-[var(--taj-ink)] space-y-1 pl-4 list-disc">
                <li>Your Google sign-in account link and all active sessions.</li>
                <li>Saved profile details, delivery addresses, coordinates, and device caches.</li>
                <li>Live order tracking links and notification request records.</li>
              </ul>
            </div>

            <div className="rounded-2xl p-3.5 bg-[var(--taj-surface)] border border-[var(--taj-border)]">
              <div className="flex items-center gap-2 text-[12px] font-extrabold text-[var(--taj-pine)] dark:text-[#6EE7B7] mb-1.5">
                <ShieldAlert className="w-3.5 h-3.5" />
                <span>Retained Strictly in Anonymized Compliance Form</span>
              </div>
              <p className="text-[11.5px] text-[var(--taj-ink-muted)] leading-relaxed">
                Past orders, payment references, fees, and GST/tax invoices remain archived strictly for
                Indian tax, accounting, and fraud/chargeback compliance with your name, email, phone,
                delivery address, and user ID removed and zero login access.
              </p>
            </div>
          </div>

          {/* Optional reason */}
          <div>
            <label
              htmlFor="inapp-delete-reason"
              className="block text-[11.5px] font-bold text-[var(--taj-ink-muted)] mb-1.5"
            >
              Reason for leaving (optional)
            </label>
            <select
              id="inapp-delete-reason"
              value={reason}
              disabled={submitting}
              onChange={(e) => setReason(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-xl bg-[var(--taj-surface)] border border-[var(--taj-border)] text-[12.5px] text-[var(--taj-ink)] focus:outline-none focus:border-[var(--taj-pine)]"
            >
              <option value="">Prefer not to say</option>
              <option value="no_longer_using">No longer using SMM Taj Imperia</option>
              <option value="privacy_concern">Privacy or data preference</option>
              <option value="created_duplicate">Created a duplicate account</option>
              <option value="other">Other reason</option>
            </select>
          </div>

          {/* Mandatory acknowledgment checkbox */}
          <label
            htmlFor="inapp-delete-confirm"
            className="flex items-start gap-2.5 p-3 rounded-2xl bg-[var(--taj-surface-soft)] border border-[var(--taj-border)] cursor-pointer"
          >
            <input
              id="inapp-delete-confirm"
              type="checkbox"
              checked={acknowledged}
              disabled={submitting}
              onChange={(e) => {
                setAcknowledged(e.target.checked);
                if (errorMessage) setErrorMessage('');
              }}
              className="mt-0.5 w-4 h-4 accent-[#DC2626] shrink-0"
            />
            <span className="text-[12px] font-semibold text-[var(--taj-ink)] leading-snug">
              I understand that deleting my account is permanent and irreversible, and that anonymized
              tax/payment order records will remain retained for legal compliance.
            </span>
          </label>

          {/* Inline Error */}
          {errorMessage && (
            <div
              role="alert"
              className="p-3 rounded-xl bg-[#FEE2E2] dark:bg-[#7F1D1D]/40 border border-[#FCA5A5] dark:border-[#991B1B] text-[#991B1B] dark:text-[#FECACA] text-[12px] font-semibold leading-snug"
            >
              {errorMessage}
            </div>
          )}

          {/* Actions */}
          <div className="flex flex-col-reverse sm:flex-row gap-2 pt-1">
            <button
              type="button"
              onClick={handleRequestClose}
              disabled={submitting}
              className="sm:flex-1 py-3 px-4 rounded-2xl bg-[var(--taj-surface)] border border-[var(--taj-border)] text-[var(--taj-ink)] text-[13px] font-bold cursor-pointer hover:bg-[var(--taj-surface-soft)] disabled:opacity-50"
            >
              Keep My Account
            </button>

            <button
              type="submit"
              disabled={submitting || !acknowledged}
              className="sm:flex-1 py-3 px-4 rounded-2xl bg-[#DC2626] hover:bg-[#B91C1C] text-white text-[13px] font-extrabold flex items-center justify-center gap-2 transition cursor-pointer disabled:opacity-55 disabled:cursor-not-allowed shadow-sm"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Deleting Account...</span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Permanently Delete Account</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
