-- ============================================================================
-- SMM TAJ IMPERIA — SUPABASE MIGRATION 39
-- Phase 3: Independent Parcel Workspace, Parcel Fee Config, Invoices & Live KDS
-- ============================================================================
-- 1. Standalone additive migration — zero modifications to Delivery, Dine-In,
--    or Waiter tables/RPCs.
-- 2. Creates independent parcel_categories, parcel_menu_items,
--    parcel_charge_settings, parcel_orders, and parcel_order_items tables.
-- 3. Creates atomic SECURITY DEFINER RPCs:
--    - create_parcel_order
--    - generate_parcel_bill (using unbroken sequence public.parcel_invoice_seq)
--    - settle_parcel_bill
--    - reject_parcel_order (with optional auto out-of-stock flag on parcel_menu_items)
-- 4. Enables RLS (writes strictly service_role only; SELECT for Realtime) and
--    registers parcel_* tables on supabase_realtime with REPLICA IDENTITY FULL.
-- ============================================================================

BEGIN;

SET lock_timeout = '5s';

-- ----------------------------------------------------------------------------
-- 1. Independent Parcel Categories
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.parcel_categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  slug TEXT NOT NULL DEFAULT '',
  emoji TEXT NOT NULL DEFAULT '🛍️',
  icon TEXT DEFAULT NULL,
  subtitle TEXT NOT NULL DEFAULT '',
  image TEXT NOT NULL DEFAULT '',
  tint TEXT NOT NULL DEFAULT '#F4EAE6',
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  source_category_id TEXT DEFAULT NULL,
  source_channel TEXT DEFAULT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_parcel_categories_source
  ON public.parcel_categories(source_channel, source_category_id)
  WHERE source_category_id IS NOT NULL AND source_channel IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_parcel_categories_sort
  ON public.parcel_categories(sort_order, created_at);

