-- ============================================================================
-- SMM TAJ IMPERIA — SUPABASE MIGRATION 44
-- Inventory Custom Categories & Item Photos (Cloudflare R2 image_url)
-- ============================================================================
-- 1. Creates public.inventory_categories (seeded with default 7 categories,
--    RLS enabled + Realtime enabled for live Admin/Kitchen category sync).
-- 2. Adds image_url column on public.inventory_items and replaces fixed 7-value
--    category CHECK constraint so Admin can create custom categories cleanly.
-- 3. Updates chef_update_inventory_status & chef_adjust_inventory_quantity
--    RPCs to include image_url in sanitized non-financial JSON payloads.
-- ============================================================================

BEGIN;

SET lock_timeout = '5s';

-- ----------------------------------------------------------------------------
-- 1. Dynamic Inventory Categories Table
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.inventory_categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL UNIQUE,
  sort_order INTEGER NOT NULL DEFAULT 70,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_inventory_categories_name_len CHECK (
    char_length(BTRIM(name)) BETWEEN 1 AND 60
  )
);

CREATE INDEX IF NOT EXISTS idx_inventory_categories_active_sort
  ON public.inventory_categories(is_active, sort_order, name);

INSERT INTO public.inventory_categories (name, sort_order, is_default, is_active)
VALUES
  ('Vegs', 10, TRUE, TRUE),
  ('Meat', 20, TRUE, TRUE),
  ('Dairy', 30, TRUE, TRUE),
  ('Dry & Masala', 40, TRUE, TRUE),
  ('Packaging', 50, TRUE, TRUE),
  ('Beverages', 60, TRUE, TRUE),
  ('Other', 990, TRUE, TRUE)
ON CONFLICT (name) DO NOTHING;

ALTER TABLE public.inventory_categories ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.inventory_categories FROM PUBLIC;
REVOKE ALL ON TABLE public.inventory_categories FROM anon;
REVOKE ALL ON TABLE public.inventory_categories FROM authenticated;
GRANT SELECT ON TABLE public.inventory_categories TO anon, authenticated;
GRANT ALL ON TABLE public.inventory_categories TO service_role;

DROP POLICY IF EXISTS public_read_inventory_categories ON public.inventory_categories;
CREATE POLICY public_read_inventory_categories ON public.inventory_categories
  FOR SELECT TO anon, authenticated USING (true);

DROP POLICY IF EXISTS service_role_manage_inventory_categories ON public.inventory_categories;
CREATE POLICY service_role_manage_inventory_categories ON public.inventory_categories
  FOR ALL TO service_role USING (true) WITH CHECK (true);

ALTER TABLE public.inventory_categories REPLICA IDENTITY FULL;

DO $$
BEGIN
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.inventory_categories; EXCEPTION WHEN others THEN NULL; END;
END $$;

-- ----------------------------------------------------------------------------
-- 2. Add image_url to inventory_items & Allow Custom Category Names
-- ----------------------------------------------------------------------------
ALTER TABLE public.inventory_items
  ADD COLUMN IF NOT EXISTS image_url TEXT DEFAULT NULL;

ALTER TABLE public.inventory_items
  DROP CONSTRAINT IF EXISTS chk_inventory_items_category;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_inventory_items_category_len'
  ) THEN
    ALTER TABLE public.inventory_items
      ADD CONSTRAINT chk_inventory_items_category_len
      CHECK (char_length(BTRIM(category)) BETWEEN 1 AND 60);
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 3. Update Chef RPCs so Kitchen Receives image_url (Strictly Non-Financial)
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
    'image_url', v_updated.image_url,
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
    'image_url', v_updated.image_url,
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

REVOKE ALL ON FUNCTION public.chef_update_inventory_status(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.chef_update_inventory_status(UUID, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.chef_adjust_inventory_quantity(UUID, NUMERIC, NUMERIC, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.chef_adjust_inventory_quantity(UUID, NUMERIC, NUMERIC, TEXT) TO service_role;

RESET lock_timeout;

COMMIT;
