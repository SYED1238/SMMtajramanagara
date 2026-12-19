-- ============================================================================
-- SMM TAJ IMPERIA — SUPABASE MIGRATION 46
-- Kitchen-In Menu Stock: "Out for Today (Auto-Returns 1:00 AM IST)" Mode
-- ============================================================================
-- 1. Standalone additive migration — zero changes to prices, names, or
--    existing rows.
-- 2. Adds nullable stock_out_date (TEXT YYYY-MM-DD) & stock_out_mode
--    ('today' | 'manual') to public.dine_in_menu_items and public.parcel_menu_items
--    (matching public.dishes columns).
-- 3. Replaces public.kitchen_toggle_item_stock to accept optional 6th arg
--    p_stock_out_mode TEXT DEFAULT 'manual' (drops old 5-arg overload to avoid
--    PostgREST PGRST203 overload ambiguity).
-- 4. Updates public.kitchen_mark_all_in_stock to also clear stock_out_date and
--    stock_out_mode on Dine-In and Parcel menu items.
-- ============================================================================

BEGIN;

SET lock_timeout = '5s';

DO $$
BEGIN
  IF to_regclass('public.dine_in_menu_items') IS NOT NULL THEN
    ALTER TABLE public.dine_in_menu_items
      ADD COLUMN IF NOT EXISTS stock_out_date TEXT,
      ADD COLUMN IF NOT EXISTS stock_out_mode TEXT;

    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conname = 'dine_in_menu_items_stock_out_mode_chk'
        AND conrelid = 'public.dine_in_menu_items'::regclass
    ) THEN
      ALTER TABLE public.dine_in_menu_items
        ADD CONSTRAINT dine_in_menu_items_stock_out_mode_chk
        CHECK (stock_out_mode IS NULL OR stock_out_mode IN ('today', 'manual'));
    END IF;
  END IF;

  IF to_regclass('public.parcel_menu_items') IS NOT NULL THEN
    ALTER TABLE public.parcel_menu_items
      ADD COLUMN IF NOT EXISTS stock_out_date TEXT,
      ADD COLUMN IF NOT EXISTS stock_out_mode TEXT;

    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conname = 'parcel_menu_items_stock_out_mode_chk'
        AND conrelid = 'public.parcel_menu_items'::regclass
    ) THEN
      ALTER TABLE public.parcel_menu_items
        ADD CONSTRAINT parcel_menu_items_stock_out_mode_chk
        CHECK (stock_out_mode IS NULL OR stock_out_mode IN ('today', 'manual'));
    END IF;
  END IF;
END $$;

-- Drop previous 5-arg signature so PostgREST resolves one unambiguous RPC
DROP FUNCTION IF EXISTS public.kitchen_toggle_item_stock(TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN);

