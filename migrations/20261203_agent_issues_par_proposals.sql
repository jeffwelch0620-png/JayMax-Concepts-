-- Bulk Prep agent records (Jeff 2026-12-03, decisions E2 and E3 for the Bulk Prep POC).
--
-- E2 agent_issues: an issue or bottleneck that a staff member raises with the prep agent (in chat or a
-- form), or that the agent spots itself (a missed count, a manifest not accepted by close). Unlike
-- staff_shortage_reports it needs no released task. The owner dashboard and the daily digest read it.
-- Its status changes are new agent_issue_updates rows; the latest one is the issue's status.
--
-- E3 par_proposals: Bulk daily pars that the forecast proposes for one item, waiting for a manager.
-- The agent never writes pars itself (20261105_bulk_daily_pars.sql). A manager's decision is one
-- par_proposal_decisions row; an acceptance names the new planning version, saved with
-- par_source = 'agent' and exactly the proposed daily pars.
--
-- All four tables are append-only. Seeds nothing; no stock, purchase or accounting writes.
-- Apply after 20261105_bulk_daily_pars.sql.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE prep_inventory.agent_issues (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 store_id text NOT NULL REFERENCES public.stores(id),
 business_date date NOT NULL,
 track text NOT NULL DEFAULT 'bulk' CHECK (track IN ('daily', 'bulk')),
 role text NOT NULL CHECK (role IN ('km', 'bpc', 'bpm', 'ops_lead', 'owner', 'agent')),
 source text NOT NULL CHECK (source IN ('chat', 'form', 'agent_check')),
 category text NOT NULL CHECK (category IN ('equipment', 'supply', 'staffing', 'timing', 'count', 'manifest', 'quality', 'waste', 'other')),
 severity text NOT NULL CHECK (severity IN ('info', 'attention', 'urgent')),
 product_id uuid,
 summary text NOT NULL CHECK (length(btrim(summary)) BETWEEN 1 AND 200),
 said text NOT NULL DEFAULT '' CHECK (length(said) <= 4000),   -- the person's own words, kept as said
 detail text NOT NULL DEFAULT '' CHECK (length(detail) <= 4000),
 reported_by text NOT NULL CHECK (length(btrim(reported_by)) BETWEEN 1 AND 160),
 reported_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 request_key uuid NOT NULL UNIQUE,
 request_fingerprint bytea NOT NULL CHECK (octet_length(request_fingerprint) = 32),
 FOREIGN KEY (product_id, store_id) REFERENCES prep_inventory.products(id, store_id)
);
CREATE INDEX agent_issues_day ON prep_inventory.agent_issues(store_id, business_date);

CREATE TABLE prep_inventory.agent_issue_updates (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 issue_id uuid NOT NULL REFERENCES prep_inventory.agent_issues(id),
 status text NOT NULL CHECK (status IN ('acknowledged', 'resolved', 'not_an_issue')),
 note text NOT NULL CHECK (length(btrim(note)) BETWEEN 1 AND 2000),
 actor text NOT NULL CHECK (length(btrim(actor)) BETWEEN 1 AND 160),
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 request_key uuid NOT NULL UNIQUE,
 request_fingerprint bytea NOT NULL CHECK (octet_length(request_fingerprint) = 32)
);
CREATE INDEX agent_issue_updates_issue ON prep_inventory.agent_issue_updates(issue_id, recorded_at);

CREATE TABLE prep_inventory.par_proposals (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 store_id text NOT NULL,
 product_id uuid NOT NULL,
 base_planning_version_id uuid NOT NULL,   -- the plan in force when proposed; its unit and recipe carry over
 week_of date NOT NULL CHECK (extract(isodow FROM week_of) = 1),   -- the Monday of the week the pars are for
 daily_pars numeric[] NOT NULL CHECK (array_ndims(daily_pars) = 1 AND array_lower(daily_pars, 1) = 1   -- as planning_daily_pars_check
   AND cardinality(daily_pars) = 7 AND array_position(daily_pars, NULL) IS NULL
   AND 0 <= ALL(daily_pars) AND 1000000 > ALL(daily_pars)),   -- Monday first, in the plan's unit
 method text NOT NULL CHECK (length(btrim(method)) BETWEEN 1 AND 200),   -- e.g. forecast-toast-scaled
 basis jsonb NOT NULL,   -- the forecast inputs (history window, exclusions, menu adjustments, rule versions)
 proposed_by text NOT NULL CHECK (length(btrim(proposed_by)) BETWEEN 1 AND 160),
 proposed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 request_key uuid NOT NULL UNIQUE,
 request_fingerprint bytea NOT NULL CHECK (octet_length(request_fingerprint) = 32),
 FOREIGN KEY (base_planning_version_id, product_id, store_id) REFERENCES prep_inventory.planning_versions(id, product_id, store_id)
);
CREATE INDEX par_proposals_week ON prep_inventory.par_proposals(store_id, week_of);

