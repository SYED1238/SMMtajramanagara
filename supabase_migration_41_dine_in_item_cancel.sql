-- ============================================================================
-- SMM TAJ IMPERIA — SUPABASE MIGRATION 41
-- Phase 3.6: Dine-In Itemized Cancellation Loop & Kitchen Acknowledgement RPCs
-- ============================================================================
-- 1. Standalone additive migration — zero modifications to Delivery, Parcel,
--    Menu Stock, or existing settlement flows.
-- 2. Extends public.dine_in_kot_items with cancellation & kitchen-ack columns:
--    cancelled_at, cancelled_by_role, cancelled_by_name, cancel_reason,
--    was_preparing_on_cancel, cancel_acknowledged_at.
-- 3. Expands chk_dine_in_kot_item_status CHECK constraint to allow 'cancelled'.
-- 4. Creates atomic SECURITY DEFINER RPCs:
--    - cancel_dine_in_kot_item(p_item_id, p_cancel_qty, p_reason, p_actor_role, p_actor_name)
--    - acknowledge_cancelled_kot_item(p_item_id)
-- ============================================================================

BEGIN;

SET lock_timeout = '5s';

-- ----------------------------------------------------------------------------
-- 1. Extend dine_in_kot_items with Cancellation & Kitchen Ack Metadata
-- ----------------------------------------------------------------------------
ALTER TABLE public.dine_in_kot_items
  ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ DEFAULT NULL;
ALTER TABLE public.dine_in_kot_items
  ADD COLUMN IF NOT EXISTS cancelled_by_role TEXT DEFAULT NULL;
ALTER TABLE public.dine_in_kot_items
  ADD COLUMN IF NOT EXISTS cancelled_by_name TEXT DEFAULT NULL;
ALTER TABLE public.dine_in_kot_items
  ADD COLUMN IF NOT EXISTS cancel_reason TEXT DEFAULT NULL;
ALTER TABLE public.dine_in_kot_items
  ADD COLUMN IF NOT EXISTS was_preparing_on_cancel BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE public.dine_in_kot_items
  ADD COLUMN IF NOT EXISTS cancel_acknowledged_at TIMESTAMPTZ DEFAULT NULL;

