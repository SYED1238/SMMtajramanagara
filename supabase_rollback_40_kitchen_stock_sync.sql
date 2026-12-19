-- ============================================================================
-- SMM TAJ IMPERIA — SUPABASE ROLLBACK 40
-- Reverses Migration 40 (Kitchen-In Menu Stock Sync RPCs)
-- ============================================================================

BEGIN;

DROP FUNCTION IF EXISTS public.kitchen_mark_all_in_stock(TEXT);
DROP FUNCTION IF EXISTS public.kitchen_toggle_item_stock(TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN);

COMMIT;
