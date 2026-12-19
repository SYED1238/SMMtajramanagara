-- ============================================================================
-- SMM TAJ IMPERIA — SUPABASE MIGRATION 37
-- Phase 1.5: Independent Dine-In Menu (dine_in_categories, dine_in_menu_items)
-- Phase 1.6: Bill It Cashier Checkout, UPI QR Settings, Sequential Invoices & RPCs
-- ============================================================================
-- 1. Standalone additive migration — zero modifications to Delivery tables.
-- 2. Drops legacy dishes(id) FK on dine_in_kot_items.menu_item_id so brand-new
--    Dine-In-only dishes fire KOTs without foreign-key conflicts.
-- 3. Creates atomic generate_dine_in_bill & settle_dine_in_bill RPCs backed by
--    dine_in_invoice_seq for unbroken sequential GST invoice numbering.
-- 4. Enables RLS (writes strictly service_role only; SELECT for Realtime) and
--    adds dine_in_categories, dine_in_menu_items, dine_in_kot_items to Realtime.
-- ============================================================================

BEGIN;

SET lock_timeout = '5s';

-- ----------------------------------------------------------------------------
-- 1. Independent Dine-In Categories
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.dine_in_categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  slug TEXT NOT NULL DEFAULT '',
  emoji TEXT NOT NULL DEFAULT '🍽️',
  icon TEXT DEFAULT NULL,
  subtitle TEXT NOT NULL DEFAULT '',
  image TEXT NOT NULL DEFAULT '',
  tint TEXT NOT NULL DEFAULT '#F4EAE6',
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  source_delivery_category_id TEXT DEFAULT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_dine_in_categories_source_delivery
  ON public.dine_in_categories(source_delivery_category_id)
  WHERE source_delivery_category_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_dine_in_categories_sort
  ON public.dine_in_categories(sort_order, created_at);

-- ----------------------------------------------------------------------------
-- 2. Independent Dine-In Menu Items (Full Delivery Dish Parity + KOT Station)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.dine_in_menu_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id UUID REFERENCES public.dine_in_categories(id) ON DELETE SET NULL,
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
  source_delivery_item_id TEXT DEFAULT NULL,
  source_delivery_price NUMERIC(10, 2) DEFAULT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_dine_in_item_price CHECK (price >= 0),
  CONSTRAINT chk_dine_in_item_kot_station CHECK (kot_station IN ('Main Kitchen', 'Tandoor', 'Beverages', 'Desserts'))
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_dine_in_menu_items_source_delivery
  ON public.dine_in_menu_items(source_delivery_item_id)
  WHERE source_delivery_item_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_dine_in_menu_items_category
  ON public.dine_in_menu_items(category_id, sort_order, created_at);
CREATE INDEX IF NOT EXISTS idx_dine_in_menu_items_station
  ON public.dine_in_menu_items(kot_station, is_available);

-- Allow dine_in_kot_items.menu_item_id to store standalone Dine-In item UUIDs or Delivery IDs
ALTER TABLE public.dine_in_kot_items
  DROP CONSTRAINT IF EXISTS dine_in_kot_items_menu_item_id_fkey;

