-- ============================================================================
-- SMM TAJ IMPERIA — SUPABASE ROLLBACK 41
-- Reverses Migration 41 (Dine-In Itemized Cancellation RPCs & Metadata)
-- ============================================================================

BEGIN;

DROP FUNCTION IF EXISTS public.acknowledge_cancelled_kot_item(UUID);
DROP FUNCTION IF EXISTS public.cancel_dine_in_kot_item(UUID, INTEGER, TEXT, TEXT, TEXT);

DROP INDEX IF EXISTS public.idx_dine_in_kot_items_cancel_unack;

ALTER TABLE public.dine_in_kot_items
  DROP CONSTRAINT IF EXISTS chk_dine_in_kot_item_cancelled_role;

ALTER TABLE public.dine_in_kot_items
  DROP COLUMN IF EXISTS cancel_acknowledged_at,
  DROP COLUMN IF EXISTS was_preparing_on_cancel,
  DROP COLUMN IF EXISTS cancel_reason,
  DROP COLUMN IF EXISTS cancelled_by_name,
  DROP COLUMN IF EXISTS cancelled_by_role,
  DROP COLUMN IF EXISTS cancelled_at;

COMMIT;
