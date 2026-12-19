-- ============================================================================
-- SMM TAJ IMPERIA — SUPABASE MIGRATION 38
-- Phase 2: Dine-In Waiters, Targeted KOT Realtime, /waiter & /kitchen-in RPCs
-- ============================================================================
-- 1. Standalone additive migration — zero breaking changes to Delivery or Phase 1.
-- 2. Creates public.dine_in_waiters with strict service_role-only RLS (PINs never
--    exposed to client/anon SELECTs).
-- 3. Adds additive waiter_id/waiter_name/kot_station/round_number/item_status
--    & timestamp columns + indexes + REPLICA IDENTITY FULL for filtered Realtime.
-- 4. Creates atomic SECURITY DEFINER RPCs:
--    - verify_waiter_pin(p_pin)
--    - fire_waiter_kot(p_table_id, p_waiter_id, p_items_json)
--    - update_kot_item_status(p_item_id, p_new_status)
--    - takeover_dine_in_table(p_session_id, p_new_waiter_id)
-- ============================================================================

BEGIN;

SET lock_timeout = '5s';

-- ----------------------------------------------------------------------------
-- 1. Dine-In Waiter Staff Roster (4-digit PIN Login)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.dine_in_waiters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  pin_code TEXT NOT NULL UNIQUE,
  phone TEXT DEFAULT NULL,
  assigned_section_id UUID REFERENCES public.dine_in_sections(id) ON DELETE SET NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_dine_in_waiter_pin_4digit CHECK (pin_code ~ '^[0-9]{4}$')
);

CREATE INDEX IF NOT EXISTS idx_dine_in_waiters_active
  ON public.dine_in_waiters(is_active, name);

-- Strictly service_role ONLY — Waiter PINs must never leak to anon/authenticated clients
ALTER TABLE public.dine_in_waiters ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.dine_in_waiters FROM PUBLIC;
REVOKE ALL ON TABLE public.dine_in_waiters FROM anon;
REVOKE ALL ON TABLE public.dine_in_waiters FROM authenticated;
GRANT ALL ON TABLE public.dine_in_waiters TO service_role;

DROP POLICY IF EXISTS service_role_manage_dine_in_waiters ON public.dine_in_waiters;
CREATE POLICY service_role_manage_dine_in_waiters ON public.dine_in_waiters
  FOR ALL TO service_role USING (true) WITH CHECK (true);

-- ----------------------------------------------------------------------------
-- 2. Extend Existing Dine-In Session & KOT Tables (Additive Columns Only)
-- ----------------------------------------------------------------------------
ALTER TABLE public.dine_in_sessions
  ADD COLUMN IF NOT EXISTS waiter_id UUID REFERENCES public.dine_in_waiters(id) ON DELETE SET NULL;
ALTER TABLE public.dine_in_sessions
  ADD COLUMN IF NOT EXISTS waiter_name TEXT DEFAULT NULL;
ALTER TABLE public.dine_in_sessions
  ADD COLUMN IF NOT EXISTS current_round INTEGER NOT NULL DEFAULT 0;
ALTER TABLE public.dine_in_sessions
  ADD COLUMN IF NOT EXISTS last_kot_at TIMESTAMPTZ NOT NULL DEFAULT now();

ALTER TABLE public.dine_in_kot_batches
  ADD COLUMN IF NOT EXISTS waiter_id UUID REFERENCES public.dine_in_waiters(id) ON DELETE SET NULL;
ALTER TABLE public.dine_in_kot_batches
  ADD COLUMN IF NOT EXISTS waiter_name TEXT DEFAULT NULL;
ALTER TABLE public.dine_in_kot_batches
  ADD COLUMN IF NOT EXISTS round_number INTEGER NOT NULL DEFAULT 1;

ALTER TABLE public.dine_in_kot_items
  ADD COLUMN IF NOT EXISTS waiter_id UUID REFERENCES public.dine_in_waiters(id) ON DELETE SET NULL;
