import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  X,
  Heart,
  Clock,
  Flame,
  Wheat,
  Sparkles,
  Droplets,
  Minus,
  Plus,
  ShoppingBag,
} from 'lucide-react';
import { DishImage } from './DishImage';
import {
  normalizePortionVariants,
  resolveDishDetailPresentation,
  resolveDishPortion,
} from '../services/dataService';
import { useModalScrollLock } from '../utils/scrollLock';

export function DishDetailModal({
  dish,
  initialPortion = null,
  defaultSpice = 'Balanced Taj',
  isFavorite = false,
  onToggleFavorite,
  onClose,
  onAddToCart,
}) {
  const unavailable = dish.inStockNow === false;
  const scrollBodyRef = useRef(null);
  const instructionsList = Array.isArray(dish.instructions) ? dish.instructions : [];
  const rawObjectIngredients = useMemo(
    () => (Array.isArray(dish.ingredients) ? dish.ingredients.filter((ing) => ing && typeof ing === 'object') : []),
    [dish.ingredients]
  );

  const presentation = useMemo(() => resolveDishDetailPresentation(dish), [dish]);

  const customSpiceOpts = dish.detailOptions?.spiceOptions ?? dish.detail_options?.spiceOptions;
  const dbSpiceLevels = Array.isArray(dish.spiceLevels) ? dish.spiceLevels : [];
  const effectiveSpiceList = presentation.showSpice
    ? (Array.isArray(customSpiceOpts) && customSpiceOpts.length > 0
        ? customSpiceOpts
        : (dbSpiceLevels.length > 0 ? dbSpiceLevels : presentation.spices))
    : [];

  const effectiveSauceList = presentation.showSauce ? presentation.sauces : [];

  const pv = normalizePortionVariants(dish.portionVariants ?? dish.portion_variants);
  const hasHalfFull = Boolean(pv && pv.enabled && Array.isArray(pv.portions) && pv.portions.length === 2);
  const portionsList = hasHalfFull
    ? pv.portions.map((p) => ({
        ...p,
        id: p.key,
        isUnifiedPortion: true,
      }))
    : (Array.isArray(dish.portions) ? dish.portions : []);

  const [activeSegment, setActiveSegment] = useState('ingredients');
  const [expandedDesc, setExpandedDesc] = useState(false);
  const [selectedPortion, setSelectedPortion] = useState(() => {
    const reqKey = initialPortion?.key || initialPortion?.id;
    const explicit = reqKey
      ? portionsList.find((p) => (p.id === reqKey || p.key === reqKey) && (!p.isUnifiedPortion || p.inStock !== false))
      : null;
    if (explicit) return explicit;
    if (hasHalfFull) {
      const preferred = resolveDishPortion(dish, '', '', { preferInStock: true })?.portion;
      if (preferred) {
        return portionsList.find((p) => p.key === preferred.key) || portionsList[0];
      }
    }
    return portionsList[0] || null;
  });

  const [selectedSpice, setSelectedSpice] = useState(() => {
    if (!presentation.showSpice || effectiveSpiceList.length === 0) return '';
    const matched = effectiveSpiceList.find((s) => s === defaultSpice);
    return matched || effectiveSpiceList[0] || '';
  });

  const [selectedSauce, setSelectedSauce] = useState(() => {
    if (!presentation.showSauce || effectiveSauceList.length === 0) return '';
    return effectiveSauceList[0] || '';
  });

  const [quantity, setQuantity] = useState(1);

  const [ingredientQtys, setIngredientQtys] = useState(() => {
    const map = {};
    rawObjectIngredients.forEach((ing) => {
      map[ing.id] = ing.defaultQty ?? 1;
    });
    return map;
  });

  useModalScrollLock(Boolean(dish));

  useEffect(() => {
    if (scrollBodyRef.current) {
      scrollBodyRef.current.scrollTop = 0;
    }
  }, [dish?.id]);

  const adjustIngredient = (ing, delta) => {
    const maxQ = Number.isFinite(Number(ing.maxQty)) ? Number(ing.maxQty) : 5;
    setIngredientQtys((prev) => {
      const next = Math.max(0, Math.min(maxQ, (prev[ing.id] ?? ing.defaultQty ?? 1) + delta));
      return { ...prev, [ing.id]: next };
    });
  };

  const handleAddAllExtras = () => {
    setIngredientQtys((prev) => {
      const updated = { ...prev };
      rawObjectIngredients.forEach((ing) => {
        updated[ing.id] = Math.max(1, (ing.defaultQty ?? 1) + (ing.extraPrice > 0 ? 1 : 0));
      });
      return updated;
    });
  };

  const extraIngredientsCost = useMemo(() => {
    if (!presentation.showIngredients || rawObjectIngredients.length === 0) return 0;
    return rawObjectIngredients.reduce((sum, ing) => {
      const current = ingredientQtys[ing.id] ?? ing.defaultQty ?? 1;
      const base = ing.defaultQty ?? 1;
      const addedCount = Math.max(0, current - base);
      return sum + addedCount * (ing.extraPrice || 0);
    }, 0);
  }, [presentation.showIngredients, rawObjectIngredients, ingredientQtys]);

  const unitPrice = useMemo(() => {
    if (selectedPortion?.isUnifiedPortion) {
      return Number(selectedPortion.price || dish.price) + extraIngredientsCost;
    }
    const portionDelta = selectedPortion ? Number(selectedPortion.delta || 0) : 0;
    return dish.price + portionDelta + extraIngredientsCost;
  }, [dish.price, selectedPortion, extraIngredientsCost]);

  const portionUnavailable = Boolean(selectedPortion?.isUnifiedPortion && selectedPortion?.inStock === false);
  const effectiveUnavailable = unavailable || portionUnavailable;

  const totalPrice = unitPrice * quantity;

  const macroItems = [
    { key: 'carbs', icon: Wheat, text: dish.carbs },
    { key: 'protein', icon: Sparkles, text: dish.protein },
    { key: 'calories', icon: Flame, text: presentation.calories },
    { key: 'fats', icon: Droplets, text: dish.fats },
  ].filter((m) => Boolean(m.text));

  const descText = String(dish.description || dish.shortDesc || '').trim();
  const isLongDesc = descText.length > 108;

  const isCustomObjectIngredients =
    presentation.showIngredients &&
    rawObjectIngredients.length > 0 &&
    !(dish.detailOptions?.ingredients?.length > 0 || dish.detail_options?.ingredients?.length > 0);
  const stringIngredientTags = presentation.showIngredients && !isCustomObjectIngredients
    ? (Array.isArray(presentation.ingredients)
        ? presentation.ingredients.map((item) => (typeof item === 'string' ? item : String(item?.name || ''))).filter(Boolean)
        : [])
    : [];

  const handleConfirm = () => {
    if (effectiveUnavailable) return;
    const customizedAddOns = isCustomObjectIngredients
      ? rawObjectIngredients
          .filter((ing) => (ingredientQtys[ing.id] ?? ing.defaultQty ?? 1) > (ing.defaultQty ?? 1))
          .map((ing) => ({
            id: ing.id,
            name: `${ing.name} ×${ingredientQtys[ing.id] - (ing.defaultQty ?? 1)}`,
            price: (ingredientQtys[ing.id] - (ing.defaultQty ?? 1)) * (ing.extraPrice || 0),
          }))
      : [];

    onAddToCart({
      dish,
      portion: selectedPortion,
      spiceLevel: presentation.showSpice && effectiveSpiceList.length > 0 ? selectedSpice : '',
      sauce: presentation.showSauce && effectiveSauceList.length > 0 ? selectedSauce : '',
      addOns: customizedAddOns,
      ingredientQuantities: isCustomObjectIngredients ? ingredientQtys : undefined,
      quantity,
      unitPrice,
    });
    onClose();
  };

  return (
    <div
      data-scroll-lock-overlay="open"
      role="dialog"
      aria-modal="true"
      className="taj-modal-backdrop fixed inset-0 z-50 bg-[#180B10]/58 backdrop-blur-[3px] flex items-end md:items-center justify-center md:p-6"
      onClick={onClose}
    >
      <div
        className="w-full md:max-w-[500px] max-h-[90dvh] bg-[var(--taj-surface)] rounded-t-[30px] md:rounded-[30px] overflow-hidden flex flex-col shadow-2xl animate-sheet-up"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Non-overlapping Fixed Sheet Header (Close, Drag Pill & Favorite) */}
        <div className="food-modal-sheet-header shrink-0 relative z-20 flex items-center justify-between gap-3 px-4 py-2.5 bg-[var(--taj-surface)] border-b border-[var(--taj-border)]/70">
          <button
            type="button"
            id="food-modal-close"
            onClick={onClose}
            aria-label="Close dish details"
            className="w-9 h-9 rounded-full bg-[var(--taj-bg)] border border-[var(--taj-border)] text-[var(--taj-ink)] flex items-center justify-center hover:bg-[var(--taj-surface-soft)] cursor-pointer transition"
          >
            <X className="w-4 h-4 stroke-[2.4]" />
          </button>

          <span className="w-10 h-1 rounded-full bg-[var(--taj-border)] md:hidden" aria-hidden="true" />

          {onToggleFavorite ? (
            <button
              type="button"
              id="food-modal-fav-btn"
              onClick={() => onToggleFavorite(dish.id)}
              aria-label="Save dish"
              className={`w-9 h-9 rounded-full border flex items-center justify-center cursor-pointer transition ${
                isFavorite
                  ? 'bg-[var(--taj-coral)] border-[var(--taj-coral)] text-[var(--taj-plum-deep)]'
                  : 'bg-[var(--taj-bg)] border-[var(--taj-border)] text-[var(--taj-ink)] hover:bg-[var(--taj-surface-soft)]'
              }`}
            >
              <Heart className={`w-4 h-4 ${isFavorite ? 'fill-current' : ''}`} />
            </button>
          ) : (
            <span className="w-9 h-9 shrink-0" aria-hidden="true" />
          )}
        </div>

        {/* Scrollable Content Area */}
        <div
          ref={scrollBodyRef}
          id="food-detail-body"
          className="flex-1 overflow-y-auto no-scrollbar overscroll-contain px-5 pt-4 pb-4 space-y-4"
        >
          {/* Dish Image / Placeholder inside scroll body */}
          <div
            className={`relative rounded-[22px] overflow-hidden border border-[var(--taj-border)]/60 ${
              dish.image ? 'h-[195px] sm:h-[215px]' : 'h-[118px] sm:h-[132px]'
            }`}
            style={{ backgroundColor: dish.tint || 'var(--taj-surface-soft)' }}
          >
            <DishImage
              src={dish.image}
              alt={dish.name}
              tint={dish.tint}
              showLabel
              labelText="Photo will be uploaded soon"
              className={`w-full h-full object-cover ${unavailable ? 'opacity-65 grayscale-[35%]' : ''}`}
              placeholderClassName={unavailable ? 'opacity-65' : ''}
              iconClassName="w-8 h-8 text-[var(--taj-ink-muted)]/55"
            />
            {dish.image && (
              <div className="absolute inset-0 bg-gradient-to-b from-black/15 via-transparent to-black/25 pointer-events-none" />
            )}
          </div>

          <div>
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-1.5 mb-1">
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--taj-bg)] border border-[var(--taj-border)] text-[10px] font-bold text-[var(--taj-ink)]">
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        dish.dietary === 'Veg' ? 'bg-[#16A34A]' : 'bg-[#DC2626]'
                      }`}
                    />
                    {dish.dietary}
                  </span>
                  {dish.categoryName && (
                    <span className="px-2 py-0.5 rounded-full bg-[var(--taj-bg)] border border-[var(--taj-border)] text-[10px] font-bold text-[var(--taj-ink-muted)]">
                      {dish.categoryName}
                    </span>
                  )}
                  {dish.badge && (
                    <span className="px-2.5 py-0.5 rounded-full bg-[var(--taj-coral-soft)] text-[var(--taj-plum)] text-[10px] font-extrabold">
                      {dish.badge}
                    </span>
                  )}
                </div>
                <h2 className="text-[20px] font-extrabold text-[var(--taj-ink)] leading-tight">
                  {dish.name}
                </h2>
                {dish.cornerName && (
                  <p className="text-[10.5px] font-bold text-[var(--taj-coral)] mt-0.5">
                    From {dish.cornerName}
                  </p>
                )}
              </div>
              <span className="inline-flex items-center gap-1 text-[11.5px] font-bold text-[var(--taj-ink-muted)] shrink-0 pt-1">
                <Clock className="w-3.5 h-3.5 text-[var(--taj-pine)]" />
                {dish.prepTime}
              </span>
            </div>

            {descText && (
              <p className="text-[12px] leading-relaxed text-[var(--taj-ink-muted)] mt-1.5 whitespace-pre-line">
                {!isLongDesc || expandedDesc ? descText : `${descText.slice(0, 108)}... `}
                {isLongDesc && (
                  <button
                    type="button"
                    onClick={() => setExpandedDesc((v) => !v)}
                    className="font-extrabold text-[var(--taj-ink)] hover:underline cursor-pointer ml-1"
                  >
                    {expandedDesc ? 'Show Less' : 'View More'}
                  </button>
                )}
              </p>
            )}
          </div>

          {macroItems.length > 0 && (
            <div className="grid grid-cols-2 gap-2.5">
              {macroItems.map((spec) => (
                <div
                  key={spec.key}
                  className="flex items-center gap-2.5 p-2 rounded-2xl bg-[var(--taj-bg)] border border-[var(--taj-border)]"
                >
                  <span className="w-8 h-8 rounded-xl bg-[var(--taj-surface)] border border-[var(--taj-border)] flex items-center justify-center text-[var(--taj-pine)] shrink-0">
                    <spec.icon className="w-4 h-4" />
                  </span>
                  <span className="text-[12px] font-bold text-[var(--taj-ink)]">{spec.text}</span>
                </div>
              ))}
            </div>
          )}

          {instructionsList.length > 0 && (
            <div className="grid grid-cols-2 p-1 rounded-full bg-[var(--taj-bg)] border border-[var(--taj-border)]">
              <button
                type="button"
                onClick={() => setActiveSegment('ingredients')}
                className={`py-2 rounded-full text-[12px] font-extrabold transition cursor-pointer ${
                  activeSegment === 'ingredients'
                    ? 'bg-[var(--taj-pine)] text-white shadow-sm'
                    : 'text-[var(--taj-ink-muted)] hover:text-[var(--taj-ink)]'
                }`}
              >
                Customize
              </button>
              <button
                type="button"
                onClick={() => setActiveSegment('instructions')}
                className={`py-2 rounded-full text-[12px] font-extrabold transition cursor-pointer ${
                  activeSegment === 'instructions'
                    ? 'bg-[var(--taj-pine)] text-white shadow-sm'
                    : 'text-[var(--taj-ink-muted)] hover:text-[var(--taj-ink)]'
                }`}
              >
                Chef Notes
              </button>
            </div>
          )}

          {activeSegment === 'ingredients' || instructionsList.length === 0 ? (
            <div className="space-y-4">
              {portionsList.length > 0 && (
                <div>
                  <h3 className="text-[11px] font-extrabold uppercase tracking-wider text-[var(--taj-ink-muted)] mb-2">
                    Select Size / Variant
                  </h3>
                  <div className="grid grid-cols-2 gap-2">
                    {portionsList.map((p) => {
                      const active = selectedPortion?.id === p.id;
                      const variantPrice = p.isUnifiedPortion
                        ? Number(p.price || dish.price)
                        : (dish.price + (Number(p?.delta) || 0));
                      const isPortionOut = Boolean(p.isUnifiedPortion && p.inStock === false);
                      return (
                        <button
                          key={p.id}
                          type="button"
                          disabled={isPortionOut}
                          onClick={() => {
                            if (!isPortionOut) setSelectedPortion(p);
                          }}
                          className={`px-3 py-2.5 rounded-2xl border text-left transition ${
                            isPortionOut
                              ? 'bg-[var(--taj-surface-soft)] border-[var(--taj-border)] opacity-60 cursor-not-allowed'
                              : active
                                ? 'bg-[var(--taj-coral-soft)] border-[var(--taj-pine)] ring-1 ring-[var(--taj-pine)]/20 cursor-pointer'
                                : 'bg-[var(--taj-bg)] border-[var(--taj-border)] cursor-pointer'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1">
                            <p className="text-[12px] font-extrabold text-[var(--taj-ink)] leading-tight">
                              {p.isUnifiedPortion ? `${p.label} Plate` : p.label}
                            </p>
                            {isPortionOut && (
                              <span className="text-[9px] font-extrabold px-1.5 py-0.5 rounded-full bg-[#DC2626]/15 text-[#DC2626]">
                                Sold Out
                              </span>
                            )}
                          </div>
                          <div className="flex items-baseline gap-1.5 mt-0.5">
                            <p className="text-[12px] font-black text-[var(--taj-pine)] tabular-nums">
                              ₹{variantPrice.toFixed(0)}
                            </p>
                            {p.isUnifiedPortion && p.originalPrice > variantPrice && (
                              <span className="text-[10px] text-[var(--taj-ink-muted)] line-through tabular-nums">
                                ₹{Number(p.originalPrice).toFixed(0)}
                              </span>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {presentation.showSpice && effectiveSpiceList.length > 0 && (
                <div id="detail-spice-group-wrap">
                  <h3
                    id="detail-spice-label"
                    className="text-[11px] font-extrabold uppercase tracking-wider text-[var(--taj-ink-muted)] mb-2"
                  >
                    {presentation.spiceLabel || 'Spice Level'}
                  </h3>
                  <div id="detail-spice-group" className="flex flex-wrap gap-1.5">
                    {effectiveSpiceList.map((lvl) => {
                      const active = selectedSpice === lvl;
                      return (
                        <button
                          key={lvl}
                          type="button"
                          onClick={() => setSelectedSpice(lvl)}
                          className={`px-3 py-1.5 rounded-full text-[11px] font-bold border transition cursor-pointer ${
                            active
                              ? 'bg-[var(--taj-pine)] text-white border-[var(--taj-pine)]'
                              : 'bg-[var(--taj-bg)] text-[var(--taj-ink-muted)] border-[var(--taj-border)]'
                          }`}
                        >
                          {lvl}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {presentation.showSauce && effectiveSauceList.length > 0 && (
                <div id="detail-sauce-group-wrap">
                  <h3
                    id="detail-sauce-label"
                    className="text-[11px] font-extrabold uppercase tracking-wider text-[var(--taj-ink-muted)] mb-2"
                  >
                    {presentation.sauceLabel || 'Complimentary Sauce / Dip'}
                  </h3>
                  <div id="detail-sauce-group" className="flex flex-wrap gap-1.5">
                    {effectiveSauceList.map((sauceOpt) => {
                      const active = selectedSauce === sauceOpt;
                      return (
                        <button
                          key={sauceOpt}
                          type="button"
                          onClick={() => setSelectedSauce(sauceOpt)}
                          className={`px-3 py-1.5 rounded-full text-[11px] font-bold border transition cursor-pointer ${
                            active
                              ? 'bg-[var(--taj-pine)] text-white border-[var(--taj-pine)]'
                              : 'bg-[var(--taj-bg)] text-[var(--taj-ink-muted)] border-[var(--taj-border)]'
                          }`}
                        >
                          {sauceOpt}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {isCustomObjectIngredients && (
                <div id="food-detail-ingredients-wrap">
                  <div className="flex items-center justify-between mb-2">
                    <div>
                      <h3 className="text-[14px] font-extrabold text-[var(--taj-ink)]">
                        Ingredients
                      </h3>
                      <p className="text-[10.5px] font-semibold text-[var(--taj-ink-muted)]">
                        {rawObjectIngredients.length} Items • Customize portions
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={handleAddAllExtras}
                      className="text-[11.5px] font-extrabold text-[var(--taj-pine)] hover:underline cursor-pointer"
                    >
                      Add Extra
                    </button>
                  </div>

                  <div className="space-y-2">
                    {rawObjectIngredients.map((ing) => {
                      const qty = ingredientQtys[ing.id] ?? ing.defaultQty ?? 1;
                      const base = ing.defaultQty ?? 1;
                      const added = Math.max(0, qty - base);
                      return (
                        <div
                          key={ing.id}
                          className="px-3 py-2.5 rounded-2xl bg-[var(--taj-bg)] border border-[var(--taj-border)] flex items-center justify-between gap-2.5"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span className="w-8 h-8 rounded-full bg-[var(--taj-surface)] border border-[var(--taj-border)] flex items-center justify-center text-[16px] shrink-0">
                              {ing.icon || '🍽️'}
                            </span>
                            <div className="min-w-0">
                              <p className="text-[12.5px] font-bold text-[var(--taj-ink)] truncate">
                                {ing.name}
                              </p>
                              <p className="text-[10px] font-semibold text-[var(--taj-ink-muted)]">
                                {added > 0 && ing.extraPrice > 0
                                  ? `+₹${added * ing.extraPrice} extra`
                                  : ing.extraPrice > 0
                                  ? `Extra +₹${ing.extraPrice}`
                                  : 'Base included'}
                              </p>
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => adjustIngredient(ing, -1)}
                              aria-label={`Decrease ${ing.name}`}
                              className="w-6 h-6 rounded-lg border border-[var(--taj-border)] bg-[var(--taj-surface)] text-[var(--taj-ink)] flex items-center justify-center cursor-pointer"
                            >
                              <Minus className="w-3 h-3" />
                            </button>
                            <span className="w-4 text-center text-[12px] font-extrabold tabular-nums">
                              {qty}
                            </span>
                            <button
                              type="button"
                              onClick={() => adjustIngredient(ing, 1)}
                              aria-label={`Increase ${ing.name}`}
                              className="w-6 h-6 rounded-lg border border-[var(--taj-border)] bg-[var(--taj-surface)] text-[var(--taj-ink)] flex items-center justify-center cursor-pointer"
                            >
                              <Plus className="w-3 h-3" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {!isCustomObjectIngredients && stringIngredientTags.length > 0 && (
                <div id="food-detail-ingredients-wrap">
                  <h3 className="text-[11px] font-extrabold uppercase tracking-wider text-[var(--taj-ink-muted)] mb-2">
                    Fresh Kitchen Ingredients
                  </h3>
                  <div id="food-detail-ingredients" className="flex flex-wrap gap-1.5">
                    {stringIngredientTags.map((tag) => (
                      <span
                        key={tag}
                        className="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-[var(--taj-bg)] border border-[var(--taj-border)] text-[var(--taj-ink)]"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {dish.isCombo && Array.isArray(dish.comboItems) && dish.comboItems.length > 0 && (
                <div className="p-3 rounded-2xl bg-[var(--taj-bg)] border border-[var(--taj-border)] space-y-1.5">
                  <p className="text-[11px] font-extrabold uppercase tracking-wider text-[var(--taj-coral)]">
                    Combo Platter Includes
                  </p>
                  <ol className="text-[12px] font-semibold text-[var(--taj-ink)] list-decimal list-inside space-y-1">
                    {dish.comboItems.map((ci) => (
                      <li key={ci}>{ci}</li>
                    ))}
                  </ol>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-2.5">
              <h3 className="text-[14px] font-extrabold text-[var(--taj-ink)]">
                Chef Preparation &amp; Craft Notes
              </h3>
              {instructionsList.map((step, i) => (
                <div
                  key={`${i}-${step.slice(0, 16)}`}
                  className="p-3 rounded-2xl bg-[var(--taj-bg)] border border-[var(--taj-border)] flex items-start gap-3"
                >
                  <span className="w-6 h-6 rounded-full bg-[var(--taj-pine)] text-white text-[11px] font-extrabold flex items-center justify-center shrink-0">
                    {i + 1}
                  </span>
                  <p className="text-[12px] text-[var(--taj-ink-muted)] leading-relaxed">{step}</p>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Sticky Add to Cart Footer */}
        <div className="px-5 py-3.5 bg-[var(--taj-surface)] border-t border-[var(--taj-border)] flex items-center gap-3 shrink-0">
          <div className="flex items-center gap-2 px-2 py-1.5 rounded-full bg-[var(--taj-bg)] border border-[var(--taj-border)]">
            <button
              type="button"
              onClick={() => setQuantity((q) => Math.max(1, q - 1))}
              disabled={effectiveUnavailable}
              className="w-7 h-7 rounded-full bg-[var(--taj-surface)] text-[var(--taj-ink)] flex items-center justify-center shadow-xs cursor-pointer disabled:opacity-50"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <span className="w-5 text-center text-[13px] font-extrabold tabular-nums">
              {quantity}
            </span>
            <button
              type="button"
              onClick={() => setQuantity((q) => q + 1)}
              disabled={effectiveUnavailable}
              className="w-7 h-7 rounded-full bg-[var(--taj-surface)] text-[var(--taj-ink)] flex items-center justify-center shadow-xs cursor-pointer disabled:opacity-50"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>

          <button
            type="button"
            onClick={handleConfirm}
            disabled={effectiveUnavailable}
            className={`flex-1 py-3 px-5 rounded-full text-[13px] font-extrabold flex items-center justify-center gap-2 shadow-lg transition ${
              effectiveUnavailable
                ? 'bg-[#CBD5E1] text-[#475569] cursor-not-allowed'
                : 'bg-[var(--taj-pine)] hover:bg-[var(--taj-pine-hover)] text-white active:scale-98 cursor-pointer'
            }`}
          >
            <ShoppingBag className="w-4 h-4" />
            <span className="tabular-nums">
              {portionUnavailable
                ? `${selectedPortion?.label || 'Portion'} Sold Out`
                : unavailable
                  ? (dish.stockReason || 'Currently Unavailable')
                  : `Add to Cart • ₹${totalPrice.toFixed(0)}`}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
