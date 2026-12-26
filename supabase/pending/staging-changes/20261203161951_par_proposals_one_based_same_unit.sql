-- DRAFT, applied nowhere new. Staging ran this on 2026-12-03 (its history entry 20261203161951); the text below is what it ran.
-- Production does not need it. migrations/20261203_agent_issues_par_proposals.sql already holds both parts:
-- the list check (written as one check there, two on staging) and the same trigger function.
-- Place: straight after that file.
-- Staging already has it, so do not run it there again.
BEGIN;
ALTER TABLE prep_inventory.par_proposals ADD CONSTRAINT par_proposals_one_based CHECK (array_ndims(daily_pars) = 1 AND array_lower(daily_pars, 1) = 1);

CREATE OR REPLACE FUNCTION prep_inventory.guard_par_proposal_decision() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog AS $$
DECLARE proposal prep_inventory.par_proposals; base prep_inventory.planning_versions; plan prep_inventory.planning_versions;
BEGIN
 IF NEW.decision <> 'accepted' OR NEW.accepted_planning_version_id IS NULL THEN RETURN NEW; END IF;
 SELECT * INTO proposal FROM prep_inventory.par_proposals WHERE id = NEW.proposal_id;
 SELECT * INTO plan FROM prep_inventory.planning_versions WHERE id = NEW.accepted_planning_version_id;
 IF plan.product_id IS DISTINCT FROM proposal.product_id OR plan.store_id IS DISTINCT FROM proposal.store_id THEN
  RAISE EXCEPTION 'An accepted par proposal names a plan for the same item and store';
 END IF;
 IF plan.track <> 'bulk' OR plan.par_source <> 'agent' THEN
  RAISE EXCEPTION 'An accepted par proposal names a Bulk plan saved with par_source agent';
 END IF;
 SELECT * INTO base FROM prep_inventory.planning_versions WHERE id = proposal.base_planning_version_id;
 IF plan.unit_profile_id IS DISTINCT FROM base.unit_profile_id OR plan.recipe_version_id IS DISTINCT FROM base.recipe_version_id THEN
  RAISE EXCEPTION 'An accepted par proposal keeps the unit and recipe of the plan it was proposed against';
 END IF;
 IF plan.daily_pars IS DISTINCT FROM proposal.daily_pars THEN
  RAISE EXCEPTION 'An accepted par proposal names a plan with exactly the proposed daily pars';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION prep_inventory.guard_par_proposal_decision() FROM PUBLIC;
COMMIT;
