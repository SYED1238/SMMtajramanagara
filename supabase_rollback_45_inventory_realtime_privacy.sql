-- ============================================================================
-- SMM TAJ IMPERIA — SUPABASE ROLLBACK 45
-- Reverts column-level inventory_items grant & publication filter
-- ============================================================================

BEGIN;

SET lock_timeout = '5s';

GRANT SELECT ON TABLE public.inventory_items TO anon, authenticated;
ALTER TABLE public.inventory_items REPLICA IDENTITY FULL;

DO $$
BEGIN
  BEGIN
    ALTER PUBLICATION supabase_realtime DROP TABLE public.inventory_items;
  EXCEPTION WHEN others THEN NULL;
  END;
  BEGIN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.inventory_items;
  EXCEPTION WHEN others THEN NULL;
  END;
END $$;

RESET lock_timeout;

COMMIT;
