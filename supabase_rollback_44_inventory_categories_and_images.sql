-- ============================================================================
-- SMM TAJ IMPERIA — SUPABASE ROLLBACK 44
-- Reverts Inventory Custom Categories & image_url Column
-- ============================================================================

BEGIN;

SET lock_timeout = '5s';

-- Reassign any custom-category items back to 'Other' before restoring CHECK
UPDATE public.inventory_items
SET category = 'Other'
WHERE category NOT IN ('Vegs', 'Meat', 'Dairy', 'Dry & Masala', 'Packaging', 'Beverages', 'Other');

ALTER TABLE public.inventory_items
  DROP CONSTRAINT IF EXISTS chk_inventory_items_category_len;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_inventory_items_category'
  ) THEN
    ALTER TABLE public.inventory_items
      ADD CONSTRAINT chk_inventory_items_category
      CHECK (category IN ('Vegs', 'Meat', 'Dairy', 'Dry & Masala', 'Packaging', 'Beverages', 'Other'));
  END IF;
END $$;

ALTER TABLE public.inventory_items
  DROP COLUMN IF EXISTS image_url;

DROP POLICY IF EXISTS service_role_manage_inventory_categories ON public.inventory_categories;
DROP POLICY IF EXISTS public_read_inventory_categories ON public.inventory_categories;
DROP TABLE IF EXISTS public.inventory_categories;

RESET lock_timeout;

COMMIT;
