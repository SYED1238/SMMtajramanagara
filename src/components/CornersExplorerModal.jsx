import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ChevronRight, ShoppingBag, Store, X } from 'lucide-react';
import { DishImage } from './DishImage';
import {
  RESTAURANT_ANCHOR,
  formatCornerDistanceLabel,
  formatCornerPrepChipText,
  getCornerDeliveryBadgeText,
  normalizeKitchenPrepRange,
  normalizePortionVariants,
  resolveCornerPrepTimeRange,
  resolveDishDefaultPrice,
} from '../services/dataService';
import { useModalScrollLock } from '../utils/scrollLock';

function getCornerDishesForStorefront(cornerId, allItems = [], allCategories = []) {
  const targetCid = String(cornerId || '').trim().toLowerCase();
  if (!targetCid) return [];

  const cornerCatIds = new Set();
  for (const cat of allCategories || []) {
    if (String(cat?.cornerId || cat?.corner_id || '').trim().toLowerCase() === targetCid) {
      [cat.id, cat.dbId, cat.slug, cat.name].forEach((rawKey) => {
        const clean = String(rawKey || '').trim().toLowerCase();
        if (clean) cornerCatIds.add(clean);
      });
    }
  }

  return (allItems || []).filter((dish) => {
    const dCid = String(dish?.cornerId || dish?.corner_id || '').trim().toLowerCase();
    if (dCid) return dCid === targetCid;
    const dCat = String(dish?.category || '').trim().toLowerCase();
    return Boolean(dCat && cornerCatIds.has(dCat));
  });
}

function getCornerCategoryTabs(cornerId, cornerDishes = [], allCategories = []) {
  const targetCid = String(cornerId || '').trim().toLowerCase();
  const seen = new Map();

  for (const cat of allCategories || []) {
    if (String(cat?.cornerId || cat?.corner_id || '').trim().toLowerCase() !== targetCid) continue;
    const key = String(cat.id || cat.slug || '').trim();
    if (!key || seen.has(key)) continue;
    seen.set(key, {
      id: key,
      label: cat.label || cat.name || key,
    });
  }

  for (const dish of cornerDishes) {
    const key = String(dish?.category || '').trim();
    if (!key || seen.has(key)) continue;
    seen.set(key, {
      id: key,
      label: dish.categoryName || key,
    });
  }

  return Array.from(seen.values());
}

