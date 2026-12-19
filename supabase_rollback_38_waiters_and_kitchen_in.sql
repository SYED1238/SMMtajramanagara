-- ============================================================================
-- SMM TAJ IMPERIA — ROLLBACK MIGRATION 38 (Phase 2: Waiters & Kitchen-In)
-- ============================================================================
BEGIN;

DROP FUNCTION IF EXISTS public.takeover_dine_in_table(UUID, UUID);
DROP FUNCTION IF EXISTS public.update_kot_item_status(UUID, TEXT);
DROP FUNCTION IF EXISTS public.fire_waiter_kot(UUID, UUID, JSONB);
DROP FUNCTION IF EXISTS public.verify_waiter_pin(TEXT);

DROP INDEX IF EXISTS public.idx_dine_in_kot_items_session_round;
DROP INDEX IF EXISTS public.idx_dine_in_kot_items_waiter_status;

ALTER TABLE public.dine_in_kot_items
  DROP CONSTRAINT IF EXISTS chk_dine_in_kot_item_status;

ALTER TABLE public.dine_in_kot_items
  DROP COLUMN IF EXISTS served_at,
  DROP COLUMN IF EXISTS ready_at,
  DROP COLUMN IF EXISTS preparing_at,
  DROP COLUMN IF EXISTS item_status,
  DROP COLUMN IF EXISTS round_number,
  DROP COLUMN IF EXISTS kot_station,
  DROP COLUMN IF EXISTS waiter_name,
  DROP COLUMN IF EXISTS waiter_id;

ALTER TABLE public.dine_in_kot_batches
  DROP COLUMN IF EXISTS round_number,
  DROP COLUMN IF EXISTS waiter_name,
  DROP COLUMN IF EXISTS waiter_id;

ALTER TABLE public.dine_in_sessions
  DROP COLUMN IF EXISTS last_kot_at,
  DROP COLUMN IF EXISTS current_round,
  DROP COLUMN IF EXISTS waiter_name,
  DROP COLUMN IF EXISTS waiter_id;

DROP TABLE IF EXISTS public.dine_in_waiters CASCADE;

COMMIT;