CREATE OR REPLACE FUNCTION public.kitchen_toggle_item_stock(
  p_channel TEXT,
  p_item_id TEXT,
  p_item_name TEXT,
  p_new_available BOOLEAN,
  p_sync_all_channels BOOLEAN DEFAULT TRUE,
  p_stock_out_mode TEXT DEFAULT 'manual'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_channel TEXT := lower(BTRIM(COALESCE(p_channel, 'delivery')));
  v_item_id TEXT := BTRIM(COALESCE(p_item_id, ''));
  v_clean_name TEXT := lower(BTRIM(COALESCE(p_item_name, '')));
  v_avail BOOLEAN := COALESCE(p_new_available, TRUE);
  v_sync_all BOOLEAN := COALESCE(p_sync_all_channels, TRUE);
  v_out_mode TEXT := CASE
    WHEN v_avail THEN NULL
    WHEN lower(BTRIM(COALESCE(p_stock_out_mode, 'manual'))) = 'today' THEN 'today'
    ELSE 'manual'
  END;
  -- Operational day key matching IST_SHIFT_OFFSET_MS (4.5h = 1:00 AM IST boundary)
  v_today_key TEXT := to_char((now() AT TIME ZONE 'UTC') + interval '4 hours 30 minutes', 'YYYY-MM-DD');
  v_out_date TEXT := CASE WHEN v_out_mode = 'today' THEN v_today_key ELSE NULL END;
  v_linked_del_id TEXT := NULL;
  v_linked_di_id TEXT := NULL;
  v_row_name TEXT;
  v_src_channel TEXT;
  v_src_id TEXT;
  v_del_ids TEXT[] := ARRAY[]::TEXT[];
  v_di_ids TEXT[] := ARRAY[]::TEXT[];
  v_prc_ids TEXT[] := ARRAY[]::TEXT[];
  v_tmp_ids TEXT[];
BEGIN
  IF v_channel NOT IN ('delivery', 'dine_in', 'parcel') THEN
    RAISE EXCEPTION 'Invalid channel: %. Must be delivery, dine_in, or parcel.', v_channel;
  END IF;

  -- Resolve canonical item name & link IDs from the target channel first
  IF v_channel = 'delivery' AND v_item_id <> '' THEN
    v_linked_del_id := v_item_id;
    IF v_clean_name = '' THEN
      SELECT lower(BTRIM(name)) INTO v_row_name FROM public.dishes WHERE id = v_item_id LIMIT 1;
      IF v_row_name IS NOT NULL THEN v_clean_name := v_row_name; END IF;
    END IF;
  ELSIF v_channel = 'dine_in' AND to_regclass('public.dine_in_menu_items') IS NOT NULL AND v_item_id <> '' THEN
    v_linked_di_id := v_item_id;
    SELECT lower(BTRIM(name)), source_delivery_item_id
    INTO v_row_name, v_src_id
    FROM public.dine_in_menu_items
    WHERE id::text = v_item_id
    LIMIT 1;
    IF v_clean_name = '' AND v_row_name IS NOT NULL THEN v_clean_name := v_row_name; END IF;
    IF v_src_id IS NOT NULL AND BTRIM(v_src_id) <> '' THEN v_linked_del_id := BTRIM(v_src_id); END IF;
  ELSIF v_channel = 'parcel' AND to_regclass('public.parcel_menu_items') IS NOT NULL AND v_item_id <> '' THEN
    SELECT lower(BTRIM(name)), source_channel, source_item_id
    INTO v_row_name, v_src_channel, v_src_id
    FROM public.parcel_menu_items
    WHERE id::text = v_item_id
    LIMIT 1;
    IF v_clean_name = '' AND v_row_name IS NOT NULL THEN v_clean_name := v_row_name; END IF;
    IF v_src_id IS NOT NULL AND BTRIM(v_src_id) <> '' THEN
      IF v_src_channel = 'dine-in' THEN v_linked_di_id := BTRIM(v_src_id);
      ELSE v_linked_del_id := BTRIM(v_src_id);
      END IF;
    END IF;
  END IF;

  -- Single-channel isolated toggle
  IF NOT v_sync_all THEN
    IF v_channel = 'delivery' AND v_item_id <> '' THEN
      BEGIN
        WITH upd AS (
          UPDATE public.dishes
          SET
            in_stock = v_avail,
            stock_out_date = v_out_date,
            stock_out_mode = v_out_mode
          WHERE id = v_item_id
          RETURNING id::text AS id
        )
        SELECT COALESCE(array_agg(id), ARRAY[]::TEXT[]) INTO v_del_ids FROM upd;
      EXCEPTION WHEN undefined_column THEN
        WITH upd AS (
          UPDATE public.dishes SET in_stock = v_avail WHERE id = v_item_id RETURNING id::text AS id
        )
        SELECT COALESCE(array_agg(id), ARRAY[]::TEXT[]) INTO v_del_ids FROM upd;
      END;
    ELSIF v_channel = 'dine_in' AND to_regclass('public.dine_in_menu_items') IS NOT NULL AND v_item_id <> '' THEN
      BEGIN
        WITH upd AS (
          UPDATE public.dine_in_menu_items
          SET
            is_available = v_avail,
            stock_out_date = v_out_date,
            stock_out_mode = v_out_mode,
            updated_at = now()
          WHERE id::text = v_item_id
          RETURNING id::text AS id
        )
        SELECT COALESCE(array_agg(id), ARRAY[]::TEXT[]) INTO v_di_ids FROM upd;
      EXCEPTION WHEN undefined_column THEN
        WITH upd AS (
          UPDATE public.dine_in_menu_items
          SET is_available = v_avail, updated_at = now()
          WHERE id::text = v_item_id
          RETURNING id::text AS id
        )
        SELECT COALESCE(array_agg(id), ARRAY[]::TEXT[]) INTO v_di_ids FROM upd;
      END;
    ELSIF v_channel = 'parcel' AND to_regclass('public.parcel_menu_items') IS NOT NULL AND v_item_id <> '' THEN
      BEGIN
        WITH upd AS (
          UPDATE public.parcel_menu_items
          SET
            is_available = v_avail,
            stock_out_date = v_out_date,
            stock_out_mode = v_out_mode,
            updated_at = now()
          WHERE id::text = v_item_id
          RETURNING id::text AS id
        )
        SELECT COALESCE(array_agg(id), ARRAY[]::TEXT[]) INTO v_prc_ids FROM upd;
      EXCEPTION WHEN undefined_column THEN
        WITH upd AS (
          UPDATE public.parcel_menu_items
          SET is_available = v_avail, updated_at = now()
          WHERE id::text = v_item_id
          RETURNING id::text AS id
        )
        SELECT COALESCE(array_agg(id), ARRAY[]::TEXT[]) INTO v_prc_ids FROM upd;
      END;
    END IF;

    RETURN jsonb_build_object(
      'is_available', v_avail,
      'stock_out_mode', v_out_mode,
      'stock_out_date', v_out_date,
      'updated_delivery_ids', to_jsonb(COALESCE(v_del_ids, ARRAY[]::TEXT[])),
      'updated_dine_in_ids', to_jsonb(COALESCE(v_di_ids, ARRAY[]::TEXT[])),
      'updated_parcel_ids', to_jsonb(COALESCE(v_prc_ids, ARRAY[]::TEXT[]))
    );
  END IF;

  -- Multi-channel synchronized toggle (Delivery + Dine-In + Parcel)
  BEGIN
    WITH upd AS (
      UPDATE public.dishes
      SET
        in_stock = v_avail,
        stock_out_date = v_out_date,
        stock_out_mode = v_out_mode
      WHERE (v_channel = 'delivery' AND v_item_id <> '' AND id = v_item_id)
         OR (v_linked_del_id IS NOT NULL AND id = v_linked_del_id)
         OR (v_clean_name <> '' AND lower(BTRIM(name)) = v_clean_name)
      RETURNING id::text AS id
    )
    SELECT COALESCE(array_agg(id), ARRAY[]::TEXT[]) INTO v_del_ids FROM upd;
  EXCEPTION WHEN undefined_column THEN
    WITH upd AS (
      UPDATE public.dishes
      SET in_stock = v_avail
      WHERE (v_channel = 'delivery' AND v_item_id <> '' AND id = v_item_id)
         OR (v_linked_del_id IS NOT NULL AND id = v_linked_del_id)
         OR (v_clean_name <> '' AND lower(BTRIM(name)) = v_clean_name)
      RETURNING id::text AS id
    )
    SELECT COALESCE(array_agg(id), ARRAY[]::TEXT[]) INTO v_del_ids FROM upd;
  END;

  IF to_regclass('public.dine_in_menu_items') IS NOT NULL THEN
    BEGIN
      WITH upd AS (
        UPDATE public.dine_in_menu_items
        SET
          is_available = v_avail,
          stock_out_date = v_out_date,
          stock_out_mode = v_out_mode,
          updated_at = now()
        WHERE (v_channel = 'dine_in' AND v_item_id <> '' AND id::text = v_item_id)
           OR (v_linked_di_id IS NOT NULL AND id::text = v_linked_di_id)
           OR (source_delivery_item_id IS NOT NULL AND source_delivery_item_id = ANY(COALESCE(v_del_ids, ARRAY[]::TEXT[])))
           OR (v_linked_del_id IS NOT NULL AND source_delivery_item_id = v_linked_del_id)
           OR (v_clean_name <> '' AND lower(BTRIM(name)) = v_clean_name)
        RETURNING id::text AS id
      )
      SELECT COALESCE(array_agg(id), ARRAY[]::TEXT[]) INTO v_di_ids FROM upd;
    EXCEPTION WHEN undefined_column THEN
      WITH upd AS (
        UPDATE public.dine_in_menu_items
        SET is_available = v_avail, updated_at = now()
        WHERE (v_channel = 'dine_in' AND v_item_id <> '' AND id::text = v_item_id)
           OR (v_linked_di_id IS NOT NULL AND id::text = v_linked_di_id)
           OR (source_delivery_item_id IS NOT NULL AND source_delivery_item_id = ANY(COALESCE(v_del_ids, ARRAY[]::TEXT[])))
           OR (v_linked_del_id IS NOT NULL AND source_delivery_item_id = v_linked_del_id)
           OR (v_clean_name <> '' AND lower(BTRIM(name)) = v_clean_name)
        RETURNING id::text AS id
      )
      SELECT COALESCE(array_agg(id), ARRAY[]::TEXT[]) INTO v_di_ids FROM upd;
    END;
  END IF;

  IF to_regclass('public.parcel_menu_items') IS NOT NULL THEN
    v_tmp_ids := COALESCE(v_del_ids, ARRAY[]::TEXT[]) || COALESCE(v_di_ids, ARRAY[]::TEXT[]);
    BEGIN
      WITH upd AS (
        UPDATE public.parcel_menu_items
        SET
          is_available = v_avail,
          stock_out_date = v_out_date,
          stock_out_mode = v_out_mode,
          updated_at = now()
        WHERE (v_channel = 'parcel' AND v_item_id <> '' AND id::text = v_item_id)
           OR (source_item_id IS NOT NULL AND source_item_id = ANY(v_tmp_ids))
           OR (v_clean_name <> '' AND lower(BTRIM(name)) = v_clean_name)
        RETURNING id::text AS id
      )
      SELECT COALESCE(array_agg(id), ARRAY[]::TEXT[]) INTO v_prc_ids FROM upd;
    EXCEPTION WHEN undefined_column THEN
      WITH upd AS (
        UPDATE public.parcel_menu_items
        SET is_available = v_avail, updated_at = now()
        WHERE (v_channel = 'parcel' AND v_item_id <> '' AND id::text = v_item_id)
           OR (source_item_id IS NOT NULL AND source_item_id = ANY(v_tmp_ids))
           OR (v_clean_name <> '' AND lower(BTRIM(name)) = v_clean_name)
        RETURNING id::text AS id
      )
      SELECT COALESCE(array_agg(id), ARRAY[]::TEXT[]) INTO v_prc_ids FROM upd;
    END;
  END IF;

  RETURN jsonb_build_object(
    'is_available', v_avail,
    'stock_out_mode', v_out_mode,
    'stock_out_date', v_out_date,
    'updated_delivery_ids', to_jsonb(COALESCE(v_del_ids, ARRAY[]::TEXT[])),
    'updated_dine_in_ids', to_jsonb(COALESCE(v_di_ids, ARRAY[]::TEXT[])),
    'updated_parcel_ids', to_jsonb(COALESCE(v_prc_ids, ARRAY[]::TEXT[]))
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.kitchen_mark_all_in_stock(
  p_channel TEXT DEFAULT 'all'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_scope TEXT := lower(BTRIM(COALESCE(p_channel, 'all')));
  v_del_ids TEXT[] := ARRAY[]::TEXT[];
  v_di_ids TEXT[] := ARRAY[]::TEXT[];
  v_prc_ids TEXT[] := ARRAY[]::TEXT[];
BEGIN
  IF v_scope NOT IN ('all', 'delivery', 'dine_in', 'parcel') THEN
    RAISE EXCEPTION 'Invalid stock reset scope: %', v_scope;
  END IF;

  IF v_scope IN ('all', 'delivery') THEN
    BEGIN
      WITH upd AS (
        UPDATE public.dishes
        SET in_stock = TRUE, stock_out_date = NULL, stock_out_mode = NULL
        WHERE in_stock = FALSE
        RETURNING id::text AS id
      )
      SELECT COALESCE(array_agg(id), ARRAY[]::TEXT[]) INTO v_del_ids FROM upd;
    EXCEPTION WHEN undefined_column THEN
      WITH upd AS (
        UPDATE public.dishes SET in_stock = TRUE WHERE in_stock = FALSE RETURNING id::text AS id
      )
      SELECT COALESCE(array_agg(id), ARRAY[]::TEXT[]) INTO v_del_ids FROM upd;
    END;
  END IF;

  IF v_scope IN ('all', 'dine_in') AND to_regclass('public.dine_in_menu_items') IS NOT NULL THEN
    BEGIN
      WITH upd AS (
        UPDATE public.dine_in_menu_items
        SET is_available = TRUE, stock_out_date = NULL, stock_out_mode = NULL, updated_at = now()
        WHERE is_available = FALSE
        RETURNING id::text AS id
      )
      SELECT COALESCE(array_agg(id), ARRAY[]::TEXT[]) INTO v_di_ids FROM upd;
    EXCEPTION WHEN undefined_column THEN
      WITH upd AS (
        UPDATE public.dine_in_menu_items
        SET is_available = TRUE, updated_at = now()
        WHERE is_available = FALSE
        RETURNING id::text AS id
      )
      SELECT COALESCE(array_agg(id), ARRAY[]::TEXT[]) INTO v_di_ids FROM upd;
    END;
  END IF;

  IF v_scope IN ('all', 'parcel') AND to_regclass('public.parcel_menu_items') IS NOT NULL THEN
    BEGIN
      WITH upd AS (
        UPDATE public.parcel_menu_items
        SET is_available = TRUE, stock_out_date = NULL, stock_out_mode = NULL, updated_at = now()
        WHERE is_available = FALSE
        RETURNING id::text AS id
      )
      SELECT COALESCE(array_agg(id), ARRAY[]::TEXT[]) INTO v_prc_ids FROM upd;
    EXCEPTION WHEN undefined_column THEN
      WITH upd AS (
        UPDATE public.parcel_menu_items
        SET is_available = TRUE, updated_at = now()
        WHERE is_available = FALSE
        RETURNING id::text AS id
      )
      SELECT COALESCE(array_agg(id), ARRAY[]::TEXT[]) INTO v_prc_ids FROM upd;
    END;
  END IF;

  RETURN jsonb_build_object(
    'is_available', TRUE,
    'stock_out_mode', NULL,
    'stock_out_date', NULL,
    'updated_delivery_ids', to_jsonb(COALESCE(v_del_ids, ARRAY[]::TEXT[])),
    'updated_dine_in_ids', to_jsonb(COALESCE(v_di_ids, ARRAY[]::TEXT[])),
    'updated_parcel_ids', to_jsonb(COALESCE(v_prc_ids, ARRAY[]::TEXT[]))
  );
END;
$$;

REVOKE ALL ON FUNCTION public.kitchen_toggle_item_stock(TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kitchen_toggle_item_stock(TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.kitchen_mark_all_in_stock(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kitchen_mark_all_in_stock(TEXT) TO service_role;

RESET lock_timeout;

COMMIT;