-- Safely migrate any pre-existing dine_in_menu_overrides into standalone Dine-In menu if empty
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.dine_in_menu_overrides LIMIT 1)
     AND NOT EXISTS (SELECT 1 FROM public.dine_in_menu_items LIMIT 1) THEN
    INSERT INTO public.dine_in_categories (
      name, slug, emoji, icon, subtitle, image, tint, sort_order, is_active, source_delivery_category_id
    )
    SELECT
      c.name,
      COALESCE(c.slug, ''),
      COALESCE(c.emoji, '🍽️'),
      COALESCE(c.emoji, '🍽️'),
      COALESCE(c.subtitle, ''),
      COALESCE(c.image, ''),
      COALESCE(c.tint, '#F4EAE6'),
      COALESCE(c.sort_order, 0),
      TRUE,
      c.id
    FROM public.categories c
    WHERE lower(COALESCE(c.id, '')) <> 'all' AND lower(COALESCE(c.slug, '')) <> 'all'
    ON CONFLICT DO NOTHING;

    INSERT INTO public.dine_in_menu_items (
      category_id, name, description, short_desc, price, original_price,
      image_url, r2_key, is_veg, diet, badge, time, calories, tint,
      variants, portion_variants, addons, detail_options, combo_items, is_combo,
      sort_order, kot_station, is_available, source_delivery_item_id, source_delivery_price
    )
    SELECT
      dic.id,
      d.name,
      COALESCE(d.description, ''),
      COALESCE(d.short_desc, ''),
      COALESCE(o.dine_in_price, d.price, 0),
      d.original_price,
      COALESCE(d.image, ''),
      COALESCE(d.r2_key, ''),
      lower(COALESCE(d.diet, 'Veg')) = 'veg',
      COALESCE(d.diet, 'Veg'),
      COALESCE(d.badge, ''),
      COALESCE(d.time, '15 Min'),
      COALESCE(d.calories, ''),
      COALESCE(d.tint, '#F5EAE7'),
      COALESCE(d.portions, '[]'::jsonb),
      d.portion_variants,
      COALESCE(d.spice_levels, '[]'::jsonb),
      d.detail_options,
      d.combo_items,
      COALESCE(d.is_combo, FALSE),
      COALESCE(d.sort_order, 0),
      COALESCE(o.kot_station, 'Main Kitchen'),
      COALESCE(o.is_available_dine_in, TRUE),
      d.id,
      d.price
    FROM public.dine_in_menu_overrides o
    JOIN public.dishes d ON d.id = o.menu_item_id
    LEFT JOIN public.dine_in_categories dic
      ON dic.source_delivery_category_id = d.category OR dic.slug = d.category
    ON CONFLICT DO NOTHING;
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 3. Phase 1.6: UPI QR Settings on dine_in_charge_settings
-- ----------------------------------------------------------------------------
ALTER TABLE public.dine_in_charge_settings ADD COLUMN IF NOT EXISTS upi_id TEXT NOT NULL DEFAULT '';
ALTER TABLE public.dine_in_charge_settings ADD COLUMN IF NOT EXISTS upi_payee_name TEXT NOT NULL DEFAULT 'SMM Taj Imperia';
ALTER TABLE public.dine_in_charge_settings ADD COLUMN IF NOT EXISTS qr_enabled_on_bill BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE public.dine_in_charge_settings ADD COLUMN IF NOT EXISTS bill_footer_note TEXT NOT NULL DEFAULT 'Thank you for dining with us!';

-- ----------------------------------------------------------------------------
-- 4. Phase 1.6: Discount, Service Charge Removal, Split & Billed Timestamp
-- ----------------------------------------------------------------------------
ALTER TABLE public.dine_in_sessions ADD COLUMN IF NOT EXISTS discount_amount NUMERIC(10, 2) NOT NULL DEFAULT 0;
ALTER TABLE public.dine_in_sessions ADD COLUMN IF NOT EXISTS discount_reason TEXT DEFAULT NULL;
ALTER TABLE public.dine_in_sessions ADD COLUMN IF NOT EXISTS service_charge_removed BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE public.dine_in_sessions ADD COLUMN IF NOT EXISTS payment_split JSONB DEFAULT NULL;
ALTER TABLE public.dine_in_sessions ADD COLUMN IF NOT EXISTS billed_at TIMESTAMPTZ DEFAULT NULL;

CREATE INDEX IF NOT EXISTS idx_dine_in_sessions_settled_at
  ON public.dine_in_sessions(settled_at DESC)
  WHERE status = 'settled';

-- ----------------------------------------------------------------------------
-- 5. Sequential GST Invoice Sequence & Atomic RPCs
-- ----------------------------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS public.dine_in_invoice_seq START WITH 1 INCREMENT BY 1 NO MAXVALUE CACHE 1;

DO $$
DECLARE
  v_existing_count BIGINT := 0;
