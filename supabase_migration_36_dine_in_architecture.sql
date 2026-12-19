-- ============================================================================
-- SMM TAJ IMPERIA — SUPABASE MIGRATION 36
-- Dine-In Management Architecture (Sections, Tables, Menu Overrides, GST/Charges,
-- Sessions & Station-Routed KOT Batches)
-- ============================================================================
-- 1. Standalone additive migration — zero changes to existing online Delivery tables.
-- 2. Seeds 2 default floor sections ('Main Hall' with T1-T6, 'A/C Section' with AC-1-AC-4)
--    and 1 default row in dine_in_charge_settings using ON CONFLICT DO NOTHING.
-- 3. Enables strict RLS (writes strictly service_role only; SELECT granted to
--    anon/authenticated so Supabase Realtime postgres_changes streams live updates).
-- 4. Enables Supabase Realtime on dine_in_tables, dine_in_sessions, dine_in_kot_batches.
-- ============================================================================

BEGIN;

SET lock_timeout = '5s';

-- 1. Floor Sections
CREATE TABLE IF NOT EXISTS public.dine_in_sections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL UNIQUE,
  description TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2. Dining Tables
CREATE TABLE IF NOT EXISTS public.dine_in_tables (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  section_id UUID NOT NULL REFERENCES public.dine_in_sections(id) ON DELETE CASCADE,
  table_number TEXT NOT NULL UNIQUE,
  capacity INTEGER NOT NULL DEFAULT 4,
  status TEXT NOT NULL DEFAULT 'free',
  active_session_id UUID DEFAULT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  CONSTRAINT chk_dine_in_tables_capacity CHECK (capacity >= 1 AND capacity <= 40),
  CONSTRAINT chk_dine_in_tables_status CHECK (status IN ('free', 'occupied', 'billed'))
);

-- 3. Dine-In Menu Overrides (isolated from Delivery prices & stock; matches public.dishes.id TEXT PK)
CREATE TABLE IF NOT EXISTS public.dine_in_menu_overrides (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  menu_item_id TEXT NOT NULL UNIQUE REFERENCES public.dishes(id) ON DELETE CASCADE,
  dine_in_price NUMERIC(10, 2) DEFAULT NULL,
  is_available_dine_in BOOLEAN NOT NULL DEFAULT TRUE,
  kot_station TEXT NOT NULL DEFAULT 'Main Kitchen',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_dine_in_override_price CHECK (dine_in_price IS NULL OR dine_in_price >= 0),
  CONSTRAINT chk_dine_in_override_station CHECK (kot_station IN ('Main Kitchen', 'Tandoor', 'Beverages', 'Desserts'))
);

-- 4. Dine-In GST, Service Charge & Extra Charges Settings (single-row config)
CREATE TABLE IF NOT EXISTS public.dine_in_charge_settings (
  id INTEGER PRIMARY KEY DEFAULT 1,
  gst_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  gst_scheme TEXT NOT NULL DEFAULT 'regular_5',
  gst_mode TEXT NOT NULL DEFAULT 'exclusive',
  cgst_percent NUMERIC(5, 2) NOT NULL DEFAULT 2.50,
  sgst_percent NUMERIC(5, 2) NOT NULL DEFAULT 2.50,
  gstin TEXT NOT NULL DEFAULT '',
  fssai_number TEXT NOT NULL DEFAULT '',
  sac_code TEXT NOT NULL DEFAULT '996331',
  invoice_prefix TEXT NOT NULL DEFAULT 'SMM-DIN-',
  service_charge_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  service_charge_percent NUMERIC(5, 2) NOT NULL DEFAULT 5.00,
  service_charge_removable BOOLEAN NOT NULL DEFAULT TRUE,
  extra_charges JSONB NOT NULL DEFAULT '[]'::jsonb,
  auto_round_off BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_dine_in_charge_settings_singleton CHECK (id = 1),
  CONSTRAINT chk_dine_in_gst_scheme CHECK (gst_scheme IN ('regular_5', 'specified_18', 'composition', 'custom', 'none')),
  CONSTRAINT chk_dine_in_gst_mode CHECK (gst_mode IN ('exclusive', 'inclusive')),
  CONSTRAINT chk_dine_in_cgst_range CHECK (cgst_percent >= 0 AND cgst_percent <= 28),
  CONSTRAINT chk_dine_in_sgst_range CHECK (sgst_percent >= 0 AND sgst_percent <= 28),
  CONSTRAINT chk_dine_in_service_charge_range CHECK (service_charge_percent >= 0 AND service_charge_percent <= 25)
);

