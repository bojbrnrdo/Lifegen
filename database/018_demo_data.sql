-- Reversible, administrator-only demo content. Demo rows coexist with real rows
-- in the same live database, but their own markers let public read models omit
-- them and let the Admin seeder remove only its demo graph.
BEGIN;
SELECT pg_advisory_xact_lock(72114026);

ALTER TABLE public.community_posts
  ADD COLUMN IF NOT EXISTS is_demo boolean NOT NULL DEFAULT false;

-- A church may keep both its real prize and a demo prize for the same month.
-- Preserve all existing rows as real, then key the table by (month,is_demo).
ALTER TABLE public.monthly_prizes
  ADD COLUMN IF NOT EXISTS is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE public.monthly_prizes
  DROP CONSTRAINT IF EXISTS monthly_prizes_pkey;
ALTER TABLE public.monthly_prizes
  ADD CONSTRAINT monthly_prizes_pkey PRIMARY KEY (month,is_demo);

CREATE INDEX IF NOT EXISTS people_demo_idx
  ON public.people(is_demo,id) WHERE is_demo;
CREATE INDEX IF NOT EXISTS networks_demo_idx
  ON public.networks(is_demo,id) WHERE is_demo;
CREATE INDEX IF NOT EXISTS lifegroups_demo_idx
  ON public.lifegroups(is_demo,id) WHERE is_demo;
CREATE INDEX IF NOT EXISTS calendar_events_demo_idx
  ON public.calendar_events(is_demo,event_date) WHERE is_demo;
CREATE INDEX IF NOT EXISTS community_posts_demo_idx
  ON public.community_posts(is_demo,created_at DESC) WHERE is_demo;
CREATE INDEX IF NOT EXISTS monthly_prizes_demo_idx
  ON public.monthly_prizes(is_demo,month) WHERE is_demo;

INSERT INTO public.schema_migrations(version)
VALUES ('018_demo_data')
ON CONFLICT DO NOTHING;
COMMIT;
