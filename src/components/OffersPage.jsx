import React, { useState } from 'react';
import { Gift, Copy, Check, Sparkles, ArrowRight } from 'lucide-react';
import { PROMO_CODES } from '../data/tajData';

export function OffersPage({ points, onBrowseMenu }) {
  const [copiedCode, setCopiedCode] = useState(null);

  const handleCopy = (code) => {
    navigator.clipboard?.writeText(code).catch(() => {});
    setCopiedCode(code);
    setTimeout(() => {
      setCopiedCode((curr) => (curr === code ? null : curr));
    }, 1800);
  };

  return (
    <div className="max-w-[920px] mx-auto w-full px-3.5 md:px-6 pb-6 md:py-5 space-y-4 animate-pop-in">
      <div className="taj-hero-surface rounded-[26px] p-5 md:p-7 text-white flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <span className="inline-flex items-center gap-1.5 text-[10.5px] font-extrabold uppercase tracking-wider text-[var(--taj-coral)]">
            <Sparkles className="w-3.5 h-3.5" /> Taj Crown Loyalty
          </span>
          <h2 className="text-[22px] md:text-[28px] font-bold mt-1">
            You Have <span className="font-editorial italic text-[var(--taj-coral)]">{points} Pts</span>
          </h2>
          <p className="text-[12px] text-white/80 mt-1">
            Earn points on every bowl &amp; platter ordered directly from SMM Taj Imperia.
          </p>
        </div>

        <button
          type="button"
          onClick={onBrowseMenu}
          className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-full bg-[var(--taj-coral)] text-[var(--taj-plum-deep)] text-[12.5px] font-extrabold shrink-0 cursor-pointer"
        >
          <span>Order &amp; Earn</span>
          <ArrowRight className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
        {PROMO_CODES.map((offer) => {
          const isCopied = copiedCode === offer.code;
          return (
            <div key={offer.code} className="taj-surface rounded-[22px] p-4 space-y-3">
              <div className="flex items-start justify-between gap-2">
                <span className="px-2.5 py-1 rounded-full bg-[var(--taj-coral-soft)] text-[var(--taj-plum)] text-[10.5px] font-extrabold">
                  {offer.badge}
                </span>
                <Gift className="w-4 h-4 text-[var(--taj-coral)]" />
              </div>

              <div>
                <h3 className="text-[15px] font-extrabold text-[var(--taj-ink)]">{offer.title}</h3>
                <p className="text-[11.5px] text-[var(--taj-ink-muted)] mt-1">{offer.desc}</p>
              </div>

              <div className="pt-2 border-t border-[var(--taj-border)] flex items-center justify-between">
                <code className="px-3 py-1 rounded-lg bg-[var(--taj-bg)] border border-[var(--taj-border)] text-[12px] font-black tracking-wider text-[var(--taj-ink)]">
                  {offer.code}
                </code>
                <button
                  type="button"
                  onClick={() => handleCopy(offer.code)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[var(--taj-pine)] text-white text-[11px] font-bold cursor-pointer"
                >
                  {isCopied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{isCopied ? 'Copied' : 'Copy Code'}</span>
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
