-- ============================================================================
-- SMM TAJ IMPERIA — SUPABASE MIGRATION 43
-- Inventory Enhancements:
--   1. Supplier Name & Supplier Phone on inventory_items + inventory_transactions
--   2. Full / Max Stock Capacity (full_weight_capacity, full_qty_capacity) for
--      "10 / 50 left" visual progress bars
--   3. Atomic debounced Admin & Chef quantity step RPCs with pinned search_path
-- ============================================================================

BEGIN;

SET lock_timeout = '5s';

-- ----------------------------------------------------------------------------
-- 1. Add Supplier Contact & Capacity Columns on inventory_items
-- ----------------------------------------------------------------------------
ALTER TABLE public.inventory_items
  ADD COLUMN IF NOT EXISTS supplier_name TEXT DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS supplier_phone TEXT DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS full_weight_capacity NUMERIC(10, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS full_qty_capacity NUMERIC(10, 2) NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_inventory_items_full_capacity_nonneg'
  ) THEN
    ALTER TABLE public.inventory_items
      ADD CONSTRAINT chk_inventory_items_full_capacity_nonneg
      CHECK (full_weight_capacity >= 0 AND full_qty_capacity >= 0);
  END IF;
END $$;

-- Backfill capacity safely for existing items so progress bars start calibrated
UPDATE public.inventory_items
SET full_weight_capacity = GREATEST(weight_value, min_par_weight, 0)
WHERE full_weight_capacity = 0
  AND tracking_mode IN ('weight', 'both');

UPDATE public.inventory_items
SET full_qty_capacity = GREATEST(qty_value, min_par_qty, 0)
WHERE full_qty_capacity = 0
  AND tracking_mode IN ('quantity', 'both');

-- ----------------------------------------------------------------------------
-- 2. Add supplier_phone on inventory_transactions
-- ----------------------------------------------------------------------------
ALTER TABLE public.inventory_transactions
  ADD COLUMN IF NOT EXISTS supplier_phone TEXT DEFAULT NULL;