-- 5. Live Table Sessions
CREATE TABLE IF NOT EXISTS public.dine_in_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  table_id UUID REFERENCES public.dine_in_tables(id) ON DELETE SET NULL,
  table_label TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  subtotal NUMERIC(10, 2) NOT NULL DEFAULT 0,
  service_charge NUMERIC(10, 2) NOT NULL DEFAULT 0,
  extra_charges_total NUMERIC(10, 2) NOT NULL DEFAULT 0,
  cgst NUMERIC(10, 2) NOT NULL DEFAULT 0,
  sgst NUMERIC(10, 2) NOT NULL DEFAULT 0,
  round_off NUMERIC(10, 2) NOT NULL DEFAULT 0,
  grand_total NUMERIC(10, 2) NOT NULL DEFAULT 0,
  payment_mode TEXT DEFAULT NULL,
  payment_details JSONB NOT NULL DEFAULT '{}'::jsonb,
  service_charge_waived BOOLEAN NOT NULL DEFAULT FALSE,
  invoice_number TEXT DEFAULT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  settled_at TIMESTAMPTZ DEFAULT NULL,
  CONSTRAINT chk_dine_in_session_status CHECK (status IN ('open', 'billed', 'settled', 'voided'))
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'fk_dine_in_tables_active_session'
      AND conrelid = 'public.dine_in_tables'::regclass
  ) THEN
    ALTER TABLE public.dine_in_tables
      ADD CONSTRAINT fk_dine_in_tables_active_session
      FOREIGN KEY (active_session_id) REFERENCES public.dine_in_sessions(id) ON DELETE SET NULL;
  END IF;
END $$;

-- 6. KOT Batches (Routed by Kitchen Station)
CREATE TABLE IF NOT EXISTS public.dine_in_kot_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID NOT NULL REFERENCES public.dine_in_sessions(id) ON DELETE CASCADE,
  kot_number SERIAL,
  station TEXT NOT NULL DEFAULT 'Main Kitchen',
  batch_type TEXT NOT NULL DEFAULT 'new',
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_dine_in_kot_batch_type CHECK (batch_type IN ('new', 'void')),
  CONSTRAINT chk_dine_in_kot_batch_status CHECK (status IN ('pending', 'preparing', 'ready'))
);

-- 7. KOT Items
CREATE TABLE IF NOT EXISTS public.dine_in_kot_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kot_batch_id UUID NOT NULL REFERENCES public.dine_in_kot_batches(id) ON DELETE CASCADE,
  session_id UUID NOT NULL REFERENCES public.dine_in_sessions(id) ON DELETE CASCADE,
  menu_item_id TEXT REFERENCES public.dishes(id) ON DELETE SET NULL,
  item_name TEXT NOT NULL,
  unit_price NUMERIC(10, 2) NOT NULL DEFAULT 0,
  qty INTEGER NOT NULL DEFAULT 1,
  notes TEXT NOT NULL DEFAULT '',
  is_voided BOOLEAN NOT NULL DEFAULT FALSE,
  CONSTRAINT chk_dine_in_kot_item_qty CHECK (qty > 0),
  CONSTRAINT chk_dine_in_kot_item_price CHECK (unit_price >= 0)
);