-- ----------------------------------------------------------------------------
-- 2. Independent Parcel Menu Items (Full Dish Parity + KOT Station)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.parcel_menu_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id UUID REFERENCES public.parcel_categories(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  short_desc TEXT NOT NULL DEFAULT '',
  price NUMERIC(10, 2) NOT NULL DEFAULT 0,
  original_price NUMERIC(10, 2) DEFAULT NULL,
  image_url TEXT NOT NULL DEFAULT '',
  r2_key TEXT NOT NULL DEFAULT '',
  is_veg BOOLEAN NOT NULL DEFAULT TRUE,
  diet TEXT NOT NULL DEFAULT 'Veg',
  badge TEXT NOT NULL DEFAULT '',
  time TEXT NOT NULL DEFAULT '15 Min',
  calories TEXT NOT NULL DEFAULT '',
  tint TEXT NOT NULL DEFAULT '#F5EAE7',
  variants JSONB NOT NULL DEFAULT '[]'::jsonb,
  portion_variants JSONB DEFAULT NULL,
  addons JSONB NOT NULL DEFAULT '[]'::jsonb,
  detail_options JSONB DEFAULT NULL,
  combo_items JSONB DEFAULT NULL,
  is_combo BOOLEAN NOT NULL DEFAULT FALSE,
  tags TEXT[] NOT NULL DEFAULT '{}',
  sort_order INTEGER NOT NULL DEFAULT 0,
  kot_station TEXT NOT NULL DEFAULT 'Main Kitchen',
  is_available BOOLEAN NOT NULL DEFAULT TRUE,
  source_item_id TEXT DEFAULT NULL,
  source_channel TEXT DEFAULT NULL,
  source_price NUMERIC(10, 2) DEFAULT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_parcel_item_price CHECK (price >= 0),
  CONSTRAINT chk_parcel_item_kot_station CHECK (kot_station IN ('Main Kitchen', 'Tandoor', 'Beverages', 'Desserts'))
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_parcel_menu_items_source
  ON public.parcel_menu_items(source_channel, source_item_id)
  WHERE source_item_id IS NOT NULL AND source_channel IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_parcel_menu_items_category
  ON public.parcel_menu_items(category_id, sort_order, created_at);
CREATE INDEX IF NOT EXISTS idx_parcel_menu_items_station
  ON public.parcel_menu_items(kot_station, is_available);

-- ----------------------------------------------------------------------------
-- 3. Parcel GST, Dedicated Parcel Fee & UPI QR Settings (Single Row id = 1)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.parcel_charge_settings (
  id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  gst_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  gst_scheme TEXT NOT NULL DEFAULT 'regular_5' CHECK (gst_scheme IN ('regular_5', 'specified_18', 'composition', 'custom', 'none')),
  gst_mode TEXT NOT NULL DEFAULT 'exclusive' CHECK (gst_mode IN ('exclusive', 'inclusive')),
  cgst_percent NUMERIC(5, 2) NOT NULL DEFAULT 2.50,
  sgst_percent NUMERIC(5, 2) NOT NULL DEFAULT 2.50,
  gstin TEXT NOT NULL DEFAULT '',
  fssai_number TEXT NOT NULL DEFAULT '',
  sac_code TEXT NOT NULL DEFAULT '996331',
  invoice_prefix TEXT NOT NULL DEFAULT 'SMM-PRC-',
  parcel_fee_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  parcel_fee_mode TEXT NOT NULL DEFAULT 'per_order' CHECK (parcel_fee_mode IN ('per_item', 'per_order')),
  parcel_fee_amount NUMERIC(10, 2) NOT NULL DEFAULT 10.00,
  parcel_fee_taxable BOOLEAN NOT NULL DEFAULT TRUE,
  extra_charges JSONB NOT NULL DEFAULT '[]'::jsonb,
  auto_round_off BOOLEAN NOT NULL DEFAULT TRUE,
  upi_id TEXT NOT NULL DEFAULT '',
  upi_payee_name TEXT NOT NULL DEFAULT 'SMM Taj Imperia',
  qr_enabled_on_bill BOOLEAN NOT NULL DEFAULT TRUE,
  bill_footer_note TEXT NOT NULL DEFAULT 'Thank you! Enjoy your takeaway!',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Seed 1 default row inheriting restaurant GSTIN/FSSAI/UPI from dine_in_charge_settings if present
INSERT INTO public.parcel_charge_settings (
  id, gstin, fssai_number, upi_id, upi_payee_name
)
SELECT
  1,
  COALESCE(d.gstin, ''),
  COALESCE(d.fssai_number, ''),
  COALESCE(d.upi_id, ''),
  COALESCE(NULLIF(BTRIM(d.upi_payee_name), ''), 'SMM Taj Imperia')
FROM public.dine_in_charge_settings d
WHERE d.id = 1
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.parcel_charge_settings (id)
VALUES (1)
ON CONFLICT (id) DO NOTHING;

-- ----------------------------------------------------------------------------
-- 4. Parcel Counter Orders & Line Items (Live KDS + Cashier Bill It)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.parcel_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  token_number SERIAL,
  order_code TEXT NOT NULL UNIQUE,
  invoice_number TEXT UNIQUE DEFAULT NULL,
  customer_name TEXT DEFAULT NULL,
  customer_phone TEXT DEFAULT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'preparing', 'ready', 'collected', 'rejected', 'cancelled')),
  payment_status TEXT NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid', 'paid', 'refunded')),
  payment_mode TEXT DEFAULT NULL CHECK (payment_mode IS NULL OR payment_mode IN ('cash', 'upi', 'card', 'split')),
  payment_split JSONB DEFAULT NULL,
  subtotal NUMERIC(10, 2) NOT NULL DEFAULT 0,
  parcel_fee_mode TEXT DEFAULT NULL CHECK (parcel_fee_mode IS NULL OR parcel_fee_mode IN ('per_item', 'per_order', 'none')),
  parcel_fee_rate NUMERIC(10, 2) NOT NULL DEFAULT 0,
  parcel_fee_total NUMERIC(10, 2) NOT NULL DEFAULT 0,
  parcel_fee_taxable BOOLEAN NOT NULL DEFAULT TRUE,
  extra_charges_total NUMERIC(10, 2) NOT NULL DEFAULT 0,
  cgst NUMERIC(10, 2) NOT NULL DEFAULT 0,
  sgst NUMERIC(10, 2) NOT NULL DEFAULT 0,
  discount_amount NUMERIC(10, 2) NOT NULL DEFAULT 0,
  discount_reason TEXT DEFAULT NULL,
  round_off NUMERIC(10, 2) NOT NULL DEFAULT 0,
  grand_total NUMERIC(10, 2) NOT NULL DEFAULT 0,
  rejection_reason TEXT DEFAULT NULL,
  out_of_stock_items JSONB NOT NULL DEFAULT '[]'::jsonb,
  rejected_at TIMESTAMPTZ DEFAULT NULL,
  preparing_at TIMESTAMPTZ DEFAULT NULL,
  ready_at TIMESTAMPTZ DEFAULT NULL,
  billed_at TIMESTAMPTZ DEFAULT NULL,
  settled_at TIMESTAMPTZ DEFAULT NULL,
  collected_at TIMESTAMPTZ DEFAULT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_parcel_orders_status_created
  ON public.parcel_orders(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_parcel_orders_settled_at
  ON public.parcel_orders(settled_at DESC)
  WHERE payment_status = 'paid';

CREATE TABLE IF NOT EXISTS public.parcel_order_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  parcel_order_id UUID NOT NULL REFERENCES public.parcel_orders(id) ON DELETE CASCADE,
  menu_item_id UUID DEFAULT NULL,
  item_name TEXT NOT NULL,
  unit_price NUMERIC(10, 2) NOT NULL DEFAULT 0,
  qty INTEGER NOT NULL DEFAULT 1 CHECK (qty > 0),
  notes TEXT DEFAULT NULL,
  kot_station TEXT NOT NULL DEFAULT 'Main Kitchen' CHECK (kot_station IN ('Main Kitchen', 'Tandoor', 'Beverages', 'Desserts')),
  item_status TEXT NOT NULL DEFAULT 'pending' CHECK (item_status IN ('pending', 'preparing', 'ready', 'rejected')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_parcel_order_items_order_id
  ON public.parcel_order_items(parcel_order_id, created_at);

-- ----------------------------------------------------------------------------
-- 5. Sequential GST Invoice Numbering & Atomic Parcel RPCs
-- ----------------------------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS public.parcel_invoice_seq START 1 INCREMENT 1;

-- 5A. Create Parcel Order (subtotal + parcel fee + extras + GST + items)
CREATE OR REPLACE FUNCTION public.create_parcel_order(
  p_items_json JSONB,
  p_customer_name TEXT DEFAULT NULL,
  p_customer_phone TEXT DEFAULT NULL,
  p_parcel_fee_enabled BOOLEAN DEFAULT NULL,
  p_parcel_fee_mode TEXT DEFAULT NULL,
  p_parcel_fee_amount NUMERIC DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_cfg public.parcel_charge_settings%ROWTYPE;
  v_fee_enabled BOOLEAN;
  v_fee_mode TEXT;
  v_fee_rate NUMERIC(10, 2);
  v_fee_taxable BOOLEAN;
  v_items_sum NUMERIC(10, 2) := 0;
  v_total_qty INTEGER := 0;
  v_parcel_fee_total NUMERIC(10, 2) := 0;
  v_extra_total NUMERIC(10, 2) := 0;
  v_taxable_extra_total NUMERIC(10, 2) := 0;
  v_chg JSONB;
  v_chg_val NUMERIC(10, 2);
  v_chg_amt NUMERIC(10, 2);
  v_gst_active BOOLEAN;
  v_cgst_rate NUMERIC(5, 2) := 0;
  v_sgst_rate NUMERIC(5, 2) := 0;
  v_total_gst_rate NUMERIC(6, 2) := 0;
  v_is_inclusive BOOLEAN := FALSE;
  v_items_base_sub NUMERIC(10, 2) := 0;
  v_items_cgst NUMERIC(10, 2) := 0;
  v_items_sgst NUMERIC(10, 2) := 0;
  v_items_inc_gst NUMERIC(10, 2) := 0;
  v_charges_tax_base NUMERIC(10, 2) := 0;
  v_charges_cgst NUMERIC(10, 2) := 0;
  v_charges_sgst NUMERIC(10, 2) := 0;
  v_taxable_val NUMERIC(10, 2) := 0;
  v_cgst NUMERIC(10, 2) := 0;
  v_sgst NUMERIC(10, 2) := 0;
  v_pre_round NUMERIC(10, 2) := 0;
  v_round_off NUMERIC(10, 2) := 0;
  v_grand_total NUMERIC(10, 2) := 0;
  v_token INTEGER;
  v_order_code TEXT;
  v_order public.parcel_orders%ROWTYPE;
  v_item JSONB;
  v_qty INTEGER;
  v_price NUMERIC(10, 2);
  v_station TEXT;
  v_menu_id UUID;
BEGIN
  IF p_items_json IS NULL OR jsonb_typeof(p_items_json) <> 'array' OR jsonb_array_length(p_items_json) = 0 THEN
    RAISE EXCEPTION 'At least one item is required to create a parcel order';
  END IF;

  SELECT * INTO v_cfg FROM public.parcel_charge_settings WHERE id = 1;
  IF NOT FOUND THEN
    v_cfg.gst_enabled := TRUE;
    v_cfg.gst_scheme := 'regular_5';
    v_cfg.gst_mode := 'exclusive';
    v_cfg.cgst_percent := 2.50;
    v_cfg.sgst_percent := 2.50;
    v_cfg.parcel_fee_enabled := TRUE;
    v_cfg.parcel_fee_mode := 'per_order';
    v_cfg.parcel_fee_amount := 10.00;
    v_cfg.parcel_fee_taxable := TRUE;
    v_cfg.extra_charges := '[]'::jsonb;
    v_cfg.auto_round_off := TRUE;
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items_json)
  LOOP
    v_qty := GREATEST(1, COALESCE((v_item->>'qty')::int, 1));
    v_price := GREATEST(0, COALESCE((v_item->>'unit_price')::numeric, 0));
    v_total_qty := v_total_qty + v_qty;
    v_items_sum := ROUND(v_items_sum + (v_price * v_qty), 2);
  END LOOP;

  v_fee_enabled := COALESCE(p_parcel_fee_enabled, v_cfg.parcel_fee_enabled, TRUE);
  v_fee_mode := CASE WHEN COALESCE(p_parcel_fee_mode, v_cfg.parcel_fee_mode) = 'per_item' THEN 'per_item' ELSE 'per_order' END;
  v_fee_rate := GREATEST(0, ROUND(COALESCE(p_parcel_fee_amount, v_cfg.parcel_fee_amount, 0), 2));
  v_fee_taxable := COALESCE(v_cfg.parcel_fee_taxable, TRUE);

  IF v_fee_enabled AND v_fee_rate > 0 THEN
    IF v_fee_mode = 'per_item' THEN
      v_parcel_fee_total := ROUND(v_fee_rate * v_total_qty, 2);
    ELSE
      v_parcel_fee_total := ROUND(v_fee_rate, 2);
    END IF;
  ELSE
    v_fee_mode := 'none';
    v_fee_rate := 0;
    v_parcel_fee_total := 0;
  END IF;

  IF v_cfg.gst_scheme = 'regular_5' THEN
    v_cgst_rate := 2.50; v_sgst_rate := 2.50;
  ELSIF v_cfg.gst_scheme = 'specified_18' THEN
    v_cgst_rate := 9.00; v_sgst_rate := 9.00;
  ELSIF v_cfg.gst_scheme IN ('composition', 'none') THEN
    v_cgst_rate := 0; v_sgst_rate := 0;
  ELSE
    v_cgst_rate := COALESCE(v_cfg.cgst_percent, 0);
    v_sgst_rate := COALESCE(v_cfg.sgst_percent, 0);
  END IF;

  v_gst_active := COALESCE(v_cfg.gst_enabled, TRUE)
    AND v_cfg.gst_scheme NOT IN ('none', 'composition')
    AND (v_cgst_rate > 0 OR v_sgst_rate > 0);
  IF NOT v_gst_active THEN
    v_cgst_rate := 0; v_sgst_rate := 0;
  END IF;
  v_total_gst_rate := ROUND(v_cgst_rate + v_sgst_rate, 2);
  v_is_inclusive := v_gst_active AND COALESCE(v_cfg.gst_mode, 'exclusive') = 'inclusive' AND v_total_gst_rate > 0;

  IF v_is_inclusive THEN
    v_items_base_sub := ROUND(v_items_sum / (1 + v_total_gst_rate / 100.0), 2);
    v_items_inc_gst := ROUND(v_items_sum - v_items_base_sub, 2);
    IF v_total_gst_rate > 0 THEN
      v_items_cgst := ROUND(v_items_inc_gst * (v_cgst_rate / v_total_gst_rate), 2);
      v_items_sgst := ROUND(v_items_inc_gst - v_items_cgst, 2);
    END IF;
  ELSE
    v_items_base_sub := ROUND(v_items_sum, 2);
  END IF;

  FOR v_chg IN SELECT * FROM jsonb_array_elements(COALESCE(v_cfg.extra_charges, '[]'::jsonb))
  LOOP
    IF COALESCE((v_chg->>'enabled')::boolean, TRUE) THEN
      v_chg_val := GREATEST(0, COALESCE((v_chg->>'value')::numeric, 0));
      IF v_chg_val > 0 THEN
        IF lower(COALESCE(v_chg->>'type', 'flat')) = 'percent' THEN
          v_chg_amt := ROUND(v_items_base_sub * (v_chg_val / 100.0), 2);
        ELSE
          v_chg_amt := ROUND(v_chg_val, 2);
        END IF;
        IF v_chg_amt > 0 THEN
          v_extra_total := ROUND(v_extra_total + v_chg_amt, 2);
          IF COALESCE((v_chg->>'taxable')::boolean, TRUE) THEN
            v_taxable_extra_total := ROUND(v_taxable_extra_total + v_chg_amt, 2);
          END IF;
        END IF;
      END IF;
    END IF;
  END LOOP;

  IF v_is_inclusive THEN
    v_charges_tax_base := ROUND((CASE WHEN v_fee_taxable THEN v_parcel_fee_total ELSE 0 END) + v_taxable_extra_total, 2);
    IF v_gst_active THEN
      v_charges_cgst := ROUND(v_charges_tax_base * (v_cgst_rate / 100.0), 2);
      v_charges_sgst := ROUND(v_charges_tax_base * (v_sgst_rate / 100.0), 2);
    END IF;
    v_cgst := ROUND(v_items_cgst + v_charges_cgst, 2);
    v_sgst := ROUND(v_items_sgst + v_charges_sgst, 2);
    v_pre_round := ROUND(v_items_sum + v_parcel_fee_total + v_extra_total + v_charges_cgst + v_charges_sgst, 2);
  ELSE
    v_taxable_val := ROUND(v_items_base_sub + (CASE WHEN v_fee_taxable THEN v_parcel_fee_total ELSE 0 END) + v_taxable_extra_total, 2);
    IF v_gst_active THEN
      v_cgst := ROUND(v_taxable_val * (v_cgst_rate / 100.0), 2);
      v_sgst := ROUND(v_taxable_val * (v_sgst_rate / 100.0), 2);
    END IF;
    v_pre_round := ROUND(v_items_base_sub + v_parcel_fee_total + v_extra_total + v_cgst + v_sgst, 2);
  END IF;

  IF COALESCE(v_cfg.auto_round_off, TRUE) THEN
    v_grand_total := ROUND(v_pre_round, 0);
    v_round_off := ROUND(v_grand_total - v_pre_round, 2);
  ELSE
    v_grand_total := v_pre_round;
    v_round_off := 0;
  END IF;

  v_token := nextval(pg_get_serial_sequence('public.parcel_orders', 'token_number'));
  v_order_code := 'PRC-' || LPAD(v_token::text, 3, '0');

  INSERT INTO public.parcel_orders (
    token_number, order_code, customer_name, customer_phone,
    status, payment_status, subtotal,
    parcel_fee_mode, parcel_fee_rate, parcel_fee_total, parcel_fee_taxable,
    extra_charges_total, cgst, sgst, round_off, grand_total
  )
  VALUES (
    v_token,
    v_order_code,
    NULLIF(BTRIM(COALESCE(p_customer_name, '')), ''),
    NULLIF(BTRIM(COALESCE(p_customer_phone, '')), ''),
    'pending',
    'unpaid',
    v_items_base_sub,
    v_fee_mode,
    v_fee_rate,
    v_parcel_fee_total,
    v_fee_taxable,
    v_extra_total,
    v_cgst,
    v_sgst,
    v_round_off,
    v_grand_total
  )
  RETURNING * INTO v_order;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items_json)
  LOOP
    v_qty := GREATEST(1, COALESCE((v_item->>'qty')::int, 1));
    v_price := GREATEST(0, COALESCE((v_item->>'unit_price')::numeric, 0));
    v_station := COALESCE(NULLIF(BTRIM(COALESCE(v_item->>'kot_station', v_item->>'station')), ''), 'Main Kitchen');
    IF v_station NOT IN ('Main Kitchen', 'Tandoor', 'Beverages', 'Desserts') THEN
      v_station := 'Main Kitchen';
    END IF;
    BEGIN
      v_menu_id := NULLIF(BTRIM(COALESCE(v_item->>'menu_item_id', '')), '')::uuid;
    EXCEPTION WHEN others THEN
      v_menu_id := NULL;
    END;

    INSERT INTO public.parcel_order_items (
      parcel_order_id, menu_item_id, item_name, unit_price, qty, notes, kot_station, item_status
    )
    VALUES (
      v_order.id,
      v_menu_id,
      COALESCE(NULLIF(BTRIM(v_item->>'item_name'), ''), 'Dish'),
      v_price,
      v_qty,
      NULLIF(BTRIM(COALESCE(v_item->>'notes', '')), ''),
      v_station,
      'pending'
    );
  END LOOP;

  RETURN jsonb_build_object(
    'order', to_jsonb(v_order),
    'items', COALESCE(
      (SELECT jsonb_agg(to_jsonb(i) ORDER BY i.created_at, i.id)
       FROM public.parcel_order_items i
       WHERE i.parcel_order_id = v_order.id),
      '[]'::jsonb
    )
  );
END;
$$;

-- 5B. Atomic Sequential GST Invoice Generator (SMM-PRC-0001)
CREATE OR REPLACE FUNCTION public.generate_parcel_bill(
  p_order_id UUID,
  p_discount_amount NUMERIC DEFAULT 0,
  p_discount_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_ord public.parcel_orders%ROWTYPE;
  v_cfg public.parcel_charge_settings%ROWTYPE;
  v_items_sum NUMERIC(10, 2) := 0;
  v_total_qty INTEGER := 0;
  v_discount NUMERIC(10, 2) := 0;
  v_net_menu_total NUMERIC(10, 2) := 0;
  v_fee_mode TEXT;
  v_fee_rate NUMERIC(10, 2);
  v_fee_taxable BOOLEAN;
  v_parcel_fee_total NUMERIC(10, 2) := 0;
  v_extra_total NUMERIC(10, 2) := 0;
  v_taxable_extra_total NUMERIC(10, 2) := 0;
  v_chg JSONB;
  v_chg_val NUMERIC(10, 2);
  v_chg_amt NUMERIC(10, 2);
  v_gst_active BOOLEAN;
  v_cgst_rate NUMERIC(5, 2) := 0;
  v_sgst_rate NUMERIC(5, 2) := 0;
  v_total_gst_rate NUMERIC(6, 2) := 0;
  v_is_inclusive BOOLEAN := FALSE;
  v_items_base_sub NUMERIC(10, 2) := 0;
  v_items_cgst NUMERIC(10, 2) := 0;
  v_items_sgst NUMERIC(10, 2) := 0;
  v_items_inc_gst NUMERIC(10, 2) := 0;
  v_charges_tax_base NUMERIC(10, 2) := 0;
  v_charges_cgst NUMERIC(10, 2) := 0;
  v_charges_sgst NUMERIC(10, 2) := 0;
  v_taxable_val NUMERIC(10, 2) := 0;
  v_cgst NUMERIC(10, 2) := 0;
  v_sgst NUMERIC(10, 2) := 0;
  v_pre_round NUMERIC(10, 2) := 0;
  v_round_off NUMERIC(10, 2) := 0;
  v_grand_total NUMERIC(10, 2) := 0;
  v_prefix TEXT := 'SMM-PRC-';
  v_invoice_no TEXT;
  v_updated public.parcel_orders%ROWTYPE;
BEGIN
  SELECT * INTO v_ord
  FROM public.parcel_orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Parcel order not found';
  END IF;
  IF v_ord.status IN ('rejected', 'cancelled') THEN
    RAISE EXCEPTION 'Order is % and cannot be billed', v_ord.status;
  END IF;

  SELECT * INTO v_cfg FROM public.parcel_charge_settings WHERE id = 1;
  IF NOT FOUND THEN
    v_cfg.gst_enabled := TRUE;
    v_cfg.gst_scheme := 'regular_5';
    v_cfg.gst_mode := 'exclusive';
    v_cfg.cgst_percent := 2.50;
    v_cfg.sgst_percent := 2.50;
    v_cfg.invoice_prefix := 'SMM-PRC-';
    v_cfg.parcel_fee_taxable := TRUE;
    v_cfg.extra_charges := '[]'::jsonb;
    v_cfg.auto_round_off := TRUE;
  END IF;

  SELECT
    COALESCE(ROUND(SUM(unit_price * qty), 2), 0),
    COALESCE(SUM(qty), 0)
  INTO v_items_sum, v_total_qty
  FROM public.parcel_order_items
  WHERE parcel_order_id = p_order_id AND item_status <> 'rejected';

  IF v_items_sum <= 0 THEN
    RAISE EXCEPTION 'Parcel order has no active billable items';
  END IF;

  v_discount := GREATEST(0, LEAST(v_items_sum, ROUND(COALESCE(p_discount_amount, 0), 2)));
  v_net_menu_total := ROUND(GREATEST(0, v_items_sum - v_discount), 2);

  v_fee_mode := COALESCE(v_ord.parcel_fee_mode, 'none');
  v_fee_rate := GREATEST(0, COALESCE(v_ord.parcel_fee_rate, 0));
  v_fee_taxable := COALESCE(v_ord.parcel_fee_taxable, v_cfg.parcel_fee_taxable, TRUE);
  IF v_fee_mode = 'per_item' AND v_fee_rate > 0 THEN
    v_parcel_fee_total := ROUND(v_fee_rate * v_total_qty, 2);
  ELSIF v_fee_mode = 'per_order' AND v_fee_rate > 0 THEN
    v_parcel_fee_total := ROUND(v_fee_rate, 2);
  ELSE
    v_parcel_fee_total := 0;
  END IF;

  IF v_cfg.gst_scheme = 'regular_5' THEN
    v_cgst_rate := 2.50; v_sgst_rate := 2.50;
  ELSIF v_cfg.gst_scheme = 'specified_18' THEN
    v_cgst_rate := 9.00; v_sgst_rate := 9.00;
  ELSIF v_cfg.gst_scheme IN ('composition', 'none') THEN
    v_cgst_rate := 0; v_sgst_rate := 0;
  ELSE
    v_cgst_rate := COALESCE(v_cfg.cgst_percent, 0);
    v_sgst_rate := COALESCE(v_cfg.sgst_percent, 0);
  END IF;

  v_gst_active := COALESCE(v_cfg.gst_enabled, TRUE)
    AND v_cfg.gst_scheme NOT IN ('none', 'composition')
    AND (v_cgst_rate > 0 OR v_sgst_rate > 0);
  IF NOT v_gst_active THEN
    v_cgst_rate := 0; v_sgst_rate := 0;
  END IF;
  v_total_gst_rate := ROUND(v_cgst_rate + v_sgst_rate, 2);
  v_is_inclusive := v_gst_active AND COALESCE(v_cfg.gst_mode, 'exclusive') = 'inclusive' AND v_total_gst_rate > 0;

  IF v_is_inclusive THEN
    v_items_base_sub := ROUND(v_net_menu_total / (1 + v_total_gst_rate / 100.0), 2);
    v_items_inc_gst := ROUND(v_net_menu_total - v_items_base_sub, 2);
    IF v_total_gst_rate > 0 THEN
      v_items_cgst := ROUND(v_items_inc_gst * (v_cgst_rate / v_total_gst_rate), 2);
      v_items_sgst := ROUND(v_items_inc_gst - v_items_cgst, 2);
    END IF;
  ELSE
    v_items_base_sub := v_net_menu_total;
  END IF;

  FOR v_chg IN SELECT * FROM jsonb_array_elements(COALESCE(v_cfg.extra_charges, '[]'::jsonb))
  LOOP
    IF COALESCE((v_chg->>'enabled')::boolean, TRUE) THEN
      v_chg_val := GREATEST(0, COALESCE((v_chg->>'value')::numeric, 0));
      IF v_chg_val > 0 THEN
        IF lower(COALESCE(v_chg->>'type', 'flat')) = 'percent' THEN
          v_chg_amt := ROUND(v_items_base_sub * (v_chg_val / 100.0), 2);
        ELSE
          v_chg_amt := ROUND(v_chg_val, 2);
        END IF;
        IF v_chg_amt > 0 THEN
          v_extra_total := ROUND(v_extra_total + v_chg_amt, 2);
          IF COALESCE((v_chg->>'taxable')::boolean, TRUE) THEN
            v_taxable_extra_total := ROUND(v_taxable_extra_total + v_chg_amt, 2);
          END IF;
        END IF;
      END IF;
    END IF;
  END LOOP;

  IF v_is_inclusive THEN
    v_charges_tax_base := ROUND((CASE WHEN v_fee_taxable THEN v_parcel_fee_total ELSE 0 END) + v_taxable_extra_total, 2);
    IF v_gst_active THEN
      v_charges_cgst := ROUND(v_charges_tax_base * (v_cgst_rate / 100.0), 2);
      v_charges_sgst := ROUND(v_charges_tax_base * (v_sgst_rate / 100.0), 2);
    END IF;
    v_cgst := ROUND(v_items_cgst + v_charges_cgst, 2);
    v_sgst := ROUND(v_items_sgst + v_charges_sgst, 2);
    v_pre_round := ROUND(v_net_menu_total + v_parcel_fee_total + v_extra_total + v_charges_cgst + v_charges_sgst, 2);
  ELSE
    v_taxable_val := ROUND(v_items_base_sub + (CASE WHEN v_fee_taxable THEN v_parcel_fee_total ELSE 0 END) + v_taxable_extra_total, 2);
    IF v_gst_active THEN
      v_cgst := ROUND(v_taxable_val * (v_cgst_rate / 100.0), 2);
      v_sgst := ROUND(v_taxable_val * (v_sgst_rate / 100.0), 2);
    END IF;
    v_pre_round := ROUND(v_items_base_sub + v_parcel_fee_total + v_extra_total + v_cgst + v_sgst, 2);
  END IF;

  IF COALESCE(v_cfg.auto_round_off, TRUE) THEN
    v_grand_total := ROUND(v_pre_round, 0);
    v_round_off := ROUND(v_grand_total - v_pre_round, 2);
  ELSE
    v_grand_total := v_pre_round;
    v_round_off := 0;
  END IF;

  v_prefix := COALESCE(NULLIF(BTRIM(v_cfg.invoice_prefix), ''), 'SMM-PRC-');
  v_invoice_no := COALESCE(
    NULLIF(BTRIM(v_ord.invoice_number), ''),
    v_prefix || LPAD(nextval('public.parcel_invoice_seq')::text, 4, '0')
  );

  UPDATE public.parcel_orders
  SET
    invoice_number = v_invoice_no,
    billed_at = COALESCE(billed_at, now()),
    discount_amount = v_discount,
    discount_reason = NULLIF(BTRIM(COALESCE(p_discount_reason, '')), ''),
    subtotal = v_items_base_sub,
    parcel_fee_total = v_parcel_fee_total,
    extra_charges_total = v_extra_total,
    cgst = v_cgst,
    sgst = v_sgst,
    round_off = v_round_off,
    grand_total = v_grand_total
  WHERE id = p_order_id
  RETURNING * INTO v_updated;

  RETURN jsonb_build_object(
    'order', to_jsonb(v_updated),
    'items', COALESCE(
      (SELECT jsonb_agg(to_jsonb(i) ORDER BY i.created_at, i.id)
       FROM public.parcel_order_items i
       WHERE i.parcel_order_id = p_order_id AND i.item_status <> 'rejected'),
      '[]'::jsonb
    )
  );
END;
$$;

-- 5C. Atomic Parcel Settlement RPC (with optional Mark Collected)
CREATE OR REPLACE FUNCTION public.settle_parcel_bill(
  p_order_id UUID,
  p_payment_mode TEXT,
  p_payment_split JSONB DEFAULT NULL,
  p_mark_collected BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_mode TEXT := lower(BTRIM(COALESCE(p_payment_mode, 'cash')));
  v_ord public.parcel_orders%ROWTYPE;
  v_updated public.parcel_orders%ROWTYPE;
  v_split JSONB := COALESCE(p_payment_split, '{}'::jsonb);
BEGIN
  IF v_mode NOT IN ('cash', 'upi', 'card', 'split') THEN
    RAISE EXCEPTION 'Invalid payment mode: %', v_mode;
  END IF;

  SELECT * INTO v_ord
  FROM public.parcel_orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Parcel order not found';
  END IF;
  IF v_ord.status IN ('rejected', 'cancelled') THEN
    RAISE EXCEPTION 'Cannot settle a % parcel order', v_ord.status;
  END IF;

  IF v_ord.invoice_number IS NULL THEN
    PERFORM public.generate_parcel_bill(
      p_order_id,
      COALESCE(v_ord.discount_amount, 0),
      v_ord.discount_reason
    );
    SELECT * INTO v_ord FROM public.parcel_orders WHERE id = p_order_id;
  END IF;

  IF v_mode = 'split' THEN
    IF ABS((COALESCE((v_split->>'cash')::numeric, 0) + COALESCE((v_split->>'upi')::numeric, 0)) - v_ord.grand_total) > 0.01 THEN
      RAISE EXCEPTION 'Split amounts must equal grand total (%)', v_ord.grand_total;
    END IF;
  END IF;

  UPDATE public.parcel_orders
  SET
    payment_status = 'paid',
    payment_mode = v_mode,
    payment_split = CASE WHEN v_mode = 'split' THEN v_split ELSE NULL END,
    settled_at = COALESCE(settled_at, now()),
    status = CASE WHEN COALESCE(p_mark_collected, FALSE) THEN 'collected' ELSE status END,
    collected_at = CASE WHEN COALESCE(p_mark_collected, FALSE) THEN COALESCE(collected_at, now()) ELSE collected_at END
  WHERE id = p_order_id
  RETURNING * INTO v_updated;

  RETURN jsonb_build_object('order', to_jsonb(v_updated));
END;
$$;

-- 5D. Atomic KDS Parcel Rejection (Out-of-Stock) RPC
CREATE OR REPLACE FUNCTION public.reject_parcel_order(
  p_order_id UUID,
  p_reason TEXT,
  p_out_of_stock_items JSONB DEFAULT '[]'::jsonb,
  p_mark_items_unavailable BOOLEAN DEFAULT TRUE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_ord public.parcel_orders%ROWTYPE;
  v_updated public.parcel_orders%ROWTYPE;
  v_oos JSONB := COALESCE(p_out_of_stock_items, '[]'::jsonb);
  v_elem JSONB;
  v_item_id UUID;
  v_disabled_ids UUID[] := ARRAY[]::UUID[];
BEGIN
  SELECT * INTO v_ord
  FROM public.parcel_orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Parcel order not found';
  END IF;

  UPDATE public.parcel_orders
  SET
    status = 'rejected',
    rejection_reason = COALESCE(NULLIF(BTRIM(p_reason), ''), 'Item Out of Stock'),
    out_of_stock_items = v_oos,
    rejected_at = COALESCE(rejected_at, now())
  WHERE id = p_order_id
  RETURNING * INTO v_updated;

  UPDATE public.parcel_order_items
  SET item_status = 'rejected'
  WHERE parcel_order_id = p_order_id;

  IF COALESCE(p_mark_items_unavailable, TRUE) AND jsonb_typeof(v_oos) = 'array' THEN
    FOR v_elem IN SELECT * FROM jsonb_array_elements(v_oos)
    LOOP
      BEGIN
        v_item_id := NULLIF(BTRIM(COALESCE(v_elem->>'menu_item_id', '')), '')::uuid;
        IF v_item_id IS NOT NULL THEN
          UPDATE public.parcel_menu_items
          SET is_available = FALSE, updated_at = now()
          WHERE id = v_item_id;
          v_disabled_ids := array_append(v_disabled_ids, v_item_id);
        END IF;
      EXCEPTION WHEN others THEN
        -- Ignore non-UUID refs cleanly
      END;
    END LOOP;
  END IF;

  RETURN jsonb_build_object(
    'order', to_jsonb(v_updated),
    'disabled_menu_item_ids', to_jsonb(v_disabled_ids)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_parcel_order(JSONB, TEXT, TEXT, BOOLEAN, TEXT, NUMERIC) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_parcel_order(JSONB, TEXT, TEXT, BOOLEAN, TEXT, NUMERIC) TO service_role;

REVOKE ALL ON FUNCTION public.generate_parcel_bill(UUID, NUMERIC, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.generate_parcel_bill(UUID, NUMERIC, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.settle_parcel_bill(UUID, TEXT, JSONB, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.settle_parcel_bill(UUID, TEXT, JSONB, BOOLEAN) TO service_role;

REVOKE ALL ON FUNCTION public.reject_parcel_order(UUID, TEXT, JSONB, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reject_parcel_order(UUID, TEXT, JSONB, BOOLEAN) TO service_role;

GRANT USAGE, SELECT ON SEQUENCE public.parcel_invoice_seq TO service_role;

-- ----------------------------------------------------------------------------
-- 6. RLS, Grants & Realtime Publication on parcel_* Tables
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'parcel_categories',
    'parcel_menu_items',
    'parcel_charge_settings',
    'parcel_orders',
    'parcel_order_items'
  ]
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC', tbl);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon', tbl);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM authenticated', tbl);
    EXECUTE format('GRANT SELECT ON TABLE public.%I TO anon, authenticated', tbl);
    EXECUTE format('GRANT ALL ON TABLE public.%I TO service_role', tbl);

    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', 'public_read_' || tbl, tbl);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO anon, authenticated USING (true)', 'public_read_' || tbl, tbl);

    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', 'service_role_manage_' || tbl, tbl);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR ALL TO service_role USING (true) WITH CHECK (true)', 'service_role_manage_' || tbl, tbl);
  END LOOP;
END $$;

ALTER TABLE public.parcel_orders REPLICA IDENTITY FULL;
ALTER TABLE public.parcel_order_items REPLICA IDENTITY FULL;

DO $$
BEGIN
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.parcel_categories; EXCEPTION WHEN others THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.parcel_menu_items; EXCEPTION WHEN others THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.parcel_charge_settings; EXCEPTION WHEN others THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.parcel_orders; EXCEPTION WHEN others THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.parcel_order_items; EXCEPTION WHEN others THEN NULL; END;
END $$;

RESET lock_timeout;

COMMIT;
