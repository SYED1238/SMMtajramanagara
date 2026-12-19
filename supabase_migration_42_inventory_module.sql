-- ============================================================================
-- SMM TAJ IMPERIA — SUPABASE MIGRATION 42
-- Inventory Module: Raw Stock (Weight / Quantity / Both), Audit Ledger &
-- Atomic RPCs for Purchases, Wastage/Usage, and Chef Kitchen Stock Alerts
-- ============================================================================
-- 1. Standalone additive migration — zero changes to Menu Stock, Delivery,
--    Dine-In, Parcel, or Waiter tables.
-- 2. Creates public.inventory_items (with Realtime enabled) and
--    public.inventory_transactions (service_role only — financial audit log).
-- 3. Creates 3 atomic SECURITY DEFINER RPCs:
--    - record_inventory_purchase
--    - record_inventory_deduction_or_waste
--    - chef_update_inventory_status (returns sanitized non-financial fields only)
-- ============================================================================

BEGIN;

SET lock_timeout = '5s';

-- ----------------------------------------------------------------------------
-- 1. Raw Inventory Items (Weight, Quantity, or Both)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.inventory_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL UNIQUE,
  category TEXT NOT NULL,
  tracking_mode TEXT NOT NULL DEFAULT 'weight',
  weight_value NUMERIC(10, 2) NOT NULL DEFAULT 0,
  weight_unit TEXT NOT NULL DEFAULT 'kg',
  min_par_weight NUMERIC(10, 2) NOT NULL DEFAULT 0,
  qty_value NUMERIC(10, 2) NOT NULL DEFAULT 0,
  qty_unit TEXT NOT NULL DEFAULT 'pcs',
  min_par_qty NUMERIC(10, 2) NOT NULL DEFAULT 0,
  unit_weight_ratio NUMERIC(10, 3) DEFAULT NULL,
  avg_unit_cost NUMERIC(10, 2) NOT NULL DEFAULT 0,
  stock_status TEXT NOT NULL DEFAULT 'in_stock',
  linked_dish_names TEXT[] NOT NULL DEFAULT '{}',
  chef_alert_active BOOLEAN NOT NULL DEFAULT FALSE,
  chef_alert_note TEXT DEFAULT NULL,
  chef_alert_at TIMESTAMPTZ DEFAULT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_inventory_items_category CHECK (
    category IN ('Vegs', 'Meat', 'Dairy', 'Dry & Masala', 'Packaging', 'Beverages', 'Other')
  ),
  CONSTRAINT chk_inventory_items_tracking_mode CHECK (
    tracking_mode IN ('weight', 'quantity', 'both')
  ),
  CONSTRAINT chk_inventory_items_weight_nonneg CHECK (weight_value >= 0 AND min_par_weight >= 0),
  CONSTRAINT chk_inventory_items_weight_unit CHECK (weight_unit IN ('kg', 'g', 'L', 'ml')),
  CONSTRAINT chk_inventory_items_qty_nonneg CHECK (qty_value >= 0 AND min_par_qty >= 0),
  CONSTRAINT chk_inventory_items_qty_unit CHECK (
    qty_unit IN ('pcs', 'pack', 'box', 'bottle', 'tray', 'bag', 'cylinder')
  ),
  CONSTRAINT chk_inventory_items_unit_weight_ratio CHECK (
    unit_weight_ratio IS NULL OR unit_weight_ratio >= 0
  ),
  CONSTRAINT chk_inventory_items_avg_cost_nonneg CHECK (avg_unit_cost >= 0),
  CONSTRAINT chk_inventory_items_stock_status CHECK (
    stock_status IN ('in_stock', 'low', 'out_of_stock')
  )
);

CREATE INDEX IF NOT EXISTS idx_inventory_items_category_active
  ON public.inventory_items(category, is_active, name);
CREATE INDEX IF NOT EXISTS idx_inventory_items_status_alert
  ON public.inventory_items(stock_status, chef_alert_active)
  WHERE is_active = TRUE;

-- ----------------------------------------------------------------------------
-- 2. Inventory Transactions Ledger (Purchases, Usage, Wastage, Chef Flags)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.inventory_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id UUID NOT NULL REFERENCES public.inventory_items(id) ON DELETE CASCADE,
  tx_type TEXT NOT NULL,
  weight_delta NUMERIC(10, 2) NOT NULL DEFAULT 0,
  qty_delta NUMERIC(10, 2) NOT NULL DEFAULT 0,
  total_cost NUMERIC(10, 2) NOT NULL DEFAULT 0,
  payment_mode TEXT DEFAULT NULL,
  supplier_name TEXT DEFAULT NULL,
  reason TEXT DEFAULT NULL,
  actor_role TEXT NOT NULL DEFAULT 'admin',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_inventory_tx_type CHECK (
    tx_type IN ('purchase', 'usage', 'wastage', 'adjustment', 'chef_flag')
  ),
  CONSTRAINT chk_inventory_tx_payment_mode CHECK (
    payment_mode IS NULL OR payment_mode IN ('cash_drawer', 'upi', 'bank', 'credit_udhar')
  ),
  CONSTRAINT chk_inventory_tx_actor_role CHECK (
    actor_role IN ('admin', 'kitchen')
  )
);