BEGIN
  SELECT COUNT(*) INTO v_existing_count
  FROM public.dine_in_sessions
  WHERE invoice_number IS NOT NULL;
  IF v_existing_count > 0 THEN
    PERFORM setval('public.dine_in_invoice_seq', v_existing_count, TRUE);
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.generate_dine_in_bill(
  p_session_id UUID,
  p_discount_amount NUMERIC DEFAULT 0,
  p_discount_reason TEXT DEFAULT NULL,
  p_remove_service_charge BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_ses public.dine_in_sessions%ROWTYPE;
  v_cfg public.dine_in_charge_settings%ROWTYPE;
  v_items_sum NUMERIC(10, 2) := 0;
  v_discount NUMERIC(10, 2) := 0;
  v_gst_active BOOLEAN := FALSE;
  v_cgst_rate NUMERIC(5, 2) := 0;
  v_sgst_rate NUMERIC(5, 2) := 0;
  v_total_gst_rate NUMERIC(5, 2) := 0;
  v_is_inclusive BOOLEAN := FALSE;
  v_sc_removed BOOLEAN := FALSE;
  v_sc_applied BOOLEAN := FALSE;
  v_items_base_sub NUMERIC(10, 2) := 0;
  v_items_cgst NUMERIC(10, 2) := 0;
  v_items_sgst NUMERIC(10, 2) := 0;
  v_items_inc_gst NUMERIC(10, 2) := 0;
  v_net_menu_total NUMERIC(10, 2) := 0;
  v_service_charge NUMERIC(10, 2) := 0;
  v_extra_total NUMERIC(10, 2) := 0;
  v_taxable_extra_total NUMERIC(10, 2) := 0;
  v_chg JSONB;
  v_chg_val NUMERIC(10, 2);
  v_chg_amt NUMERIC(10, 2);
  v_charges_tax_base NUMERIC(10, 2) := 0;
  v_charges_cgst NUMERIC(10, 2) := 0;
  v_charges_sgst NUMERIC(10, 2) := 0;
  v_taxable_val NUMERIC(10, 2) := 0;
  v_cgst NUMERIC(10, 2) := 0;
  v_sgst NUMERIC(10, 2) := 0;
  v_pre_round NUMERIC(10, 2) := 0;
  v_round_off NUMERIC(10, 2) := 0;
  v_grand_total NUMERIC(10, 2) := 0;
  v_invoice_no TEXT;
  v_prefix TEXT := 'SMM-DIN-';
  v_updated public.dine_in_sessions%ROWTYPE;
BEGIN
  SELECT * INTO v_ses
  FROM public.dine_in_sessions
  WHERE id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Dine-In session not found';
  END IF;

  IF v_ses.status NOT IN ('open', 'billed') THEN
    RAISE EXCEPTION 'Session is already % and cannot be re-billed', v_ses.status;
  END IF;

  SELECT * INTO v_cfg
  FROM public.dine_in_charge_settings
  WHERE id = 1;

  IF NOT FOUND THEN
    v_cfg.gst_enabled := TRUE;
    v_cfg.gst_scheme := 'regular_5';
    v_cfg.gst_mode := 'exclusive';
    v_cfg.cgst_percent := 2.50;
    v_cfg.sgst_percent := 2.50;
    v_cfg.invoice_prefix := 'SMM-DIN-';
    v_cfg.service_charge_enabled := FALSE;
    v_cfg.service_charge_percent := 5.00;
    v_cfg.service_charge_removable := TRUE;
    v_cfg.extra_charges := '[]'::jsonb;
    v_cfg.auto_round_off := TRUE;
  END IF;

  SELECT COALESCE(ROUND(SUM(unit_price * qty), 2), 0)
  INTO v_items_sum
  FROM public.dine_in_kot_items
  WHERE session_id = p_session_id AND is_voided = FALSE;

  IF v_items_sum <= 0 THEN
    RAISE EXCEPTION 'Fire at least one KOT item before generating a bill';
  END IF;

  v_discount := GREATEST(0, LEAST(v_items_sum, ROUND(COALESCE(p_discount_amount, 0), 2)));

  IF v_cfg.gst_scheme = 'regular_5' THEN
    v_cgst_rate := 2.50;
    v_sgst_rate := 2.50;
  ELSIF v_cfg.gst_scheme = 'specified_18' THEN
    v_cgst_rate := 9.00;
    v_sgst_rate := 9.00;
  ELSIF v_cfg.gst_scheme IN ('composition', 'none') THEN
    v_cgst_rate := 0;
    v_sgst_rate := 0;
  ELSE
    v_cgst_rate := COALESCE(v_cfg.cgst_percent, 0);
    v_sgst_rate := COALESCE(v_cfg.sgst_percent, 0);
  END IF;

  v_gst_active := COALESCE(v_cfg.gst_enabled, TRUE)
    AND v_cfg.gst_scheme NOT IN ('none', 'composition')
    AND (v_cgst_rate > 0 OR v_sgst_rate > 0);
  IF NOT v_gst_active THEN
    v_cgst_rate := 0;
    v_sgst_rate := 0;
  END IF;
  v_total_gst_rate := ROUND(v_cgst_rate + v_sgst_rate, 2);
  v_is_inclusive := v_gst_active AND COALESCE(v_cfg.gst_mode, 'exclusive') = 'inclusive' AND v_total_gst_rate > 0;

  v_sc_removed := COALESCE(p_remove_service_charge, FALSE) AND COALESCE(v_cfg.service_charge_removable, TRUE);
  v_net_menu_total := ROUND(GREATEST(0, v_items_sum - v_discount), 2);

  IF v_is_inclusive THEN
    v_items_base_sub := ROUND(v_net_menu_total / (1 + v_total_gst_rate / 100.0), 2);
    v_items_inc_gst := ROUND(v_net_menu_total - v_items_base_sub, 2);
    IF v_total_gst_rate > 0 THEN
      v_items_cgst := ROUND(v_items_inc_gst * (v_cgst_rate / v_total_gst_rate), 2);
      v_items_sgst := ROUND(v_items_inc_gst - v_items_cgst, 2);
    END IF;
  ELSE
    v_items_base_sub := ROUND(GREATEST(0, v_items_sum - v_discount), 2);
  END IF;

  v_sc_applied := COALESCE(v_cfg.service_charge_enabled, FALSE) AND NOT v_sc_removed AND COALESCE(v_cfg.service_charge_percent, 0) > 0;
  IF v_sc_applied THEN
    v_service_charge := ROUND(v_items_base_sub * (v_cfg.service_charge_percent / 100.0), 2);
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
    v_charges_tax_base := ROUND(v_service_charge + v_taxable_extra_total, 2);
    IF v_gst_active THEN
      v_charges_cgst := ROUND(v_charges_tax_base * (v_cgst_rate / 100.0), 2);
      v_charges_sgst := ROUND(v_charges_tax_base * (v_sgst_rate / 100.0), 2);
    END IF;
    v_cgst := ROUND(v_items_cgst + v_charges_cgst, 2);
    v_sgst := ROUND(v_items_sgst + v_charges_sgst, 2);
    v_pre_round := ROUND(v_net_menu_total + v_service_charge + v_extra_total + v_charges_cgst + v_charges_sgst, 2);
  ELSE
    v_taxable_val := ROUND(v_items_base_sub + v_service_charge + v_taxable_extra_total, 2);
    IF v_gst_active THEN
      v_cgst := ROUND(v_taxable_val * (v_cgst_rate / 100.0), 2);
      v_sgst := ROUND(v_taxable_val * (v_sgst_rate / 100.0), 2);
    END IF;
    v_pre_round := ROUND(v_items_base_sub + v_service_charge + v_extra_total + v_cgst + v_sgst, 2);
  END IF;

  IF COALESCE(v_cfg.auto_round_off, TRUE) THEN
    v_grand_total := ROUND(v_pre_round, 0);
    v_round_off := ROUND(v_grand_total - v_pre_round, 2);
  ELSE
    v_grand_total := v_pre_round;
    v_round_off := 0;
  END IF;

  v_prefix := COALESCE(NULLIF(BTRIM(v_cfg.invoice_prefix), ''), 'SMM-DIN-');
  v_invoice_no := COALESCE(
    NULLIF(BTRIM(v_ses.invoice_number), ''),
    v_prefix || LPAD(nextval('public.dine_in_invoice_seq')::text, 4, '0')
  );

  UPDATE public.dine_in_sessions
  SET
    status = 'billed',
    invoice_number = v_invoice_no,
    billed_at = COALESCE(billed_at, now()),
    discount_amount = v_discount,
    discount_reason = NULLIF(BTRIM(COALESCE(p_discount_reason, '')), ''),
    service_charge_removed = v_sc_removed,
    service_charge_waived = v_sc_removed,
    subtotal = v_items_base_sub,
    service_charge = v_service_charge,
    extra_charges_total = v_extra_total,
    cgst = v_cgst,
    sgst = v_sgst,
    round_off = v_round_off,
    grand_total = v_grand_total
  WHERE id = p_session_id
  RETURNING * INTO v_updated;

  IF v_ses.table_id IS NOT NULL THEN
    UPDATE public.dine_in_tables
    SET status = 'billed', active_session_id = v_ses.id
    WHERE id = v_ses.table_id;
  END IF;

  RETURN jsonb_build_object(
    'session', to_jsonb(v_updated),
    'items', COALESCE(
      (SELECT jsonb_agg(to_jsonb(i) ORDER BY i.id)
       FROM public.dine_in_kot_items i
       WHERE i.session_id = p_session_id AND i.is_voided = FALSE),
      '[]'::jsonb
    )
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.settle_dine_in_bill(
  p_session_id UUID,
  p_payment_mode TEXT,
  p_payment_split JSONB DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_mode TEXT := lower(BTRIM(COALESCE(p_payment_mode, 'cash')));
  v_ses public.dine_in_sessions%ROWTYPE;
  v_tbl public.dine_in_tables%ROWTYPE;
  v_updated public.dine_in_sessions%ROWTYPE;
  v_split JSONB := COALESCE(p_payment_split, '{}'::jsonb);
BEGIN
  IF v_mode NOT IN ('cash', 'upi', 'card', 'split') THEN
    RAISE EXCEPTION 'Invalid payment mode: %', v_mode;
  END IF;

  SELECT * INTO v_ses
  FROM public.dine_in_sessions
  WHERE id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Dine-In session not found';
  END IF;

  IF v_ses.status NOT IN ('open', 'billed') THEN
    RAISE EXCEPTION 'Session is already %', v_ses.status;
  END IF;

  IF v_ses.invoice_number IS NULL OR v_ses.status = 'open' THEN
    PERFORM public.generate_dine_in_bill(
      p_session_id,
      COALESCE(v_ses.discount_amount, 0),
      v_ses.discount_reason,
      COALESCE(v_ses.service_charge_removed, v_ses.service_charge_waived, FALSE)
    );
    SELECT * INTO v_ses FROM public.dine_in_sessions WHERE id = p_session_id;
  END IF;

  UPDATE public.dine_in_sessions
  SET
    status = 'settled',
    payment_mode = v_mode,
    payment_split = CASE WHEN v_mode = 'split' THEN v_split ELSE NULL END,
    payment_details = CASE WHEN v_mode = 'split' THEN v_split ELSE '{}'::jsonb END,
    settled_at = now()
  WHERE id = p_session_id
  RETURNING * INTO v_updated;

  IF v_ses.table_id IS NOT NULL THEN
    UPDATE public.dine_in_tables
    SET status = 'free', active_session_id = NULL
    WHERE id = v_ses.table_id
    RETURNING * INTO v_tbl;
  END IF;

  RETURN jsonb_build_object(
    'session', to_jsonb(v_updated),
    'table', CASE WHEN v_tbl.id IS NOT NULL THEN to_jsonb(v_tbl) ELSE NULL END
  );
END;
$$;

REVOKE ALL ON FUNCTION public.generate_dine_in_bill(UUID, NUMERIC, TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.generate_dine_in_bill(UUID, NUMERIC, TEXT, BOOLEAN) TO service_role;

REVOKE ALL ON FUNCTION public.settle_dine_in_bill(UUID, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.settle_dine_in_bill(UUID, TEXT, JSONB) TO service_role;

GRANT USAGE, SELECT ON SEQUENCE public.dine_in_invoice_seq TO service_role;

-- ----------------------------------------------------------------------------
-- 6. RLS, Grants & Realtime for New Menu Tables + KOT Items
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['dine_in_categories', 'dine_in_menu_items']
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

DO $$
BEGIN
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.dine_in_categories; EXCEPTION WHEN others THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.dine_in_menu_items; EXCEPTION WHEN others THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.dine_in_kot_items; EXCEPTION WHEN others THEN NULL; END;
END $$;

RESET lock_timeout;

COMMIT;
