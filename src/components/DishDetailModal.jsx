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

/**
 * Reference Image 1 Editorial Dish Detail Sheet:
 * Full-bleed food image header with floating X and Heart buttons, overlapping rounded white sheet,
 * 2x2 macro/spec grid, dark-pine segmented pill toggle (Ingredients / Instructions),
 * and interactive - qty + ingredient customization rows.
 */
export function DishDetailModal({
  dish,
  isFavorite = false,
  onToggleFavorite,
  onClose,
  onAddToCart,
}) {
  const [activeSegment, setActiveSegment] = useState('ingredients'); // 'ingredients' | 'instructions'
  const [expandedDesc, setExpandedDesc] = useState(false);
  const [selectedPortion, setSelectedPortion] = useState(dish.portions?.[0] || null);
  const [selectedSpice, setSelectedSpice] = useState(dish.spiceLevels?.[0] || 'Classic Taj');
  const [quantity, setQuantity] = useState(1);

  // Track customized quantities per ingredient row just like Reference Image 1
  const [ingredientQtys, setIngredientQtys] = useState(() => {
    const map = {};
    (dish.ingredients || []).forEach((ing) => {
      map[ing.id] = ing.defaultQty ?? 1;
    });
    return map;
  });

  const adjustIngredient = (ing, delta) => {
    setIngredientQtys((prev) => {
      const next = Math.max(0, Math.min(3, (prev[ing.id] ?? ing.defaultQty ?? 1) + delta));
      return { ...prev, [ing.id]: next };
    });
  };

  const handleAddAllExtras = () => {
    setIngredientQtys((prev) => {
      const updated = { ...prev };
      (dish.ingredients || []).forEach((ing) => {
        updated[ing.id] = Math.max(1, (ing.defaultQty ?? 1) + (ing.extraPrice > 0 ? 1 : 0));
      });
      return updated;
    });
  };

  const extraIngredientsCost = useMemo(() => {
    return (dish.ingredients || []).reduce((sum, ing) => {
      const current = ingredientQtys[ing.id] ?? ing.defaultQty ?? 1;
      const base = ing.defaultQty ?? 1;
      const addedCount = Math.max(0, current - base);
      return sum + addedCount * (ing.extraPrice || 0);
    }, 0);
  }, [dish.ingredients, ingredientQtys]);

  const unitPrice = useMemo(() => {
    const portionDelta = selectedPortion ? selectedPortion.delta : 0;
    return dish.price + portionDelta + extraIngredientsCost;
  }, [dish.price, selectedPortion, extraIngredientsCost]);

  const totalPrice = unitPrice * quantity;

  const handleConfirm = () => {
    const customizedAddOns = (dish.ingredients || [])
      .filter((ing) => (ingredientQtys[ing.id] ?? ing.defaultQty ?? 1) > (ing.defaultQty ?? 1))
      .map((ing) => ({
        id: ing.id,
        name: `${ing.name} ×${ingredientQtys[ing.id] - (ing.defaultQty ?? 1)}`,
        price: (ingredientQtys[ing.id] - (ing.defaultQty ?? 1)) * (ing.extraPrice || 0),
      }));

    onAddToCart({
      dish,
      portion: selectedPortion,
      spiceLevel: selectedSpice,
      addOns: customizedAddOns,
      ingredientQuantities: ingredientQtys,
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
        {/* Top Full-Bleed Dish Photo (Reference Image 1 Header) */}
        <div className="relative h-[220px] sm:h-[240px] shrink-0">
          <img
            src={dish.image}
            alt={dish.name}
            className="w-full h-full object-cover"
          />
          <div className="absolute inset-0 bg-gradient-to-b from-black/30 via-transparent to-black/25 pointer-events-none" />

          {/* Floating Circular Close (left) & Heart (right) */}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dish details"
            className="absolute top-4 left-4 w-9 h-9 rounded-full bg-black/35 backdrop-blur-md border border-white/25 text-white flex items-center justify-center hover:bg-black/55 cursor-pointer transition"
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
                  : 'bg-black/35 border-white/25 text-white hover:bg-black/55'
              }`}
            >
              <Heart className={`w-4 h-4 ${isFavorite ? 'fill-current' : ''}`} />
            </button>
          )}
        </div>

        {/* Overlapping Rounded White Content Sheet */}
        <div className="flex-1 overflow-y-auto no-scrollbar -mt-6 relative z-10 bg-[var(--taj-surface)] rounded-t-[28px] px-5 pt-5 pb-4 space-y-4">
          {/* Title + Prep Clock Row */}
          <div>
            <div className="flex items-start justify-between gap-3">
              <h2 className="text-[20px] font-extrabold text-[var(--taj-ink)] leading-tight">
                {dish.name}
              </h2>
              <span className="inline-flex items-center gap-1 text-[11.5px] font-bold text-[var(--taj-ink-muted)] shrink-0 pt-1">
                <Clock className="w-3.5 h-3.5 text-[var(--taj-pine)]" />
                {dish.prepTime}
              </span>
            </div>

            <p className="text-[12px] leading-relaxed text-[var(--taj-ink-muted)] mt-1.5">
              {expandedDesc ? dish.description : `${dish.description.slice(0, 108)}... `}
              <button
                type="button"
                onClick={() => setExpandedDesc((v) => !v)}
                className="font-extrabold text-[var(--taj-ink)] hover:underline cursor-pointer ml-1"
              >
                {expandedDesc ? 'Show Less' : 'View More'}
              </button>
            </p>
          </div>

          {/* Reference Image 1 2x2 Nutrition / Spec Icon Grid */}
          <div className="grid grid-cols-2 gap-2.5">
            {[
              { icon: Wheat, text: dish.carbs },
              { icon: Sparkles, text: dish.protein },
              { icon: Flame, text: dish.calories },
              { icon: Droplets, text: dish.fats },
            ].map((spec) => (
              <div
                key={spec.text}
                className="flex items-center gap-2.5 p-2 rounded-2xl bg-[var(--taj-bg)] border border-[var(--taj-border)]"
              >
                <span className="w-8 h-8 rounded-xl bg-[var(--taj-surface)] border border-[var(--taj-border)] flex items-center justify-center text-[var(--taj-pine)] shrink-0">
                  <spec.icon className="w-4 h-4" />
                </span>
                <span className="text-[12px] font-bold text-[var(--taj-ink)]">{spec.text}</span>
              </div>
            ))}
          </div>

          {/* Reference Image 1 Dark Forest-Pine Segmented Toggle */}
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
              Ingredients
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
              Instructions
            </button>
          </div>

          {activeSegment === 'ingredients' ? (
            <div className="space-y-4">
              {/* Portion Selector */}
              {dish.portions?.length > 0 && (
                <div>
                  <h3 className="text-[11px] font-extrabold uppercase tracking-wider text-[var(--taj-ink-muted)] mb-2">
                    Portion Size
                  </h3>
                  <div className="grid grid-cols-2 gap-2">
                    {dish.portions.map((p) => {
                      const active = selectedPortion?.id === p.id;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => setSelectedPortion(p)}
                          className={`px-3 py-2 rounded-2xl border text-left transition cursor-pointer ${
                            active
                              ? 'bg-[var(--taj-coral-soft)] border-[var(--taj-pine)]'
                              : 'bg-[var(--taj-bg)] border-[var(--taj-border)]'
                          }`}
                        >
                          <p className="text-[11.5px] font-extrabold text-[var(--taj-ink)] leading-tight">
                            {p.label}
                          </p>
                          <p className="text-[10.5px] font-bold text-[var(--taj-coral)] mt-0.5">
                            {p.delta === 0 ? 'Included' : `+₹${p.delta}`}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Spice Level Pills */}
              {dish.spiceLevels?.length > 0 && (
                <div>
                  <h3 className="text-[11px] font-extrabold uppercase tracking-wider text-[var(--taj-ink-muted)] mb-2">
                    Spice Preference
                  </h3>
                  <div className="flex flex-wrap gap-1.5">
                    {dish.spiceLevels.map((lvl) => {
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

              {/* Image 1 Ingredient Stepper Rows */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <div>
                    <h3 className="text-[14px] font-extrabold text-[var(--taj-ink)]">
                      Ingredients
                    </h3>
                    <p className="text-[10.5px] font-semibold text-[var(--taj-ink-muted)]">
                      {(dish.ingredients || []).length} Items • Customize portions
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
                  {(dish.ingredients || []).map((ing) => {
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
                            {ing.icon}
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
            </div>
          ) : (
            <div className="space-y-2.5">
              <h3 className="text-[14px] font-extrabold text-[var(--taj-ink)]">
                Chef Preparation &amp; Craft Notes
              </h3>
              {(dish.instructions || []).map((step, i) => (
                <div
                  key={step}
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
              className="w-7 h-7 rounded-full bg-[var(--taj-surface)] text-[var(--taj-ink)] flex items-center justify-center shadow-xs cursor-pointer"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <span className="w-5 text-center text-[13px] font-extrabold tabular-nums">
              {quantity}
            </span>
            <button
              type="button"
              onClick={() => setQuantity((q) => q + 1)}
              className="w-7 h-7 rounded-full bg-[var(--taj-surface)] text-[var(--taj-ink)] flex items-center justify-center shadow-xs cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>

          <button
            type="button"
            onClick={handleConfirm}
            className="flex-1 py-3 px-5 rounded-full bg-[var(--taj-pine)] hover:bg-[var(--taj-pine-hover)] text-white text-[13px] font-extrabold flex items-center justify-center gap-2 shadow-lg transition active:scale-98 cursor-pointer"
          >
            <ShoppingBag className="w-4 h-4" />
            <span className="tabular-nums">Add to Cart • ₹{totalPrice.toFixed(0)}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