CREATE TABLE prep_inventory.par_proposal_decisions (
 proposal_id uuid PRIMARY KEY REFERENCES prep_inventory.par_proposals(id),   -- one decision per proposal
 decision text NOT NULL CHECK (decision IN ('accepted', 'rejected')),
 accepted_planning_version_id uuid UNIQUE REFERENCES prep_inventory.planning_versions(id),
 note text NOT NULL CHECK (length(btrim(note)) BETWEEN 1 AND 2000),
 actor text NOT NULL CHECK (length(btrim(actor)) BETWEEN 1 AND 160),
 decided_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 request_key uuid NOT NULL UNIQUE,
 request_fingerprint bytea NOT NULL CHECK (octet_length(request_fingerprint) = 32),
 CHECK ((decision = 'accepted') = (accepted_planning_version_id IS NOT NULL))
);

-- An acceptance must point at an agent-sourced Bulk plan for the same item with exactly the proposed pars.
CREATE FUNCTION prep_inventory.guard_par_proposal_decision() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog AS $$
DECLARE proposal prep_inventory.par_proposals; base prep_inventory.planning_versions; plan prep_inventory.planning_versions;
BEGIN
 -- A rejection, or an acceptance with no plan (the table check refuses it), needs nothing here.
 IF NEW.decision <> 'accepted' OR NEW.accepted_planning_version_id IS NULL THEN RETURN NEW; END IF;
 SELECT * INTO proposal FROM prep_inventory.par_proposals WHERE id = NEW.proposal_id;
 SELECT * INTO plan FROM prep_inventory.planning_versions WHERE id = NEW.accepted_planning_version_id;
 IF plan.product_id IS DISTINCT FROM proposal.product_id OR plan.store_id IS DISTINCT FROM proposal.store_id THEN
  RAISE EXCEPTION 'An accepted par proposal names a plan for the same item and store';
 END IF;
 IF plan.track <> 'bulk' OR plan.par_source <> 'agent' THEN
  RAISE EXCEPTION 'An accepted par proposal names a Bulk plan saved with par_source agent';
 END IF;
 -- The pars are in the base plan's unit, so the accepted plan keeps that unit and recipe.
 SELECT * INTO base FROM prep_inventory.planning_versions WHERE id = proposal.base_planning_version_id;
 IF plan.unit_profile_id IS DISTINCT FROM base.unit_profile_id OR plan.recipe_version_id IS DISTINCT FROM base.recipe_version_id THEN
  RAISE EXCEPTION 'An accepted par proposal keeps the unit and recipe of the plan it was proposed against';
 END IF;
 IF plan.daily_pars IS DISTINCT FROM proposal.daily_pars THEN
  RAISE EXCEPTION 'An accepted par proposal names a plan with exactly the proposed daily pars';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER par_proposal_decision_matches BEFORE INSERT ON prep_inventory.par_proposal_decisions
 FOR EACH ROW EXECUTE FUNCTION prep_inventory.guard_par_proposal_decision();

DO $tables$
DECLARE t text; client_role text;
BEGIN
 FOREACH t IN ARRAY ARRAY['agent_issues', 'agent_issue_updates', 'par_proposals', 'par_proposal_decisions'] LOOP
  EXECUTE format('CREATE TRIGGER immutable_fact BEFORE UPDATE OR DELETE ON prep_inventory.%I FOR EACH ROW EXECUTE FUNCTION purchasing.reject_fact_change()', t);
  EXECUTE format('ALTER TABLE prep_inventory.%I ENABLE ROW LEVEL SECURITY', t);
  EXECUTE format('REVOKE ALL ON prep_inventory.%I FROM PUBLIC', t);
  FOR client_role IN SELECT rolname FROM pg_catalog.pg_roles WHERE rolname IN ('anon', 'authenticated') LOOP
   EXECUTE format('REVOKE ALL ON prep_inventory.%I FROM %I', t, client_role);
  END LOOP;
 END LOOP;
END $tables$;
REVOKE ALL ON FUNCTION prep_inventory.guard_par_proposal_decision() FROM PUBLIC;
COMMIT;
