-- ============================================================================
-- Rollback 27: Remove dish portion_variants column
-- ============================================================================

BEGIN;

SET lock_timeout = '5s';

ALTER TABLE public.dishes
  DROP COLUMN IF EXISTS portion_variants;

RESET lock_timeout;

COMMIT;