-- ----------------------------------------------------------------------------
-- 3. Update record_inventory_purchase (Drop old overload, pin search_path = public)
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.record_inventory_purchase(UUID, NUMERIC, NUMERIC, NUMERIC, TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.record_inventory_purchase(UUID, NUMERIC, NUMERIC, NUMERIC, TEXT, TEXT, TEXT, TEXT);

CREATE OR REPLACE FUNCTION public.record_inventory_purchase(
  p_item_id UUID,
  p_weight_add NUMERIC DEFAULT 0,
  p_qty_add NUMERIC DEFAULT 0,
  p_total_cost NUMERIC DEFAULT 0,
  p_payment_mode TEXT DEFAULT 'cash_drawer',
  p_supplier_name TEXT DEFAULT NULL,
  p_note TEXT DEFAULT NULL,
  p_supplier_phone TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_item public.inventory_items%ROWTYPE;
  v_w_add NUMERIC(10, 2) := 0;
  v_q_add NUMERIC(10, 2) := 0;
  v_cost NUMERIC(10, 2) := GREATEST(0, ROUND(COALESCE(p_total_cost, 0), 2));
  v_pay_mode TEXT := lower(BTRIM(COALESCE(p_payment_mode, 'cash_drawer')));
  v_supplier TEXT := NULLIF(LEFT(BTRIM(COALESCE(p_supplier_name, '')), 100), '');
  v_supplier_phone TEXT := NULLIF(LEFT(BTRIM(COALESCE(p_supplier_phone, '')), 30), '');
  v_note TEXT := NULLIF(LEFT(BTRIM(COALESCE(p_note, '')), 180), '');
  v_new_weight NUMERIC(10, 2);
  v_new_qty NUMERIC(10, 2);
  v_new_full_weight NUMERIC(10, 2);
  v_new_full_qty NUMERIC(10, 2);
  v_old_units NUMERIC(10, 2) := 0;
  v_add_units NUMERIC(10, 2) := 0;
  v_new_avg_cost NUMERIC(10, 2);
  v_new_status TEXT;
  v_updated public.inventory_items%ROWTYPE;
BEGIN
  IF v_pay_mode NOT IN ('cash_drawer', 'upi', 'bank', 'credit_udhar') THEN
    RAISE EXCEPTION 'Invalid payment_mode: %', v_pay_mode;
  END IF;

  SELECT * INTO v_item
  FROM public.inventory_items
  WHERE id = p_item_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Inventory item not found';
  END IF;

  IF v_item.tracking_mode = 'weight' THEN
    v_w_add := GREATEST(0, ROUND(COALESCE(p_weight_add, 0), 2));
    v_q_add := 0;
  ELSIF v_item.tracking_mode = 'quantity' THEN
    v_w_add := 0;
    v_q_add := GREATEST(0, ROUND(COALESCE(p_qty_add, 0), 2));
  ELSE
    v_w_add := GREATEST(0, ROUND(COALESCE(p_weight_add, 0), 2));
    v_q_add := GREATEST(0, ROUND(COALESCE(p_qty_add, 0), 2));
  END IF;

  IF v_w_add <= 0 AND v_q_add <= 0 THEN
    RAISE EXCEPTION 'Purchase weight or quantity added must be greater than 0';
  END IF;

  v_new_weight := ROUND(GREATEST(0, v_item.weight_value + v_w_add), 2);
  v_new_qty := ROUND(GREATEST(0, v_item.qty_value + v_q_add), 2);
  v_new_full_weight := CASE
    WHEN v_item.tracking_mode = 'quantity' THEN 0
    ELSE ROUND(GREATEST(COALESCE(v_item.full_weight_capacity, 0), v_new_weight, COALESCE(v_item.min_par_weight, 0)), 2)
  END;
  v_new_full_qty := CASE
    WHEN v_item.tracking_mode = 'weight' THEN 0
    ELSE ROUND(GREATEST(COALESCE(v_item.full_qty_capacity, 0), v_new_qty, COALESCE(v_item.min_par_qty, 0)), 2)
  END;

  IF v_item.tracking_mode = 'quantity' THEN
    v_old_units := GREATEST(0, v_item.qty_value);
    v_add_units := v_q_add;
  ELSIF v_item.tracking_mode = 'weight' THEN
    v_old_units := GREATEST(0, v_item.weight_value);
    v_add_units := v_w_add;
  ELSE
    IF v_w_add > 0 THEN
      v_old_units := GREATEST(0, v_item.weight_value);
      v_add_units := v_w_add;
    ELSE
      v_old_units := GREATEST(0, v_item.qty_value);
      v_add_units := v_q_add;
    END IF;
  END IF;

  v_new_avg_cost := COALESCE(v_item.avg_unit_cost, 0);
  IF v_cost > 0 AND v_add_units > 0 THEN
    v_new_avg_cost := ROUND(((v_old_units * COALESCE(v_item.avg_unit_cost, 0)) + v_cost) / (v_old_units + v_add_units), 2);
  END IF;

  IF v_item.tracking_mode = 'weight' THEN
    IF v_new_weight <= 0 THEN
      v_new_status := 'out_of_stock';
    ELSIF v_new_weight > COALESCE(v_item.min_par_weight, 0) THEN
      v_new_status := 'in_stock';
    ELSE
      v_new_status := 'low';
    END IF;
  ELSIF v_item.tracking_mode = 'quantity' THEN
    IF v_new_qty <= 0 THEN
      v_new_status := 'out_of_stock';
    ELSIF v_new_qty > COALESCE(v_item.min_par_qty, 0) THEN
      v_new_status := 'in_stock';
    ELSE
      v_new_status := 'low';
    END IF;
  ELSE
    IF v_new_weight <= 0 AND v_new_qty <= 0 THEN
      v_new_status := 'out_of_stock';
    ELSIF v_new_weight > COALESCE(v_item.min_par_weight, 0) AND v_new_qty > COALESCE(v_item.min_par_qty, 0) THEN
      v_new_status := 'in_stock';
    ELSE
      v_new_status := 'low';
    END IF;
  END IF;

  UPDATE public.inventory_items
  SET
    weight_value = v_new_weight,
    qty_value = v_new_qty,
    full_weight_capacity = v_new_full_weight,
    full_qty_capacity = v_new_full_qty,
    avg_unit_cost = v_new_avg_cost,
    supplier_name = COALESCE(v_supplier, supplier_name),
    supplier_phone = COALESCE(v_supplier_phone, supplier_phone),
    stock_status = v_new_status,
    chef_alert_active = FALSE,
    chef_alert_note = NULL,
    chef_alert_at = NULL,
    updated_at = now()
  WHERE id = v_item.id
  RETURNING * INTO v_updated;

  INSERT INTO public.inventory_transactions (
    item_id, tx_type, weight_delta, qty_delta, total_cost,
    payment_mode, supplier_name, supplier_phone, reason, actor_role
  )
  VALUES (
    v_item.id,
    'purchase',
    v_w_add,
    v_q_add,
    v_cost,
    v_pay_mode,
    COALESCE(v_supplier, v_item.supplier_name),
    COALESCE(v_supplier_phone, v_item.supplier_phone),
    COALESCE(v_note, 'Stock Purchase'),
    'admin'
  );

  RETURN to_jsonb(v_updated);
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. Update chef_update_inventory_status to include capacity & ratio (non-financial)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.chef_update_inventory_status(
  p_item_id UUID,
  p_status TEXT,
  p_note TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_item public.inventory_items%ROWTYPE;
  v_status TEXT := lower(BTRIM(COALESCE(p_status, '')));
  v_clean_note TEXT := NULLIF(LEFT(BTRIM(COALESCE(p_note, '')), 140), '');
  v_alert_note TEXT := NULL;
  v_w_delta NUMERIC(10, 2) := 0;
  v_q_delta NUMERIC(10, 2) := 0;
  v_updated public.inventory_items%ROWTYPE;
BEGIN
  IF v_status NOT IN ('in_stock', 'low', 'out_of_stock') THEN
    RAISE EXCEPTION 'Invalid stock status: %. Must be in_stock, low, or out_of_stock.', v_status;
  END IF;

  SELECT * INTO v_item
  FROM public.inventory_items
  WHERE id = p_item_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Inventory item not found';
  END IF;

  IF v_status = 'out_of_stock' THEN
    v_w_delta := -GREATEST(0, v_item.weight_value);
    v_q_delta := -GREATEST(0, v_item.qty_value);
    v_alert_note := COALESCE(v_clean_note, 'Marked Out of Stock by Chef');

    UPDATE public.inventory_items
    SET
      stock_status = 'out_of_stock',
      weight_value = 0,
      qty_value = 0,
      chef_alert_active = TRUE,
      chef_alert_at = now(),
      chef_alert_note = v_alert_note,
      updated_at = now()
    WHERE id = v_item.id
    RETURNING * INTO v_updated;
  ELSIF v_status = 'low' THEN
    v_alert_note := COALESCE(v_clean_note, 'Running Low — Kitchen Alert');

    UPDATE public.inventory_items
    SET
      stock_status = 'low',
      chef_alert_active = TRUE,
      chef_alert_at = now(),
      chef_alert_note = v_alert_note,
      updated_at = now()
    WHERE id = v_item.id
    RETURNING * INTO v_updated;
  ELSE
    v_alert_note := COALESCE(v_clean_note, 'Marked In Stock by Chef');

    UPDATE public.inventory_items
    SET
      stock_status = 'in_stock',
      chef_alert_active = FALSE,
      chef_alert_note = NULL,
      chef_alert_at = NULL,
      updated_at = now()
    WHERE id = v_item.id
    RETURNING * INTO v_updated;
  END IF;

  INSERT INTO public.inventory_transactions (
    item_id, tx_type, weight_delta, qty_delta, total_cost,
    payment_mode, supplier_name, supplier_phone, reason, actor_role
  )
  VALUES (
    v_item.id,
    'chef_flag',
    v_w_delta,
    v_q_delta,
    0,
    NULL,
    NULL,
    NULL,
    v_alert_note,
    'kitchen'
  );

  RETURN jsonb_build_object(
    'id', v_updated.id,
    'name', v_updated.name,
    'category', v_updated.category,
    'tracking_mode', v_updated.tracking_mode,
    'weight_value', v_updated.weight_value,
    'weight_unit', v_updated.weight_unit,
    'full_weight_capacity', COALESCE(v_updated.full_weight_capacity, 0),
    'qty_value', v_updated.qty_value,
    'qty_unit', v_updated.qty_unit,
    'full_qty_capacity', COALESCE(v_updated.full_qty_capacity, 0),
    'unit_weight_ratio', v_updated.unit_weight_ratio,
    'stock_status', v_updated.stock_status,
    'linked_dish_names', COALESCE(v_updated.linked_dish_names, '{}'::text[]),
    'chef_alert_active', v_updated.chef_alert_active,
    'updated_at', v_updated.updated_at
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. New RPC: admin_adjust_inventory_quantity (Debounced Admin +/- stepper)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_adjust_inventory_quantity(
  p_item_id UUID,
  p_weight_delta NUMERIC DEFAULT 0,
  p_qty_delta NUMERIC DEFAULT 0,
  p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_item public.inventory_items%ROWTYPE;
  v_w_delta NUMERIC(10, 2) := 0;
  v_q_delta NUMERIC(10, 2) := 0;
  v_new_weight NUMERIC(10, 2);
  v_new_qty NUMERIC(10, 2);
  v_actual_w_delta NUMERIC(10, 2);
  v_actual_q_delta NUMERIC(10, 2);
  v_new_full_weight NUMERIC(10, 2);
  v_new_full_qty NUMERIC(10, 2);
  v_new_status TEXT;
  v_reason TEXT := NULLIF(LEFT(BTRIM(COALESCE(p_reason, '')), 180), '');
  v_updated public.inventory_items%ROWTYPE;
BEGIN
  SELECT * INTO v_item
  FROM public.inventory_items
  WHERE id = p_item_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Inventory item not found';
  END IF;

  IF v_item.tracking_mode = 'weight' THEN
    v_w_delta := ROUND(COALESCE(p_weight_delta, 0), 2);
    v_q_delta := 0;
  ELSIF v_item.tracking_mode = 'quantity' THEN
    v_w_delta := 0;
    v_q_delta := ROUND(COALESCE(p_qty_delta, 0), 2);
  ELSE
    v_w_delta := ROUND(COALESCE(p_weight_delta, 0), 2);
    v_q_delta := ROUND(COALESCE(p_qty_delta, 0), 2);
  END IF;

  IF v_w_delta = 0 AND v_q_delta = 0 THEN
    RETURN to_jsonb(v_item);
  END IF;

  v_new_weight := ROUND(GREATEST(0, v_item.weight_value + v_w_delta), 2);
  v_new_qty := ROUND(GREATEST(0, v_item.qty_value + v_q_delta), 2);
  v_actual_w_delta := ROUND(v_new_weight - v_item.weight_value, 2);
  v_actual_q_delta := ROUND(v_new_qty - v_item.qty_value, 2);

  v_new_full_weight := CASE
    WHEN v_item.tracking_mode = 'quantity' THEN 0
    ELSE ROUND(GREATEST(COALESCE(v_item.full_weight_capacity, 0), v_new_weight, COALESCE(v_item.min_par_weight, 0)), 2)
  END;
  v_new_full_qty := CASE
    WHEN v_item.tracking_mode = 'weight' THEN 0
    ELSE ROUND(GREATEST(COALESCE(v_item.full_qty_capacity, 0), v_new_qty, COALESCE(v_item.min_par_qty, 0)), 2)
  END;

  IF v_item.tracking_mode = 'weight' THEN
    IF v_new_weight <= 0 THEN
      v_new_status := 'out_of_stock';
    ELSIF v_new_weight <= COALESCE(v_item.min_par_weight, 0) THEN
      v_new_status := 'low';
    ELSE
      v_new_status := 'in_stock';
    END IF;
  ELSIF v_item.tracking_mode = 'quantity' THEN
    IF v_new_qty <= 0 THEN
      v_new_status := 'out_of_stock';
    ELSIF v_new_qty <= COALESCE(v_item.min_par_qty, 0) THEN
      v_new_status := 'low';
    ELSE
      v_new_status := 'in_stock';
    END IF;
  ELSE
    IF v_new_weight <= 0 AND v_new_qty <= 0 THEN
      v_new_status := 'out_of_stock';
    ELSIF v_new_weight <= 0 OR v_new_qty <= 0 OR v_new_weight <= COALESCE(v_item.min_par_weight, 0) OR v_new_qty <= COALESCE(v_item.min_par_qty, 0) THEN
      v_new_status := 'low';
    ELSE
      v_new_status := 'in_stock';
    END IF;
  END IF;

  UPDATE public.inventory_items
  SET
    weight_value = v_new_weight,
    qty_value = v_new_qty,
    full_weight_capacity = v_new_full_weight,
    full_qty_capacity = v_new_full_qty,
    stock_status = v_new_status,
    chef_alert_active = CASE WHEN v_new_status = 'in_stock' THEN FALSE ELSE chef_alert_active END,
    chef_alert_note = CASE WHEN v_new_status = 'in_stock' THEN NULL ELSE chef_alert_note END,
    chef_alert_at = CASE WHEN v_new_status = 'in_stock' THEN NULL ELSE chef_alert_at END,
    updated_at = now()
  WHERE id = v_item.id
  RETURNING * INTO v_updated;

  IF v_actual_w_delta <> 0 OR v_actual_q_delta <> 0 THEN
    INSERT INTO public.inventory_transactions (
      item_id, tx_type, weight_delta, qty_delta, total_cost,
      payment_mode, supplier_name, supplier_phone, reason, actor_role
    )
    VALUES (
      v_item.id,
      'adjustment',
      v_actual_w_delta,
      v_actual_q_delta,
      0,
      NULL,
      NULL,
      NULL,
      COALESCE(v_reason, 'Admin Quick +/- Adjustment'),
      'admin'
    );
  END IF;

  RETURN to_jsonb(v_updated);
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. New RPC: chef_adjust_inventory_quantity (Debounced Kitchen -/+ stepper)
--    Strictly returns sanitized non-financial JSON only (no supplier/cost data)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.chef_adjust_inventory_quantity(
  p_item_id UUID,
  p_weight_delta NUMERIC DEFAULT 0,
  p_qty_delta NUMERIC DEFAULT 0,
  p_note TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_item public.inventory_items%ROWTYPE;
  v_w_delta NUMERIC(10, 2) := 0;
  v_q_delta NUMERIC(10, 2) := 0;
  v_new_weight NUMERIC(10, 2);
  v_new_qty NUMERIC(10, 2);
  v_actual_w_delta NUMERIC(10, 2);
  v_actual_q_delta NUMERIC(10, 2);
  v_new_status TEXT;
  v_clean_note TEXT := NULLIF(LEFT(BTRIM(COALESCE(p_note, '')), 140), '');
  v_is_net_deduction BOOLEAN := FALSE;
  v_tx_type TEXT := 'adjustment';
  v_updated public.inventory_items%ROWTYPE;
BEGIN
  SELECT * INTO v_item
  FROM public.inventory_items
  WHERE id = p_item_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Inventory item not found';
  END IF;

  IF v_item.tracking_mode = 'weight' THEN
    v_w_delta := ROUND(COALESCE(p_weight_delta, 0), 2);
    v_q_delta := 0;
  ELSIF v_item.tracking_mode = 'quantity' THEN
    v_w_delta := 0;
    v_q_delta := ROUND(COALESCE(p_qty_delta, 0), 2);
  ELSE
    v_w_delta := ROUND(COALESCE(p_weight_delta, 0), 2);
    v_q_delta := ROUND(COALESCE(p_qty_delta, 0), 2);
  END IF;

  IF v_w_delta <> 0 OR v_q_delta <> 0 THEN
    v_new_weight := ROUND(GREATEST(0, v_item.weight_value + v_w_delta), 2);
    v_new_qty := ROUND(GREATEST(0, v_item.qty_value + v_q_delta), 2);
    v_actual_w_delta := ROUND(v_new_weight - v_item.weight_value, 2);
    v_actual_q_delta := ROUND(v_new_qty - v_item.qty_value, 2);

    IF v_item.tracking_mode = 'weight' THEN
      IF v_new_weight <= 0 THEN
        v_new_status := 'out_of_stock';
      ELSIF v_new_weight <= COALESCE(v_item.min_par_weight, 0) THEN
        v_new_status := 'low';
      ELSE
        v_new_status := 'in_stock';
      END IF;
    ELSIF v_item.tracking_mode = 'quantity' THEN
      IF v_new_qty <= 0 THEN
        v_new_status := 'out_of_stock';
      ELSIF v_new_qty <= COALESCE(v_item.min_par_qty, 0) THEN
        v_new_status := 'low';
      ELSE
        v_new_status := 'in_stock';
      END IF;
    ELSE
      IF v_new_weight <= 0 AND v_new_qty <= 0 THEN
        v_new_status := 'out_of_stock';
      ELSIF v_new_weight <= 0 OR v_new_qty <= 0 OR v_new_weight <= COALESCE(v_item.min_par_weight, 0) OR v_new_qty <= COALESCE(v_item.min_par_qty, 0) THEN
        v_new_status := 'low';
      ELSE
        v_new_status := 'in_stock';
      END IF;
    END IF;

    v_is_net_deduction := (v_actual_w_delta < 0 OR v_actual_q_delta < 0) AND (v_actual_w_delta <= 0 AND v_actual_q_delta <= 0);
    v_tx_type := CASE WHEN v_is_net_deduction THEN 'usage' ELSE 'adjustment' END;

    UPDATE public.inventory_items
    SET
      weight_value = v_new_weight,
      qty_value = v_new_qty,
      stock_status = v_new_status,
      chef_alert_active = CASE
        WHEN v_new_status IN ('out_of_stock', 'low') THEN TRUE
        ELSE FALSE
      END,
      chef_alert_at = CASE
        WHEN v_new_status IN ('out_of_stock', 'low') THEN COALESCE(chef_alert_at, now())
        ELSE NULL
      END,
      chef_alert_note = CASE
        WHEN v_new_status = 'out_of_stock' THEN COALESCE(v_clean_note, 'Reduced to Out of Stock by Chef')
        WHEN v_new_status = 'low' THEN COALESCE(v_clean_note, 'Running Low — Kitchen Usage')
        ELSE NULL
      END,
      updated_at = now()
    WHERE id = v_item.id
    RETURNING * INTO v_updated;

    IF v_actual_w_delta <> 0 OR v_actual_q_delta <> 0 THEN
      INSERT INTO public.inventory_transactions (
        item_id, tx_type, weight_delta, qty_delta, total_cost,
        payment_mode, supplier_name, supplier_phone, reason, actor_role
      )
      VALUES (
        v_item.id,
        v_tx_type,
        v_actual_w_delta,
        v_actual_q_delta,
        0,
        NULL,
        NULL,
        NULL,
        COALESCE(v_clean_note, CASE WHEN v_is_net_deduction THEN 'Kitchen Usage (-)' ELSE 'Kitchen Undo (+)' END),
        'kitchen'
      );
    END IF;
  ELSE
    v_updated := v_item;
  END IF;

  RETURN jsonb_build_object(
    'id', v_updated.id,
    'name', v_updated.name,
    'category', v_updated.category,
    'tracking_mode', v_updated.tracking_mode,
    'weight_value', v_updated.weight_value,
    'weight_unit', v_updated.weight_unit,
    'full_weight_capacity', COALESCE(v_updated.full_weight_capacity, 0),
    'qty_value', v_updated.qty_value,
    'qty_unit', v_updated.qty_unit,
    'full_qty_capacity', COALESCE(v_updated.full_qty_capacity, 0),
    'unit_weight_ratio', v_updated.unit_weight_ratio,
    'stock_status', v_updated.stock_status,
    'linked_dish_names', COALESCE(v_updated.linked_dish_names, '{}'::text[]),
    'chef_alert_active', v_updated.chef_alert_active,
    'updated_at', v_updated.updated_at
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 7. Strict EXECUTE Permissions (service_role only on all inventory RPCs)
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.record_inventory_purchase(UUID, NUMERIC, NUMERIC, NUMERIC, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_inventory_purchase(UUID, NUMERIC, NUMERIC, NUMERIC, TEXT, TEXT, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.chef_update_inventory_status(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.chef_update_inventory_status(UUID, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.admin_adjust_inventory_quantity(UUID, NUMERIC, NUMERIC, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_adjust_inventory_quantity(UUID, NUMERIC, NUMERIC, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.chef_adjust_inventory_quantity(UUID, NUMERIC, NUMERIC, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.chef_adjust_inventory_quantity(UUID, NUMERIC, NUMERIC, TEXT) TO service_role;

RESET lock_timeout;

COMMIT;
