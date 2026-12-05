import React, { useMemo, useState } from 'react';
import { Gift, Copy, Check, Sparkles, ArrowRight, Tag } from 'lucide-react';

export function OffersPage({
  points = 0,
  orders = [],
  storeSettings = {},
  corners = [],
  onApplyCodeInCart,
  onBrowseMenu,
}) {
  const [copiedCode, setCopiedCode] = useState(null);

  const deliveredCount = useMemo(
    () => orders.filter((o) => o && (o.rawStatus === 'delivered' || o.status === 'Delivered')).length,
    [orders]
  );

  const liveOffers = useMemo(() => {
    const list = [];
    const s = storeSettings || {};

    if (s.offerActive !== false) {
      const code = String(s.offerCode || s.offerPromoCode || 'TAJ15').trim().toUpperCase();
      const minOrder = Number(s.offerMinOrder) || 299;
      const isFlat = ['flat', 'fixed', 'amount'].includes(String(s.offerDiscountType || 'percent').toLowerCase());
      const pct = Number(s.offerDiscountPercent) || 15;
      const flatAmt = Number(s.offerDiscountAmount) || 50;
      const badge = isFlat ? `₹${flatAmt} OFF` : `${pct}% OFF`;
      const activeDiscountToken = isFlat ? `₹${flatAmt}` : `${pct}%`;
      const rawTitle = String(s.offerTitle || '').trim();
      const rawSubtext = String(s.offerSubtext || '').trim();
      const titleMatchesLiveRule = rawTitle && rawTitle.includes(activeDiscountToken);
      const subMatchesLiveRule =
        rawSubtext &&
        rawSubtext.includes(activeDiscountToken) &&
        (!/free shipping|free delivery/i.test(rawSubtext) || Boolean(s.offerFreeDelivery));

      if (code) {
        list.push({
          id: `main-${code}`,
          code,
          badge,
          title: titleMatchesLiveRule ? rawTitle : `${badge} on Orders ₹${minOrder}+`,
          desc: subMatchesLiveRule
            ? rawSubtext
            : `Apply ${code} at checkout on orders ₹${minOrder} or above${s.offerFreeDelivery ? ' plus Free Delivery' : ''}.`,
          canApply: true,
        });
      }
    }

    if (s.freeDeliveryEnabled !== false) {
      const freeCode = String(s.freeDeliveryPromoCode || 'FREETAJ').trim().toUpperCase();
      const freeThresh = Number(s.freeDeliveryThreshold) || 349;
      const freePromoMin = Number(s.freeDeliveryPromoMinOrder) || 349;
      list.push({
        id: `free-${freeCode}`,
        code: freeCode,
        badge: 'FREE DELIVERY',
        title: `Free Delivery on Orders ₹${freeThresh}+`,
        desc: `Orders ₹${freeThresh}+ ship free automatically, or apply code ${freeCode} on ₹${freePromoMin}+.`,
        canApply: true,
      });
    }

    if (s.unlockedDealsEnabled) {
      const minOrder = Number(s.unlockedDealsMinOrder) || 299;
      const pct = Number(s.unlockedDealsDiscountPct) || 15;
      list.push({
        id: 'unlocked-deals',
        code: null,
        badge: `AUTO ${pct}% OFF`,
        title: s.unlockedDealsTitle || 'Wholesale Club Deals',
        desc: s.unlockedDealsSubtext || `Automatically unlocked on baskets ₹${minOrder}+ — no coupon needed!`,
        canApply: false,
      });
    }

    if (s.cornersCouponsMasterEnabled !== false) {
      for (const c of corners) {
        if (!c || !c.isEnabledByKitchen || !c.isOpenByCorner) continue;
        if (c.promoAllowed && c.promoCode) {
          const cap = c.promoMaxPercent
            ? `${c.promoMaxPercent}% OFF`
            : c.promoMaxAmount
            ? `Up to ₹${c.promoMaxAmount} OFF`
            : 'CORNER DEAL';
          list.push({
            id: `corner-${c.id}-${c.promoCode}`,
            code: c.promoCode,
            badge: `${c.emoji || '🏪'} ${cap}`,
            title: `${c.name} Partner Offer`,
            desc: `Exclusive discount on dishes from ${c.name}.`,
            canApply: true,
          });
        }
      }
    }

    return list;
  }, [storeSettings, corners]);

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
            {deliveredCount > 0
              ? `Earned from ${deliveredCount} delivered ${deliveredCount === 1 ? 'order' : 'orders'} with SMM Taj Imperia.`
              : 'Place and complete your first order to earn Taj Crown Loyalty points.'}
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

      {liveOffers.length === 0 ? (
        <div className="taj-surface rounded-[22px] p-6 text-center space-y-2">
          <Tag className="w-7 h-7 text-[var(--taj-coral)] mx-auto" />
          <p className="text-[14px] font-extrabold text-[var(--taj-ink)]">No Active Promo Codes Right Now</p>
          <p className="text-[12px] text-[var(--taj-ink-muted)]">
            Check back soon for new SMM Taj Imperia kitchen offers.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          {liveOffers.map((offer) => {
            const isCopied = offer.code && copiedCode === offer.code;
            return (
              <div key={offer.id} className="taj-surface rounded-[22px] p-4 space-y-3 flex flex-col justify-between">
                <div className="space-y-3">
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
                </div>

                <div className="pt-2 border-t border-[var(--taj-border)] flex items-center justify-between gap-2">
                  {offer.code ? (
                    <>
                      <code className="px-3 py-1 rounded-lg bg-[var(--taj-bg)] border border-[var(--taj-border)] text-[12px] font-black tracking-wider text-[var(--taj-ink)]">
                        {offer.code}
                      </code>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleCopy(offer.code)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full taj-pill text-[var(--taj-ink)] text-[11px] font-bold cursor-pointer"
                        >
                          {isCopied ? <Check className="w-3.5 h-3.5 text-[#15803D]" /> : <Copy className="w-3.5 h-3.5" />}
                          <span>{isCopied ? 'Copied' : 'Copy'}</span>
                        </button>
                        {offer.canApply && onApplyCodeInCart && (
                          <button
                            type="button"
                            onClick={() => onApplyCodeInCart(offer.code)}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-[var(--taj-pine)] text-white text-[11px] font-bold cursor-pointer"
                          >
                            <span>Apply</span>
                          </button>
                        )}
                      </div>
                    </>
                  ) : (
                    <span className="text-[11px] font-extrabold text-[#15803D]">
                      ✓ Automatically applied in your Cart
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