-- Supporting Indexes
CREATE INDEX IF NOT EXISTS idx_dine_in_sections_sort ON public.dine_in_sections(sort_order, created_at);
CREATE INDEX IF NOT EXISTS idx_dine_in_tables_section ON public.dine_in_tables(section_id, sort_order, table_number);
CREATE INDEX IF NOT EXISTS idx_dine_in_tables_active_session ON public.dine_in_tables(active_session_id) WHERE active_session_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_dine_in_sessions_status ON public.dine_in_sessions(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_dine_in_sessions_table ON public.dine_in_sessions(table_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_dine_in_sessions_invoice_unique ON public.dine_in_sessions(invoice_number) WHERE invoice_number IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_dine_in_kot_batches_session ON public.dine_in_kot_batches(session_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_dine_in_kot_items_batch ON public.dine_in_kot_items(kot_batch_id);
CREATE INDEX IF NOT EXISTS idx_dine_in_kot_items_session ON public.dine_in_kot_items(session_id);

-- Seed Default Sections ('Main Hall' & 'A/C Section')
INSERT INTO public.dine_in_sections (name, description, sort_order, is_active)
VALUES
  ('Main Hall', 'Primary dining hall floor tables', 1, TRUE),
  ('A/C Section', 'Air-conditioned family dining room', 2, TRUE)
ON CONFLICT (name) DO NOTHING;

-- Seed Default Tables (T1-T6 in Main Hall, AC-1-AC-4 in A/C Section)
INSERT INTO public.dine_in_tables (section_id, table_number, capacity, status, sort_order, is_active)
SELECT s.id, t.table_number, t.capacity, 'free', t.sort_order, TRUE
FROM public.dine_in_sections s
JOIN (
  VALUES
    ('Main Hall', 'T1', 4, 1),
    ('Main Hall', 'T2', 4, 2),
    ('Main Hall', 'T3', 4, 3),
    ('Main Hall', 'T4', 4, 4),
    ('Main Hall', 'T5', 6, 5),
    ('Main Hall', 'T6', 6, 6),
    ('A/C Section', 'AC-1', 4, 1),
    ('A/C Section', 'AC-2', 4, 2),
    ('A/C Section', 'AC-3', 4, 3),
    ('A/C Section', 'AC-4', 6, 4)
) AS t(section_name, table_number, capacity, sort_order)
  ON s.name = t.section_name
ON CONFLICT (table_number) DO NOTHING;

-- Seed Default Single-Row GST & Charge Settings
INSERT INTO public.dine_in_charge_settings (
  id, gst_enabled, gst_scheme, gst_mode, cgst_percent, sgst_percent,
  gstin, fssai_number, sac_code, invoice_prefix,
  service_charge_enabled, service_charge_percent, service_charge_removable,
  extra_charges, auto_round_off
)
VALUES (
  1, TRUE, 'regular_5', 'exclusive', 2.50, 2.50,
  '', '', '996331', 'SMM-DIN-',
  FALSE, 5.00, TRUE,
  '[]'::jsonb, TRUE
)
ON CONFLICT (id) DO NOTHING;

-- Row-Level Security & Strict Write Lockdown (service_role writes only; read-only SELECT for Realtime)
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'dine_in_sections',
    'dine_in_tables',
    'dine_in_menu_overrides',
    'dine_in_charge_settings',
    'dine_in_sessions',
    'dine_in_kot_batches',
    'dine_in_kot_items'
  ]
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC', tbl);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon', tbl);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM authenticated', tbl);
    EXECUTE format('GRANT SELECT ON TABLE public.%I TO anon, authenticated', tbl);
    EXECUTE format('GRANT ALL ON TABLE public.%I TO service_role', tbl);

    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', 'public_read_' || tbl, tbl);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO anon, authenticated USING (true)', 'public_read_' || tbl, tbl);

    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', 'service_role_manage_' || tbl, tbl);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR ALL TO service_role USING (true) WITH CHECK (true)', 'service_role_manage_' || tbl, tbl);
  END LOOP;
END $$;

GRANT USAGE, SELECT ON SEQUENCE public.dine_in_kot_batches_kot_number_seq TO service_role;

-- Enable Supabase Realtime on Live Tables, Sessions, and KOT Batches
DO $$
BEGIN
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.dine_in_tables; EXCEPTION WHEN others THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.dine_in_sessions; EXCEPTION WHEN others THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.dine_in_kot_batches; EXCEPTION WHEN others THEN NULL; END;
END $$;

RESET lock_timeout;

COMMIT;
