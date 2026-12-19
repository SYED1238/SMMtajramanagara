-- ============================================================================
-- SMM TAJ IMPERIA — SUPABASE MIGRATION 45
-- Enforce Column-Level Anon/Realtime Privacy on inventory_items
-- ============================================================================
-- Prevents anonymous REST clients and Kitchen Realtime frames from receiving
-- financial or supplier contact columns (avg_unit_cost, supplier_name, supplier_phone).
-- Admin & Kitchen APIs continue reading/writing full columns via service_role.
-- ============================================================================

BEGIN;

SET lock_timeout = '5s';

ALTER TABLE public.inventory_items REPLICA IDENTITY DEFAULT;

DO $$
BEGIN
  BEGIN
    ALTER PUBLICATION supabase_realtime DROP TABLE public.inventory_items;
  EXCEPTION WHEN others THEN NULL;
  END;

  BEGIN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.inventory_items (
      id, name, category, image_url, tracking_mode,
      weight_value, weight_unit, min_par_weight, full_weight_capacity,
      qty_value, qty_unit, min_par_qty, full_qty_capacity,
      unit_weight_ratio, stock_status, linked_dish_names,
      chef_alert_active, chef_alert_note, chef_alert_at,
      is_active, updated_at
    );
  EXCEPTION WHEN others THEN
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.inventory_items;
    EXCEPTION WHEN others THEN NULL;
    END;
  END;
END $$;

REVOKE ALL ON TABLE public.inventory_items FROM PUBLIC;
REVOKE ALL ON TABLE public.inventory_items FROM anon;
REVOKE ALL ON TABLE public.inventory_items FROM authenticated;

GRANT SELECT (
  id, name, category, image_url, tracking_mode,
  weight_value, weight_unit, min_par_weight, full_weight_capacity,
  qty_value, qty_unit, min_par_qty, full_qty_capacity,
  unit_weight_ratio, stock_status, linked_dish_names,
  chef_alert_active, chef_alert_note, chef_alert_at,
  is_active, updated_at
) ON TABLE public.inventory_items TO anon, authenticated;

GRANT ALL ON TABLE public.inventory_items TO service_role;

RESET lock_timeout;

COMMIT;
