import React, { useState, useMemo } from 'react';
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
  const instructionsList = Array.isArray(dish.instructions) ? dish.instructions : [];
  const ingredientsList = Array.isArray(dish.ingredients) ? dish.ingredients : [];
  const portionsList = Array.isArray(dish.portions) ? dish.portions : [];
  const spiceList = Array.isArray(dish.spiceLevels) ? dish.spiceLevels : [];

  const [activeSegment, setActiveSegment] = useState('ingredients');
  const [expandedDesc, setExpandedDesc] = useState(false);
  const [selectedPortion, setSelectedPortion] = useState(
    () => (initialPortion && portionsList.find((p) => p.id === initialPortion.id)) || portionsList[0] || null
  );
  const [selectedSpice, setSelectedSpice] = useState(() => {
    const matched = spiceList.find((s) => s === defaultSpice);
    return matched || spiceList[0] || '';
  });
  const [quantity, setQuantity] = useState(1);

  const [ingredientQtys, setIngredientQtys] = useState(() => {
    const map = {};
    ingredientsList.forEach((ing) => {
      map[ing.id] = ing.defaultQty ?? 1;
    });
    return map;
  });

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
      ingredientsList.forEach((ing) => {
        updated[ing.id] = Math.max(1, (ing.defaultQty ?? 1) + (ing.extraPrice > 0 ? 1 : 0));
      });
      return updated;
    });
  };

  const extraIngredientsCost = useMemo(() => {
    return ingredientsList.reduce((sum, ing) => {
      const current = ingredientQtys[ing.id] ?? ing.defaultQty ?? 1;
      const base = ing.defaultQty ?? 1;
      const addedCount = Math.max(0, current - base);
      return sum + addedCount * (ing.extraPrice || 0);
    }, 0);
  }, [ingredientsList, ingredientQtys]);

  const unitPrice = useMemo(() => {
    const portionDelta = selectedPortion ? Number(selectedPortion.delta || 0) : 0;
    return dish.price + portionDelta + extraIngredientsCost;
  }, [dish.price, selectedPortion, extraIngredientsCost]);

  const totalPrice = unitPrice * quantity;

  const macroItems = [
    { key: 'carbs', icon: Wheat, text: dish.carbs },
    { key: 'protein', icon: Sparkles, text: dish.protein },
    { key: 'calories', icon: Flame, text: dish.calories },
    { key: 'fats', icon: Droplets, text: dish.fats },
  ].filter((m) => Boolean(m.text));

  const descText = String(dish.description || dish.shortDesc || '').trim();
  const isLongDesc = descText.length > 108;

  const handleConfirm = () => {
    if (unavailable) return;
    const customizedAddOns = ingredientsList
      .filter((ing) => (ingredientQtys[ing.id] ?? ing.defaultQty ?? 1) > (ing.defaultQty ?? 1))
      .map((ing) => ({
        id: ing.id,
        name: `${ing.name} ×${ingredientQtys[ing.id] - (ing.defaultQty ?? 1)}`,
        price: (ingredientQtys[ing.id] - (ing.defaultQty ?? 1)) * (ing.extraPrice || 0),
      }));

    onAddToCart({
      dish,
      portion: selectedPortion,
      spiceLevel: selectedSpice || 'Classic',
      addOns: customizedAddOns,
      ingredientQuantities: ingredientsList.length > 0 ? ingredientQtys : undefined,
      quantity,
      unitPrice,
    });
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-[#180B10]/58 backdrop-blur-[3px] flex items-end md:items-center justify-center md:p-6"
      onClick={onClose}
    >
      <div
        className="w-full md:max-w-[500px] max-h-[90dvh] bg-[var(--taj-surface)] rounded-t-[30px] md:rounded-[30px] overflow-hidden flex flex-col shadow-2xl animate-sheet-up"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Dish Image / Placeholder */}
        <div
          className={`relative shrink-0 ${
            dish.image ? 'h-[220px] sm:h-[240px]' : 'h-[156px] sm:h-[172px]'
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
            <div className="absolute inset-0 bg-gradient-to-b from-black/30 via-transparent to-black/25 pointer-events-none" />
          )}

          <button
            type="button"
            onClick={onClose}
            aria-label="Close dish details"
            className="absolute top-4 left-4 w-9 h-9 rounded-full bg-black/45 backdrop-blur-md border border-white/25 text-white flex items-center justify-center hover:bg-black/65 cursor-pointer transition"
          >
            <X className="w-4 h-4 stroke-[2.4]" />
          </button>

          {onToggleFavorite && (
            <button
              type="button"
              onClick={() => onToggleFavorite(dish.id)}
              aria-label="Save dish"
              className={`absolute top-4 right-4 w-9 h-9 rounded-full backdrop-blur-md border flex items-center justify-center cursor-pointer transition ${
                isFavorite
                  ? 'bg-[var(--taj-coral)] border-[var(--taj-coral)] text-[var(--taj-plum-deep)]'
                  : 'bg-black/45 border-white/25 text-white hover:bg-black/65'
              }`}
            >
              <Heart className={`w-4 h-4 ${isFavorite ? 'fill-current' : ''}`} />
            </button>
          )}
        </div>

        {/* Overlapping Rounded Content Sheet */}
        <div className="flex-1 overflow-y-auto no-scrollbar -mt-6 relative z-10 bg-[var(--taj-surface)] rounded-t-[28px] px-5 pt-5 pb-4 space-y-4">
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
                      const variantPrice = dish.price + (Number(p?.delta) || 0);
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => setSelectedPortion(p)}
                          className={`px-3 py-2.5 rounded-2xl border text-left transition cursor-pointer ${
                            active
                              ? 'bg-[var(--taj-coral-soft)] border-[var(--taj-pine)] ring-1 ring-[var(--taj-pine)]/20'
                              : 'bg-[var(--taj-bg)] border-[var(--taj-border)]'
                          }`}
                        >
                          <p className="text-[12px] font-extrabold text-[var(--taj-ink)] leading-tight">
                            {p.label}
                          </p>
                          <p className="text-[12px] font-black text-[var(--taj-pine)] mt-0.5 tabular-nums">
                            ₹{variantPrice.toFixed(0)}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {spiceList.length > 0 && (
                <div>
                  <h3 className="text-[11px] font-extrabold uppercase tracking-wider text-[var(--taj-ink-muted)] mb-2">
                    Spice Preference
                  </h3>
                  <div className="flex flex-wrap gap-1.5">
                    {spiceList.map((lvl) => {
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

              {ingredientsList.length > 0 && (
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <div>
                      <h3 className="text-[14px] font-extrabold text-[var(--taj-ink)]">
                        Ingredients
                      </h3>
                      <p className="text-[10.5px] font-semibold text-[var(--taj-ink-muted)]">
                        {ingredientsList.length} Items • Customize portions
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
                    {ingredientsList.map((ing) => {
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
              disabled={unavailable}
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
              disabled={unavailable}
              className="w-7 h-7 rounded-full bg-[var(--taj-surface)] text-[var(--taj-ink)] flex items-center justify-center shadow-xs cursor-pointer disabled:opacity-50"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>

          <button
            type="button"
            onClick={handleConfirm}
            disabled={unavailable}
            className={`flex-1 py-3 px-5 rounded-full text-[13px] font-extrabold flex items-center justify-center gap-2 shadow-lg transition ${
              unavailable
                ? 'bg-[#CBD5E1] text-[#475569] cursor-not-allowed'
                : 'bg-[var(--taj-pine)] hover:bg-[var(--taj-pine-hover)] text-white active:scale-98 cursor-pointer'
            }`}
          >
            <ShoppingBag className="w-4 h-4" />
            <span className="tabular-nums">
              {unavailable ? (dish.stockReason || 'Currently Unavailable') : `Add to Cart • ₹${totalPrice.toFixed(0)}`}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