CREATE INDEX IF NOT EXISTS idx_inventory_transactions_item_created
  ON public.inventory_transactions(item_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_inventory_transactions_type_created
  ON public.inventory_transactions(tx_type, created_at DESC);

-- ----------------------------------------------------------------------------
-- 3. Row-Level Security & Supabase Realtime Publication
-- ----------------------------------------------------------------------------
-- inventory_items: writes strictly via service_role/RPC; SELECT allowed for Realtime
ALTER TABLE public.inventory_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.inventory_items FROM PUBLIC;
REVOKE ALL ON TABLE public.inventory_items FROM anon;
REVOKE ALL ON TABLE public.inventory_items FROM authenticated;
GRANT SELECT ON TABLE public.inventory_items TO anon, authenticated;
GRANT ALL ON TABLE public.inventory_items TO service_role;

DROP POLICY IF EXISTS public_read_inventory_items ON public.inventory_items;
CREATE POLICY public_read_inventory_items ON public.inventory_items
  FOR SELECT TO anon, authenticated USING (true);

DROP POLICY IF EXISTS service_role_manage_inventory_items ON public.inventory_items;
CREATE POLICY service_role_manage_inventory_items ON public.inventory_items
  FOR ALL TO service_role USING (true) WITH CHECK (true);

-- inventory_transactions: strictly service_role ONLY (protects supplier/cost/udhar privacy)
ALTER TABLE public.inventory_transactions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.inventory_transactions FROM PUBLIC;
REVOKE ALL ON TABLE public.inventory_transactions FROM anon;
REVOKE ALL ON TABLE public.inventory_transactions FROM authenticated;
GRANT ALL ON TABLE public.inventory_transactions TO service_role;

DROP POLICY IF EXISTS service_role_manage_inventory_transactions ON public.inventory_transactions;
CREATE POLICY service_role_manage_inventory_transactions ON public.inventory_transactions
  FOR ALL TO service_role USING (true) WITH CHECK (true);

ALTER TABLE public.inventory_items REPLICA IDENTITY FULL;

DO $$
BEGIN
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.inventory_items; EXCEPTION WHEN others THEN NULL; END;
END $$;

-- ----------------------------------------------------------------------------
-- 4. Atomic Postgres RPCs
-- ----------------------------------------------------------------------------

-- 4A. Record Purchase (Respects tracking_mode, recalculates stock_status & avg_unit_cost, clears chef alert)
CREATE OR REPLACE FUNCTION public.record_inventory_purchase(
  p_item_id UUID,
  p_weight_add NUMERIC DEFAULT 0,
  p_qty_add NUMERIC DEFAULT 0,
  p_total_cost NUMERIC DEFAULT 0,
  p_payment_mode TEXT DEFAULT 'cash_drawer',
  p_supplier_name TEXT DEFAULT NULL,
  p_note TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_item public.inventory_items%ROWTYPE;
  v_w_add NUMERIC(10, 2) := 0;
  v_q_add NUMERIC(10, 2) := 0;
  v_cost NUMERIC(10, 2) := GREATEST(0, ROUND(COALESCE(p_total_cost, 0), 2));
  v_pay_mode TEXT := lower(BTRIM(COALESCE(p_payment_mode, 'cash_drawer')));
  v_supplier TEXT := NULLIF(LEFT(BTRIM(COALESCE(p_supplier_name, '')), 100), '');
  v_note TEXT := NULLIF(LEFT(BTRIM(COALESCE(p_note, '')), 180), '');
  v_new_weight NUMERIC(10, 2);
  v_new_qty NUMERIC(10, 2);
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
    avg_unit_cost = v_new_avg_cost,
    stock_status = v_new_status,
    chef_alert_active = FALSE,
    chef_alert_note = NULL,
    chef_alert_at = NULL,
    updated_at = now()
  WHERE id = v_item.id
  RETURNING * INTO v_updated;

  INSERT INTO public.inventory_transactions (
    item_id, tx_type, weight_delta, qty_delta, total_cost,
    payment_mode, supplier_name, reason, actor_role
  )
  VALUES (
    v_item.id,
    'purchase',
    v_w_add,
    v_q_add,
    v_cost,
    v_pay_mode,
    v_supplier,
    COALESCE(v_note, 'Stock Purchase'),
    'admin'
  );

  RETURN to_jsonb(v_updated);
END;
$$;

-- 4B. Record Usage or Wastage Deduction (Clamped at 0, recalculates stock_status, logs negative delta)
CREATE OR REPLACE FUNCTION public.record_inventory_deduction_or_waste(
  p_item_id UUID,
  p_tx_type TEXT,
  p_weight_sub NUMERIC DEFAULT 0,
  p_qty_sub NUMERIC DEFAULT 0,
  p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_item public.inventory_items%ROWTYPE;
  v_tx TEXT := lower(BTRIM(COALESCE(p_tx_type, 'wastage')));
  v_w_sub NUMERIC(10, 2) := 0;
  v_q_sub NUMERIC(10, 2) := 0;
  v_new_weight NUMERIC(10, 2);
  v_new_qty NUMERIC(10, 2);
  v_actual_w_sub NUMERIC(10, 2) := 0;
  v_actual_q_sub NUMERIC(10, 2) := 0;
  v_est_cost NUMERIC(10, 2) := 0;
  v_new_status TEXT;
  v_reason TEXT := NULLIF(LEFT(BTRIM(COALESCE(p_reason, '')), 180), '');
  v_updated public.inventory_items%ROWTYPE;
BEGIN
  IF v_tx NOT IN ('wastage', 'usage') THEN
    RAISE EXCEPTION 'Invalid deduction type: %. Must be wastage or usage.', v_tx;
  END IF;

  SELECT * INTO v_item
  FROM public.inventory_items
  WHERE id = p_item_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Inventory item not found';
  END IF;

  IF v_item.tracking_mode = 'weight' THEN
    v_w_sub := GREATEST(0, ROUND(COALESCE(p_weight_sub, 0), 2));
    v_q_sub := 0;
  ELSIF v_item.tracking_mode = 'quantity' THEN
    v_w_sub := 0;
    v_q_sub := GREATEST(0, ROUND(COALESCE(p_qty_sub, 0), 2));
  ELSE
    v_w_sub := GREATEST(0, ROUND(COALESCE(p_weight_sub, 0), 2));
    v_q_sub := GREATEST(0, ROUND(COALESCE(p_qty_sub, 0), 2));
  END IF;

  IF v_w_sub <= 0 AND v_q_sub <= 0 THEN
    RAISE EXCEPTION 'Deduction weight or quantity must be greater than 0';
  END IF;

  v_new_weight := ROUND(GREATEST(0, v_item.weight_value - v_w_sub), 2);
  v_new_qty := ROUND(GREATEST(0, v_item.qty_value - v_q_sub), 2);
  v_actual_w_sub := ROUND(GREATEST(0, v_item.weight_value - v_new_weight), 2);
  v_actual_q_sub := ROUND(GREATEST(0, v_item.qty_value - v_new_qty), 2);

  IF v_item.tracking_mode = 'quantity' THEN
    v_est_cost := ROUND(v_actual_q_sub * COALESCE(v_item.avg_unit_cost, 0), 2);
  ELSIF v_actual_w_sub > 0 THEN
    v_est_cost := ROUND(v_actual_w_sub * COALESCE(v_item.avg_unit_cost, 0), 2);
  ELSE
    v_est_cost := ROUND(v_actual_q_sub * COALESCE(v_item.avg_unit_cost, 0), 2);
  END IF;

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
    stock_status = v_new_status,
    updated_at = now()
  WHERE id = v_item.id
  RETURNING * INTO v_updated;

  INSERT INTO public.inventory_transactions (
    item_id, tx_type, weight_delta, qty_delta, total_cost,
    payment_mode, supplier_name, reason, actor_role
  )
  VALUES (
    v_item.id,
    v_tx,
    -v_actual_w_sub,
    -v_actual_q_sub,
    v_est_cost,
    NULL,
    NULL,
    COALESCE(v_reason, CASE WHEN v_tx = 'wastage' THEN 'Wastage / Spoilage' ELSE 'Kitchen Usage' END),
    'admin'
  );

  RETURN to_jsonb(v_updated);
END;
$$;

-- 4C. Chef Status Update from /kitchen-in (Strictly scoped to non-financial status flags)
CREATE OR REPLACE FUNCTION public.chef_update_inventory_status(
  p_item_id UUID,
  p_status TEXT,
  p_note TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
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
    payment_mode, supplier_name, reason, actor_role
  )
  VALUES (
    v_item.id,
    'chef_flag',
    v_w_delta,
    v_q_delta,
    0,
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
    'qty_value', v_updated.qty_value,
    'qty_unit', v_updated.qty_unit,
    'stock_status', v_updated.stock_status,
    'linked_dish_names', COALESCE(v_updated.linked_dish_names, '{}'::text[]),
    'chef_alert_active', v_updated.chef_alert_active,
    'updated_at', v_updated.updated_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.record_inventory_purchase(UUID, NUMERIC, NUMERIC, NUMERIC, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_inventory_purchase(UUID, NUMERIC, NUMERIC, NUMERIC, TEXT, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.record_inventory_deduction_or_waste(UUID, TEXT, NUMERIC, NUMERIC, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_inventory_deduction_or_waste(UUID, TEXT, NUMERIC, NUMERIC, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.chef_update_inventory_status(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.chef_update_inventory_status(UUID, TEXT, TEXT) TO service_role;

RESET lock_timeout;

COMMIT;