export function CornersExplorerModal({
  open = false,
  corners = [],
  items = [],
  categories = [],
  storeSettings = null,
  mainCornerImage = '/images/taj-logo.png',
  cart = [],
  cartCount = 0,
  cartTotal = 0,
  anchor = RESTAURANT_ANCHOR,
  initialCornerId = null,
  onClose,
  onSelectDish,
  onQuickAdd,
  onDecrementDish,
  onGoToCart,
  onSelectOutletAndClose,
}) {
  const [mounted, setMounted] = useState(open);
  const [isOpenVisible, setIsOpenVisible] = useState(false);
  const [isAnimating, setIsAnimating] = useState(false);
  const [selectedCornerId, setSelectedCornerId] = useState(initialCornerId || null);
  const [activeDetailCat, setActiveDetailCat] = useState('all');

  const backdropRef = useRef(null);
  const cardRef = useRef(null);
  const scrollBodyRef = useRef(null);
  const dragBarRef = useRef(null);
  const animTimerRef = useRef(null);
  const mountedRef = useRef(open);
  const dragStateRef = useRef({
    tracking: false,
    dragging: false,
    startX: 0,
    startY: 0,
    currentY: 0,
    startTime: 0,
  });

  const finishAnimation = () => {
    if (animTimerRef.current) {
      clearTimeout(animTimerRef.current);
      animTimerRef.current = null;
    }
    setIsAnimating(false);
  };

  useEffect(() => {
    mountedRef.current = mounted;
  }, [mounted]);

  useEffect(() => {
    if (open) {
      mountedRef.current = true;
      setMounted(true);
      setSelectedCornerId(initialCornerId || null);
      setActiveDetailCat('all');
      if (cardRef.current) {
        cardRef.current.style.transform = '';
        cardRef.current.classList.remove('is-dragging');
      }
      if (backdropRef.current) {
        backdropRef.current.style.opacity = '';
      }

      let raf1 = 0;
      let raf2 = 0;
      raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => {
          setIsAnimating(true);
          setIsOpenVisible(true);
          if (animTimerRef.current) clearTimeout(animTimerRef.current);
          animTimerRef.current = window.setTimeout(() => {
            setIsAnimating(false);
            animTimerRef.current = null;
          }, 300);
        });
      });

      return () => {
        window.cancelAnimationFrame(raf1);
        window.cancelAnimationFrame(raf2);
        if (animTimerRef.current) {
          clearTimeout(animTimerRef.current);
          animTimerRef.current = null;
        }
      };
    }

    if (mountedRef.current) {
      setIsAnimating(true);
      setIsOpenVisible(false);
      if (animTimerRef.current) clearTimeout(animTimerRef.current);
      animTimerRef.current = window.setTimeout(() => {
        setIsAnimating(false);
        mountedRef.current = false;
        setMounted(false);
        animTimerRef.current = null;
      }, 300);
    }

    return () => {
      if (animTimerRef.current) {
        clearTimeout(animTimerRef.current);
        animTimerRef.current = null;
      }
    };
  }, [open, initialCornerId]);

  useModalScrollLock(open);

  useEffect(() => {
    if (!open || typeof window === 'undefined') return undefined;

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        onClose?.();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, onClose]);

  useEffect(() => {
    if (!mounted) return undefined;
    const cardEl = cardRef.current;
    if (!cardEl) return undefined;

    const resetDragVisuals = () => {
      cardEl.classList.remove('is-dragging');
      cardEl.style.transform = '';
      if (backdropRef.current) {
        backdropRef.current.style.opacity = '';
      }
    };

    const handleDragInterrupted = () => {
      const ds = dragStateRef.current;
      if (!ds.tracking && !ds.dragging) return;
      ds.tracking = false;
      ds.dragging = false;
      resetDragVisuals();
    };

    const handleVisibilityInterrupted = () => {
      if (typeof document !== 'undefined' && document.hidden) {
        handleDragInterrupted();
      }
    };

    const handleTouchStart = (e) => {
      if (!open || !e.touches || e.touches.length !== 1) return;
      const touch = e.touches[0];
      const inDragBar = Boolean(dragBarRef.current && dragBarRef.current.contains(e.target));
      const inHeader = Boolean(e.target?.closest?.('.corners-modal-header'));
      const scrollEl = scrollBodyRef.current;
      const atTop = !scrollEl || scrollEl.scrollTop <= 0;

      if (!inDragBar && !inHeader && !atTop) {
        dragStateRef.current.tracking = false;
        return;
      }

      dragStateRef.current = {
        tracking: true,
        dragging: false,
        startX: touch.clientX,
        startY: touch.clientY,
        currentY: touch.clientY,
        startTime: Date.now(),
      };
    };

    const handleTouchMove = (e) => {
      const ds = dragStateRef.current;
      if (!ds.tracking || !e.touches || e.touches.length !== 1) return;
      const touch = e.touches[0];
      const dx = touch.clientX - ds.startX;
      const dy = touch.clientY - ds.startY;
      ds.currentY = touch.clientY;

      if (!ds.dragging) {
        if (dy <= 6) {
          if (dy < -8) ds.tracking = false;
          return;
        }
        const scrollEl = scrollBodyRef.current;
        if (scrollEl && scrollEl.scrollTop !== 0) {
          ds.tracking = false;
          return;
        }
        if (dy <= Math.abs(dx) * 1.1) {
          ds.tracking = false;
          return;
        }
        ds.dragging = true;
        cardEl.classList.add('is-dragging');
      }

      if (e.cancelable) {
        e.preventDefault();
      }
      const clampedDy = Math.max(0, Math.min(dy * 0.92, 420));
      cardEl.style.transform = `translate3d(0, ${clampedDy}px, 0)`;
      if (backdropRef.current) {
        backdropRef.current.style.opacity = String(Math.max(0.2, 1 - clampedDy / 380));
      }
    };

    const handleTouchEnd = () => {
      const ds = dragStateRef.current;
      if (!ds.tracking) return;
      const dy = Math.max(0, ds.currentY - ds.startY);
      const elapsed = Math.max(1, Date.now() - ds.startTime);
      const wasDragging = ds.dragging;
      ds.tracking = false;
      ds.dragging = false;

      if (!wasDragging) return;
      resetDragVisuals();

      if (dy > 86 || (dy > 42 && elapsed < 260)) {
        onClose?.();
      }
    };

    cardEl.addEventListener('touchstart', handleTouchStart, { passive: true });
    cardEl.addEventListener('touchmove', handleTouchMove, { passive: false });
    cardEl.addEventListener('touchend', handleTouchEnd, { passive: true });
    cardEl.addEventListener('touchcancel', handleTouchEnd, { passive: true });
    if (typeof window !== 'undefined') {
      window.addEventListener('blur', handleDragInterrupted);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityInterrupted);
    }

    return () => {
      cardEl.removeEventListener('touchstart', handleTouchStart);
      cardEl.removeEventListener('touchmove', handleTouchMove);
      cardEl.removeEventListener('touchend', handleTouchEnd);
      cardEl.removeEventListener('touchcancel', handleTouchEnd);
      if (typeof window !== 'undefined') {
        window.removeEventListener('blur', handleDragInterrupted);
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityInterrupted);
      }
      resetDragVisuals();
    };
  }, [mounted, open, onClose]);

  const fallbackPrep = useMemo(
    () => normalizeKitchenPrepRange(storeSettings),
    [storeSettings]
  );

  const visibleCorners = useMemo(() => {
    const filtered = (corners || []).filter((c) => c && c.id && c.isEnabledByKitchen !== false);
    return filtered.toSorted((a, b) => {
      const aOpen = a.isOpenByCorner !== false ? 0 : 1;
      const bOpen = b.isOpenByCorner !== false ? 0 : 1;
      if (aOpen !== bOpen) return aOpen - bOpen;
      const aOrder = Number(a.sortOrder) || 0;
      const bOrder = Number(b.sortOrder) || 0;
      if (aOrder !== bOrder) return aOrder - bOrder;
      return String(a.name || '').localeCompare(String(b.name || ''));
    });
  }, [corners]);

  const selectedCorner = useMemo(() => {
    if (!selectedCornerId) return null;
    const norm = String(selectedCornerId).trim().toLowerCase();
    return visibleCorners.find((c) => String(c.id).trim().toLowerCase() === norm) || null;
  }, [selectedCornerId, visibleCorners]);

  const selectedCornerDishes = useMemo(() => {
    if (!selectedCorner) return [];
    return getCornerDishesForStorefront(selectedCorner.id, items, categories);
  }, [selectedCorner, items, categories]);

  const detailCategories = useMemo(() => {
    if (!selectedCorner) return [];
    return getCornerCategoryTabs(selectedCorner.id, selectedCornerDishes, categories);
  }, [selectedCorner, selectedCornerDishes, categories]);

  const filteredDetailDishes = useMemo(() => {
    if (activeDetailCat === 'all') return selectedCornerDishes;
    return selectedCornerDishes.filter((d) => String(d.category || '') === activeDetailCat);
  }, [selectedCornerDishes, activeDetailCat]);

  const cartQtyByDishId = useMemo(() => {
    const map = new Map();
    for (const entry of cart || []) {
      const id = entry?.dish?.id;
      if (!id) continue;
      map.set(id, (map.get(id) || 0) + (Number(entry.quantity) || 0));
    }
    return map;
  }, [cart]);

  if (!mounted) return null;

  const selectedPrep = selectedCorner ? resolveCornerPrepTimeRange(selectedCorner, fallbackPrep) : null;
  const selectedDelivery = selectedCorner ? getCornerDeliveryBadgeText(selectedCorner) : '';
  const selectedDistanceLabel = selectedCorner ? formatCornerDistanceLabel(selectedCorner, anchor) : '';

  const openCornerDetail = (cornerId) => {
    setSelectedCornerId(cornerId);
    setActiveDetailCat('all');
    if (scrollBodyRef.current) {
      scrollBodyRef.current.scrollTop = 0;
    }
  };

  return (
    <div
      ref={backdropRef}
      id="corners-explorer-modal"
      data-scroll-lock-overlay={open ? 'open' : 'closed'}
      role="dialog"
      aria-modal="true"
      aria-label="Explore Food Corners"
      className={`corners-modal-backdrop ${isOpenVisible ? 'open' : ''} ${isAnimating ? 'is-animating' : ''}`}
      onClick={() => onClose?.()}
    >
      <div
        ref={cardRef}
        className="corners-modal-card"
        onClick={(e) => e.stopPropagation()}
        onTransitionEnd={(e) => {
          if (e.target === cardRef.current && e.propertyName === 'transform') {
            finishAnimation();
          }
        }}
      >
        <div id="corners-sheet-drag-bar" ref={dragBarRef} className="corners-sheet-drag-bar" aria-hidden="true">
          <span className="corners-sheet-drag-pill" />
        </div>

        <button
          type="button"
          onClick={() => onClose?.()}
          aria-label="Close corners explorer"
          className="corners-modal-close"
        >
          <X className="w-4 h-4 stroke-[2.4]" />
        </button>

        <div ref={scrollBodyRef} className="corners-modal-scroll-body no-scrollbar">
          {!selectedCorner ? (
            <>
              <div className="corners-modal-header">
                <div className="corners-modal-kicker">
                  <Store className="w-3.5 h-3.5" />
                  <span>SMM Taj Partner & Inside Counters</span>
                </div>
                <h3 className="corners-modal-title">Explore Food Corners</h3>
                <p className="corners-modal-sub">
                  Pick a partner outlet or inside counter to order specialty items alongside main kitchen classics.
                </p>
              </div>

              {visibleCorners.length === 0 ? (
                <div className="corners-modal-empty">
                  <div className="corners-modal-empty-icon">🍽️</div>
                  <h4>No Food Corners Active Right Now</h4>
                  <p>All house favorites are ready for you directly inside our Main Kitchen menu.</p>
                  <button
                    type="button"
                    className="corners-modal-browse-main-btn"
                    onClick={() => {
                      onSelectOutletAndClose?.('main');
                      onClose?.();
                    }}
                  >
                    Browse Main Kitchen 🍽️
                  </button>
                </div>
              ) : (
                <div className="corners-modal-list">
                  {visibleCorners.map((corner) => {
                    const isOpen = corner.isOpenByCorner !== false;
                    const dishCount = getCornerDishesForStorefront(corner.id, items, categories).length;
                    const prepRange = resolveCornerPrepTimeRange(corner, fallbackPrep);
                    const prepChip = formatCornerPrepChipText(prepRange);
                    const distLabel = formatCornerDistanceLabel(corner, anchor);
                    const delivText = getCornerDeliveryBadgeText(corner);

                    return (
                      <button
                        key={corner.id}
                        type="button"
                        onClick={() => openCornerDetail(corner.id)}
                        className={`corner-showcase-card ${isOpen ? '' : 'is-closed'}`}
                      >
                        <div className="corner-showcase-media">
                          <DishImage
                            src={corner.image || mainCornerImage}
                            alt={corner.name}
                            emoji={corner.emoji || '🏪'}
                            className="corner-showcase-img"
                          />
                          <div className="corner-showcase-scrim" />
                          <div className="corner-showcase-top-row">
                            <span
                              className={`corner-showcase-type-pill ${
                                corner.cornerType === 'personal' ? 'is-personal' : ''
                              }`}
                            >
                              <span>{corner.cornerType === 'personal' ? '🏠' : '📍'}</span>
                              <span>{distLabel}</span>
                            </span>
                            <span className={`corner-showcase-status-pill ${isOpen ? 'is-open' : 'is-closed'}`}>
                              {isOpen ? 'Open Now' : 'Closed'}
                            </span>
                          </div>
                          <div className="corner-showcase-bottom-row">
                            <span className="corner-showcase-prep-pill">{prepChip}</span>
                            {delivText && <span className="corner-showcase-deliv-pill">{delivText}</span>}
                          </div>
                        </div>

                        <div className="corner-showcase-body">
                          <div className="corner-showcase-text">
                            <h4 className="corner-showcase-name">
                              {corner.emoji ? `${corner.emoji} ${corner.name}` : corner.name}
                            </h4>
                            <div className="corner-showcase-meta">
                              <span>
                                {dishCount} {dishCount === 1 ? 'dish' : 'dishes'}
                              </span>
                              {corner.promoAllowed && corner.promoCode && (
                                <>
                                  <span className="corner-showcase-meta-dot">•</span>
                                  <span className="corner-showcase-promo">Code: {corner.promoCode}</span>
                                </>
                              )}
                            </div>
                          </div>
                          <span className="corner-showcase-open-pill">
                            {isOpen ? 'View Menu' : 'Closed'}
                            <ChevronRight className="w-3.5 h-3.5" />
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </>
          ) : (
            <div>
              <div className="corners-detail-topbar">
                <button
                  type="button"
                  className="corners-detail-back-btn"
                  onClick={() => {
                    setSelectedCornerId(null);
                    setActiveDetailCat('all');
                    if (scrollBodyRef.current) {
                      scrollBodyRef.current.scrollTop = 0;
                    }
                  }}
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>All Corners</span>
                </button>

                {typeof onSelectOutletAndClose === 'function' && (
                  <button
                    type="button"
                    className="corners-detail-back-btn"
                    onClick={() => {
                      onSelectOutletAndClose(selectedCorner.id);
                      onClose?.();
                    }}
                  >
                    <span>Switch Menu Tab</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <div className="corners-detail-hero">
                <DishImage
                  src={selectedCorner.image || mainCornerImage}
                  alt={selectedCorner.name}
                  emoji={selectedCorner.emoji || '🏪'}
                  className="corners-detail-hero-img"
                />
                <div className="corners-detail-hero-scrim" />
                <div className="corners-detail-hero-content">
                  <div className="corners-detail-title-row">
                    <h3 className="corners-detail-name">
                      {selectedCorner.emoji ? `${selectedCorner.emoji} ${selectedCorner.name}` : selectedCorner.name}
                    </h3>
                    <span
                      className={`corner-showcase-status-pill ${
                        selectedCorner.isOpenByCorner !== false ? 'is-open' : 'is-closed'
                      }`}
                    >
                      {selectedCorner.isOpenByCorner !== false ? 'Open Now' : 'Closed'}
                    </span>
                  </div>
                  <div className="corners-detail-meta-chips">
                    <span className="corners-detail-chip is-prep">
                      {formatCornerPrepChipText(selectedPrep)}
                    </span>
                    <span className="corners-detail-chip">{selectedDistanceLabel}</span>
                    {selectedDelivery && <span className="corners-detail-chip">{selectedDelivery}</span>}
                    {selectedCorner.promoAllowed && selectedCorner.promoCode && (
                      <span className="corners-detail-chip">Promo: {selectedCorner.promoCode}</span>
                    )}
                  </div>
                </div>
              </div>

              {detailCategories.length > 0 && (
                <div className="corners-detail-cats">
                  <button
                    type="button"
                    onClick={() => setActiveDetailCat('all')}
                    className={`corners-cat-pill ${activeDetailCat === 'all' ? 'active' : ''}`}
                  >
                    All ({selectedCornerDishes.length})
                  </button>
                  {detailCategories.map((cat) => (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => setActiveDetailCat(cat.id)}
                      className={`corners-cat-pill ${activeDetailCat === cat.id ? 'active' : ''}`}
                    >
                      {cat.label}
                    </button>
                  ))}
                </div>
              )}

              {filteredDetailDishes.length === 0 ? (
                <div className="corners-detail-empty">
                  No dishes available in this category right now.
                </div>
              ) : (
                <div className="corners-detail-dishes">
                  {filteredDetailDishes.map((dish) => {
                    const qty = cartQtyByDishId.get(dish.id) || 0;
                    const isAvailable = dish.inStockNow !== false;
                    const displayPrice = resolveDishDefaultPrice(dish);
                    const originalPrice = Number(dish.originalPrice || dish.mrp || 0);
                    const pv = normalizePortionVariants(dish.portionVariants ?? dish.portion_variants);
                    const hasPortions = Boolean((pv && pv.enabled) || (Array.isArray(dish.portions) && dish.portions.length > 1));

                    return (
                      <div
                        key={dish.id}
                        className={`corner-dish-row ${isAvailable ? '' : 'is-unavailable'}`}
                      >
                        <div
                          role="button"
                          tabIndex={0}
                          className="corner-dish-tap-area"
                          onClick={() => onSelectDish?.(dish)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              onSelectDish?.(dish);
                            }
                          }}
                        >
                          <div className="corner-dish-thumb-wrap">
                            <DishImage
                              src={dish.image || selectedCorner.image || mainCornerImage}
                              alt={dish.name}
                              emoji={dish.emoji || selectedCorner.emoji || '🍽️'}
                              className="corner-dish-thumb"
                            />
                          </div>
                          <div className="corner-dish-info">
                            {dish.badge && <span className="corner-dish-badge">{dish.badge}</span>}
                            <h4 className="corner-dish-name">{dish.name}</h4>
                            <div className="corner-dish-sub">
                              <span>{dish.isVeg !== false ? '🟢 Veg' : '🔴 Non-Veg'}</span>
                              {hasPortions && (
                                <>
                                  <span>•</span>
                                  <span>Half / Full</span>
                                </>
                              )}
                              {!isAvailable && (
                                <>
                                  <span>•</span>
                                  <span className="text-red-300">{dish.stockReason || 'Unavailable'}</span>
                                </>
                              )}
                            </div>
                            <div className="corner-dish-price-row">
                              <span className="corner-dish-price">₹{Math.round(displayPrice)}</span>
                              {originalPrice > displayPrice && (
                                <span className="corner-dish-strike">₹{Math.round(originalPrice)}</span>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="corner-dish-action-col">
                          {!isAvailable ? (
                            <button
                              type="button"
                              onClick={() => onQuickAdd?.(dish)}
                              className="corner-dish-add-btn is-disabled"
                            >
                              Sold Out
                            </button>
                          ) : qty > 0 ? (
                            <div className="corner-dish-stepper">
                              <button
                                type="button"
                                aria-label={`Decrease quantity of ${dish.name}`}
                                onClick={() => onDecrementDish?.(dish.id)}
                                className="corner-dish-step-btn"
                              >
                                −
                              </button>
                              <span className="corner-dish-step-qty">{qty}</span>
                              <button
                                type="button"
                                aria-label={`Increase quantity of ${dish.name}`}
                                onClick={() => onQuickAdd?.(dish)}
                                className="corner-dish-step-btn"
                              >
                                +
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => onQuickAdd?.(dish)}
                              className="corner-dish-add-btn"
                            >
                              Add +
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {cartCount > 0 && (
          <div className="corners-modal-cart-bar">
            <div className="corners-modal-cart-info">
              <span className="corners-modal-cart-count">
                {cartCount} {cartCount === 1 ? 'item' : 'items'} in bag
              </span>
              <span className="corners-modal-cart-total">₹{Math.round(cartTotal)}</span>
            </div>
            <button
              type="button"
              onClick={() => onGoToCart?.()}
              className="corners-modal-cart-btn"
            >
              <ShoppingBag className="w-4 h-4" />
              <span>View Cart</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