DO $$
BEGIN
  ALTER TABLE public.dine_in_kot_items
    DROP CONSTRAINT IF EXISTS chk_dine_in_kot_item_status;
  ALTER TABLE public.dine_in_kot_items
    ADD CONSTRAINT chk_dine_in_kot_item_status
    CHECK (item_status IN ('pending', 'preparing', 'ready', 'served', 'cancelled'));

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_dine_in_kot_item_cancelled_role'
      AND conrelid = 'public.dine_in_kot_items'::regclass
  ) THEN
    ALTER TABLE public.dine_in_kot_items
      ADD CONSTRAINT chk_dine_in_kot_item_cancelled_role
      CHECK (cancelled_by_role IS NULL OR cancelled_by_role IN ('waiter', 'admin'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_dine_in_kot_items_cancel_unack
  ON public.dine_in_kot_items(session_id, cancelled_at)
  WHERE item_status = 'cancelled' AND cancel_acknowledged_at IS NULL;

-- ----------------------------------------------------------------------------
-- 2. Atomic Dish Cancellation RPC (Full & Partial Qty + Anti-Theft Guard)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cancel_dine_in_kot_item(
  p_item_id UUID,
  p_cancel_qty INTEGER,
  p_reason TEXT,
  p_actor_role TEXT,
  p_actor_name TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_item public.dine_in_kot_items%ROWTYPE;
  v_ses public.dine_in_sessions%ROWTYPE;
  v_actor_role TEXT := lower(BTRIM(COALESCE(p_actor_role, 'waiter')));
  v_actor_name TEXT := LEFT(COALESCE(NULLIF(BTRIM(p_actor_name), ''), CASE WHEN v_actor_role = 'admin' THEN 'Cashier / Admin' ELSE 'Waiter' END), 60);
  v_reason TEXT := COALESCE(NULLIF(LEFT(BTRIM(COALESCE(p_reason, '')), 140), ''), 'Cancelled');
  v_cancel_qty INTEGER;
  v_was_preparing BOOLEAN;
  v_new_sub NUMERIC(10, 2);
  v_cancelled_row public.dine_in_kot_items%ROWTYPE;
  v_remaining_row public.dine_in_kot_items%ROWTYPE;
  v_is_partial BOOLEAN := FALSE;
BEGIN
  IF v_actor_role NOT IN ('waiter', 'admin') THEN
    RAISE EXCEPTION 'Invalid actor role: %', v_actor_role;
  END IF;

  SELECT * INTO v_item
  FROM public.dine_in_kot_items
  WHERE id = p_item_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'KOT item not found';
  END IF;

  SELECT * INTO v_ses
  FROM public.dine_in_sessions
  WHERE id = v_item.session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Linked dining session not found';
  END IF;

  IF v_ses.status IN ('settled', 'voided') THEN
    RAISE EXCEPTION 'Cannot cancel items on a settled or voided session';
  END IF;

  IF v_item.is_voided = TRUE OR v_item.item_status = 'cancelled' THEN
    RAISE EXCEPTION 'This item has already been cancelled';
  END IF;

  IF v_actor_role = 'waiter' AND v_item.item_status IN ('ready', 'served') THEN
    RAISE EXCEPTION 'Only cashier/admin can void ready or served items';
  END IF;

  v_was_preparing := (v_item.item_status = 'preparing');
  v_cancel_qty := GREATEST(1, LEAST(v_item.qty, COALESCE(p_cancel_qty, v_item.qty)));

  IF v_cancel_qty >= v_item.qty THEN
    UPDATE public.dine_in_kot_items
    SET
      item_status = 'cancelled',
      is_voided = TRUE,
      cancelled_at = now(),
      cancelled_by_role = v_actor_role,
      cancelled_by_name = v_actor_name,
      cancel_reason = v_reason,
      was_preparing_on_cancel = v_was_preparing,
      cancel_acknowledged_at = NULL
    WHERE id = v_item.id
    RETURNING * INTO v_cancelled_row;
  ELSE
    v_is_partial := TRUE;

    UPDATE public.dine_in_kot_items
    SET qty = v_item.qty - v_cancel_qty
    WHERE id = v_item.id
    RETURNING * INTO v_remaining_row;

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
      item_status,
      preparing_at,
      ready_at,
      served_at,
      cancelled_at,
      cancelled_by_role,
      cancelled_by_name,
      cancel_reason,
      was_preparing_on_cancel,
      cancel_acknowledged_at
    )
    VALUES (
      v_item.kot_batch_id,
      v_item.session_id,
      v_item.menu_item_id,
      v_item.item_name,
      v_item.unit_price,
      v_cancel_qty,
      v_item.notes,
      TRUE,
      v_item.waiter_id,
      v_item.waiter_name,
      v_item.kot_station,
      v_item.round_number,
      'cancelled',
      v_item.preparing_at,
      v_item.ready_at,
      v_item.served_at,
      now(),
      v_actor_role,
      v_actor_name,
      v_reason,
      v_was_preparing,
      NULL
    )
    RETURNING * INTO v_cancelled_row;
  END IF;

  SELECT COALESCE(ROUND(SUM(unit_price * qty), 2), 0)
  INTO v_new_sub
  FROM public.dine_in_kot_items
  WHERE session_id = v_item.session_id
    AND is_voided = FALSE
    AND item_status <> 'cancelled';

  UPDATE public.dine_in_sessions
  SET
    subtotal = v_new_sub,
    last_kot_at = now()
  WHERE id = v_item.session_id;

  RETURN jsonb_build_object(
    'item', to_jsonb(v_cancelled_row),
    'remaining_item', CASE WHEN v_is_partial THEN to_jsonb(v_remaining_row) ELSE NULL END,
    'session_id', v_item.session_id,
    'session_subtotal', v_new_sub,
    'was_partial', v_is_partial
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. Chef Acknowledgement RPC (Clears Red Urgent Alarm on /kitchen-in)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.acknowledge_cancelled_kot_item(
  p_item_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_item public.dine_in_kot_items%ROWTYPE;
BEGIN
  UPDATE public.dine_in_kot_items
  SET cancel_acknowledged_at = COALESCE(cancel_acknowledged_at, now())
  WHERE id = p_item_id
    AND item_status = 'cancelled'
  RETURNING * INTO v_item;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Cancelled KOT item not found';
  END IF;

  RETURN to_jsonb(v_item);
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_dine_in_kot_item(UUID, INTEGER, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_dine_in_kot_item(UUID, INTEGER, TEXT, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.acknowledge_cancelled_kot_item(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.acknowledge_cancelled_kot_item(UUID) TO service_role;

RESET lock_timeout;

COMMIT;
