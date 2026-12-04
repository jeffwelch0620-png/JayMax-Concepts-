"""Bulk Prep agent records (Jeff 2026-12-03, E2 and E3): staff issues raised with the prep agent, and
forecast par proposals that wait for a manager. An acceptance must name an agent-sourced Bulk plan for
the same item with exactly the proposed daily pars; every record is append-only."""
import os
import unittest
from uuid import UUID, uuid4

import asyncpg

import test_bulk_daily_pars as daily_pars

MIGRATION = 'migrations/20261203_agent_issues_par_proposals.sql'
PARS = ['1', '2', '3', '4', '5', '6', '7']


@unittest.skipUnless(os.getenv('NATIVE_PURCHASE_TEST_DSN'), 'Disposable PostgreSQL required')
class AgentRecordDatabaseTests(daily_pars.BulkDailyParDatabaseTests):
    for _name in [n for n in dir(daily_pars.BulkDailyParDatabaseTests) if n.startswith('test_')]:
        locals()[_name] = None
    del _name

    async def asyncSetUp(self):
        await super().asyncSetUp()
        async with self.pool.acquire() as c:
            await c.execute((daily_pars.run_days.supply.day.recovery.counts.native.ROOT / MIGRATION).read_text(encoding='utf-8'))
        self.base = await self.daily_pars()

    async def propose(self, c, pars=PARS):
        return await c.fetchval('''INSERT INTO prep_inventory.par_proposals(store_id,product_id,base_planning_version_id,week_of,daily_pars,
            method,basis,proposed_by,request_key,request_fingerprint) VALUES('berts',$1,$2,'2026-11-30',$3::numeric[],'forecast-toast-scaled',$4::jsonb,
            'synthetic-forecast',$5,$6) RETURNING id''', UUID(self.base['product_id']), UUID(self.base['id']), pars,
            {'history_start': '2026-06-01'}, uuid4(), b'\x00' * 32)

    async def agent_plan(self, c, pars=PARS, source='agent', unit=None):
        """The next plan revision with these daily pars, written directly (the save path is the app's own)."""
        plan = await c.fetchrow('SELECT * FROM prep_inventory.planning_versions WHERE product_id=$1 ORDER BY revision DESC LIMIT 1', UUID(self.base['product_id']))
        ident = uuid4()
        async with c.transaction():
            await c.execute('SET LOCAL session_replication_role = replica')
            await c.execute('''INSERT INTO prep_inventory.planning_versions SELECT (jsonb_populate_record(NULL::prep_inventory.planning_versions,
                to_jsonb(t) || $2::jsonb)).* FROM prep_inventory.planning_versions t WHERE id=$1''', plan['id'],
                {'id': str(ident), 'revision': plan['revision'] + 1, 'predecessor_id': str(plan['id']), 'daily_pars': pars,
                 'par_source': source, 'request_key': str(uuid4()), 'unit_profile_id': str(unit or self.base['unit_profile_id'])})
        return ident

    async def decide(self, c, proposal, decision, plan=None):
        await c.execute('''INSERT INTO prep_inventory.par_proposal_decisions(proposal_id,decision,accepted_planning_version_id,note,actor,
            request_key,request_fingerprint) VALUES($1,$2,$3,'Invented review','synthetic-manager',$4,$5)''', proposal, decision, plan, uuid4(), b'\x00' * 32)

    async def test_an_acceptance_names_an_agent_plan_with_exactly_the_proposed_pars(self):
        async with self.pool.acquire() as c:
            proposal = await self.propose(c)
            for plan, message in ((await self.agent_plan(c, PARS, 'manual'), 'par_source agent'),
                                  (await self.agent_plan(c, ['1'] * 7), 'exactly the proposed daily pars')):
                with self.assertRaisesRegex(asyncpg.PostgresError, message):
                    await self.decide(c, proposal, 'accepted', plan)
            with self.assertRaises(asyncpg.CheckViolationError):
                await self.decide(c, proposal, 'accepted', None)
            # Same pars in another counting unit are not the proposed pars.
            other = await c.fetchval('''SELECT id FROM prep_inventory.unit_profiles WHERE product_version_id=(SELECT product_version_id FROM prep_inventory.unit_profiles
                WHERE id=$1) AND id<>$1 LIMIT 1''', UUID(self.base['unit_profile_id']))
            if other is None:
                other = UUID((await self.profile(self.p, 'tray', '3'))['id'])
            with self.assertRaisesRegex(asyncpg.PostgresError, 'unit and recipe'):
                await self.decide(c, proposal, 'accepted', await self.agent_plan(c, PARS, 'agent', unit=other))
            good = await self.agent_plan(c)
            await self.decide(c, proposal, 'accepted', good)
            with self.assertRaises(asyncpg.UniqueViolationError):  # one decision per proposal
                await self.decide(c, proposal, 'rejected')
            rejected = await self.propose(c, ['2'] * 7)
            await self.decide(c, rejected, 'rejected')
            for bad in (['1'] * 6, ['-1'] + PARS[1:]):
                with self.assertRaises(asyncpg.CheckViolationError):
                    await self.propose(c, bad)
            with self.assertRaises(asyncpg.CheckViolationError):  # zero-based: no plan could ever match it
                await c.execute('''INSERT INTO prep_inventory.par_proposals(store_id,product_id,base_planning_version_id,week_of,daily_pars,
                    method,basis,proposed_by,request_key,request_fingerprint) VALUES('berts',$1,$2,'2026-11-30','[0:6]={1,2,3,4,5,6,7}'::numeric[],
                    'forecast-toast-scaled','{}'::jsonb,'synthetic-forecast',$3,$4)''', UUID(self.base['product_id']), UUID(self.base['id']), uuid4(), b'\x00' * 32)
            with self.assertRaisesRegex(asyncpg.PostgresError, 'immutable|append|change'):
                await c.execute('UPDATE prep_inventory.par_proposals SET method=$1 WHERE id=$2', 'edited', proposal)

    async def test_an_issue_keeps_the_words_said_and_its_status_is_a_new_row(self):
        async with self.pool.acquire() as c:
            issue = await c.fetchval('''INSERT INTO prep_inventory.agent_issues(store_id,business_date,role,source,category,severity,product_id,
                summary,said,reported_by,request_key,request_fingerprint) VALUES('berts','2026-12-01','km','chat','equipment','attention',$1,
                'Slicer blade dull','the slicer is tearing the ham again','synthetic-km',$2,$3) RETURNING id''', UUID(self.base['product_id']), uuid4(), b'\x00' * 32)
            await c.execute('''INSERT INTO prep_inventory.agent_issue_updates(issue_id,status,note,actor,request_key,request_fingerprint)
                VALUES($1,'resolved','Blade sharpened','synthetic-bpm',$2,$3)''', issue, uuid4(), b'\x00' * 32)
            with self.assertRaisesRegex(asyncpg.PostgresError, 'immutable|append|change'):
                await c.execute('DELETE FROM prep_inventory.agent_issues WHERE id=$1', issue)
            with self.assertRaises(asyncpg.CheckViolationError):
                await c.execute('''INSERT INTO prep_inventory.agent_issues(store_id,business_date,role,source,category,severity,summary,reported_by,
                    request_key,request_fingerprint) VALUES('berts','2026-12-01','km','chat','gossip','info','x','synthetic-km',$1,$2)''', uuid4(), b'\x00' * 32)