ALTER TABLE public.dine_in_kot_items
  ADD COLUMN IF NOT EXISTS waiter_name TEXT DEFAULT NULL;
ALTER TABLE public.dine_in_kot_items
  ADD COLUMN IF NOT EXISTS kot_station TEXT NOT NULL DEFAULT 'Main Kitchen';
ALTER TABLE public.dine_in_kot_items
  ADD COLUMN IF NOT EXISTS round_number INTEGER NOT NULL DEFAULT 1;
ALTER TABLE public.dine_in_kot_items
  ADD COLUMN IF NOT EXISTS item_status TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE public.dine_in_kot_items
  ADD COLUMN IF NOT EXISTS preparing_at TIMESTAMPTZ DEFAULT NULL;
ALTER TABLE public.dine_in_kot_items
  ADD COLUMN IF NOT EXISTS ready_at TIMESTAMPTZ DEFAULT NULL;
ALTER TABLE public.dine_in_kot_items
  ADD COLUMN IF NOT EXISTS served_at TIMESTAMPTZ DEFAULT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_dine_in_kot_item_status'
      AND conrelid = 'public.dine_in_kot_items'::regclass
  ) THEN
    ALTER TABLE public.dine_in_kot_items
      ADD CONSTRAINT chk_dine_in_kot_item_status
      CHECK (item_status IN ('pending', 'preparing', 'ready', 'served'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_dine_in_kot_items_waiter_status
  ON public.dine_in_kot_items(waiter_id, item_status);
CREATE INDEX IF NOT EXISTS idx_dine_in_kot_items_session_round
  ON public.dine_in_kot_items(session_id, round_number);

-- Required for server-side filtered Realtime updates (filter: 'waiter_id=eq.<id>')
ALTER TABLE public.dine_in_kot_items REPLICA IDENTITY FULL;
ALTER TABLE public.dine_in_sessions REPLICA IDENTITY FULL;
ALTER TABLE public.dine_in_tables REPLICA IDENTITY FULL;
ALTER TABLE public.dine_in_kot_batches REPLICA IDENTITY FULL;

DO $$
BEGIN
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.dine_in_kot_items; EXCEPTION WHEN others THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.dine_in_sessions; EXCEPTION WHEN others THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.dine_in_tables; EXCEPTION WHEN others THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.dine_in_kot_batches; EXCEPTION WHEN others THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.orders; EXCEPTION WHEN others THEN NULL; END;
END $$;

-- ----------------------------------------------------------------------------
-- 3. Atomic Security & Operational RPCs
-- ----------------------------------------------------------------------------

-- 3A. Verify active 4-digit Waiter PIN without exposing PIN roster to client
CREATE OR REPLACE FUNCTION public.verify_waiter_pin(p_pin TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_clean TEXT := BTRIM(COALESCE(p_pin, ''));
  v_waiter RECORD;
BEGIN
  IF v_clean !~ '^[0-9]{4}$' THEN
    RETURN NULL;
  END IF;

  SELECT id, name, assigned_section_id
  INTO v_waiter
  FROM public.dine_in_waiters
  WHERE pin_code = v_clean AND is_active = TRUE
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  RETURN jsonb_build_object(
    'id', v_waiter.id,
    'name', v_waiter.name,
    'assigned_section_id', v_waiter.assigned_section_id
  );
END;
$$;

-- 3B. Fire Waiter KOT in a single transaction (opens/extends table, stamps round & waiter_id)
CREATE OR REPLACE FUNCTION public.fire_waiter_kot(
  p_table_id UUID,
  p_waiter_id UUID,
  p_items_json JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_tbl public.dine_in_tables%ROWTYPE;
  v_waiter public.dine_in_waiters%ROWTYPE;
  v_ses public.dine_in_sessions%ROWTYPE;
  v_session_id UUID;
  v_round INTEGER := 1;
  v_batch_id UUID;
  v_first_station TEXT := 'Main Kitchen';
  v_item JSONB;
  v_station TEXT;
  v_qty INTEGER;
  v_price NUMERIC(10, 2);
  v_new_sub NUMERIC(10, 2) := 0;
BEGIN
  IF p_items_json IS NULL OR jsonb_typeof(p_items_json) <> 'array' OR jsonb_array_length(p_items_json) = 0 THEN
    RAISE EXCEPTION 'At least one item is required to fire KOT';
  END IF;

  SELECT * INTO v_waiter
  FROM public.dine_in_waiters
  WHERE id = p_waiter_id AND is_active = TRUE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Waiter account is inactive or not found';
  END IF;

  SELECT * INTO v_tbl
  FROM public.dine_in_tables
  WHERE id = p_table_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Table not found';
  END IF;
  IF v_tbl.is_active = FALSE THEN
    RAISE EXCEPTION 'Table % is currently disabled', v_tbl.table_number;
  END IF;

  IF v_tbl.active_session_id IS NOT NULL THEN
    SELECT * INTO v_ses
    FROM public.dine_in_sessions
    WHERE id = v_tbl.active_session_id
      AND status IN ('open', 'billed')
    FOR UPDATE;
  END IF;

  IF v_ses.id IS NULL THEN
    v_round := 1;
    INSERT INTO public.dine_in_sessions (
      table_id, table_label, status, waiter_id, waiter_name, current_round, last_kot_at
    )
    VALUES (
      v_tbl.id, v_tbl.table_number, 'open', v_waiter.id, v_waiter.name, v_round, now()
    )
    RETURNING id INTO v_session_id;

    UPDATE public.dine_in_tables
    SET status = 'occupied', active_session_id = v_session_id
    WHERE id = v_tbl.id;
  ELSE
    v_session_id := v_ses.id;
    v_round := GREATEST(0, COALESCE(v_ses.current_round, 0)) + 1;

    UPDATE public.dine_in_sessions
    SET
      status = 'open',
      waiter_id = COALESCE(waiter_id, v_waiter.id),
      waiter_name = COALESCE(waiter_name, v_waiter.name),
      current_round = v_round,
      last_kot_at = now()
    WHERE id = v_session_id;

    UPDATE public.dine_in_tables
    SET status = 'occupied', active_session_id = v_session_id
    WHERE id = v_tbl.id;
  END IF;

  v_first_station := COALESCE(NULLIF(BTRIM(p_items_json->0->>'kot_station'), ''), 'Main Kitchen');
  IF v_first_station NOT IN ('Main Kitchen', 'Tandoor', 'Beverages', 'Desserts') THEN
    v_first_station := 'Main Kitchen';
  END IF;

  INSERT INTO public.dine_in_kot_batches (
    session_id, station, batch_type, status, waiter_id, waiter_name, round_number
  )
  VALUES (
    v_session_id, v_first_station, 'new', 'pending', v_waiter.id, v_waiter.name, v_round
  )
  RETURNING id INTO v_batch_id;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items_json)
  LOOP
    v_station := COALESCE(NULLIF(BTRIM(COALESCE(v_item->>'kot_station', v_item->>'station')), ''), 'Main Kitchen');
    IF v_station NOT IN ('Main Kitchen', 'Tandoor', 'Beverages', 'Desserts') THEN
      v_station := 'Main Kitchen';
    END IF;
    v_qty := GREATEST(1, LEAST(99, COALESCE((v_item->>'qty')::INTEGER, 1)));
    v_price := GREATEST(0, ROUND(COALESCE((v_item->>'unit_price')::NUMERIC, 0), 2));

    INSERT INTO public.dine_in_kot_items (
      kot_batch_id,
      session_id,
      menu_item_id,
      item_name,
      unit_price,
      qty,
      notes,
      is_voided,
      waiter_id,
      waiter_name,
      kot_station,
      round_number,
      item_status
    )
    VALUES (
      v_batch_id,
      v_session_id,
      NULLIF(BTRIM(COALESCE(v_item->>'menu_item_id', '')), ''),
      LEFT(COALESCE(NULLIF(BTRIM(v_item->>'item_name'), ''), 'Item'), 120),
      v_price,
      v_qty,
      LEFT(COALESCE(v_item->>'notes', ''), 140),
      FALSE,
      v_waiter.id,
      v_waiter.name,
      v_station,
      v_round,
      'pending'
    );
  END LOOP;

  SELECT COALESCE(ROUND(SUM(unit_price * qty), 2), 0)
  INTO v_new_sub
  FROM public.dine_in_kot_items
  WHERE session_id = v_session_id AND is_voided = FALSE;

  UPDATE public.dine_in_sessions
  SET subtotal = v_new_sub
  WHERE id = v_session_id;

  RETURN jsonb_build_object(
    'session_id', v_session_id,
    'kot_batch_id', v_batch_id,
    'round_number', v_round,
    'table_label', v_tbl.table_number
  );
END;
$$;

-- 3C. Advance item status cleanly: pending -> preparing -> ready -> served
CREATE OR REPLACE FUNCTION public.update_kot_item_status(
  p_item_id UUID,
  p_new_status TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_status TEXT := lower(BTRIM(COALESCE(p_new_status, '')));
  v_item public.dine_in_kot_items%ROWTYPE;
BEGIN
  IF v_status NOT IN ('pending', 'preparing', 'ready', 'served') THEN
    RAISE EXCEPTION 'Invalid KOT item status: %', v_status;
  END IF;

  UPDATE public.dine_in_kot_items
  SET
    item_status = v_status,
    preparing_at = CASE WHEN v_status = 'preparing' THEN COALESCE(preparing_at, now()) ELSE preparing_at END,
    ready_at = CASE WHEN v_status = 'ready' THEN COALESCE(ready_at, now()) ELSE ready_at END,
    served_at = CASE WHEN v_status = 'served' THEN COALESCE(served_at, now()) ELSE served_at END
  WHERE id = p_item_id
  RETURNING * INTO v_item;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'KOT item not found';
  END IF;

  RETURN to_jsonb(v_item);
END;
$$;

-- 3D. Reassign session + unserved items on waiter shift handover / takeover
CREATE OR REPLACE FUNCTION public.takeover_dine_in_table(
  p_session_id UUID,
  p_new_waiter_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_waiter public.dine_in_waiters%ROWTYPE;
  v_ses public.dine_in_sessions%ROWTYPE;
  v_updated_items INTEGER := 0;
BEGIN
  SELECT * INTO v_waiter
  FROM public.dine_in_waiters
  WHERE id = p_new_waiter_id AND is_active = TRUE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target waiter is inactive or not found';
  END IF;

  UPDATE public.dine_in_sessions
  SET waiter_id = v_waiter.id, waiter_name = v_waiter.name
  WHERE id = p_session_id AND status IN ('open', 'billed')
  RETURNING * INTO v_ses;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Active table session not found';
  END IF;

  UPDATE public.dine_in_kot_batches
  SET waiter_id = v_waiter.id, waiter_name = v_waiter.name
  WHERE session_id = p_session_id;

  UPDATE public.dine_in_kot_items
  SET waiter_id = v_waiter.id, waiter_name = v_waiter.name
  WHERE session_id = p_session_id
    AND is_voided = FALSE
    AND item_status IN ('pending', 'preparing', 'ready');
  GET DIAGNOSTICS v_updated_items = ROW_COUNT;

  RETURN jsonb_build_object(
    'session', to_jsonb(v_ses),
    'reassigned_items', v_updated_items
  );
END;
$$;

REVOKE ALL ON FUNCTION public.verify_waiter_pin(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_waiter_pin(TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.fire_waiter_kot(UUID, UUID, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fire_waiter_kot(UUID, UUID, JSONB) TO service_role;

REVOKE ALL ON FUNCTION public.update_kot_item_status(UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_kot_item_status(UUID, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.takeover_dine_in_table(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.takeover_dine_in_table(UUID, UUID) TO service_role;

RESET lock_timeout;

COMMIT;
