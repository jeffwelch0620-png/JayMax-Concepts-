"""Hosted-readiness probes run only against invented, disposable PostgreSQL."""
import os
import unittest
from uuid import uuid4
from unittest.mock import AsyncMock, patch
from types import SimpleNamespace
from pathlib import Path
import asyncpg
import deployment_readiness as readiness
import native_backup as backup
import test_native_backup as fixtures


async def individual_object_presence(conn,entries):
    """Independent oracle: original per-object SQL, used only by tests."""
    result={kind:set() for kind in ('tables','functions','triggers','indexes')}
    for entry in entries:
        for table in entry['tables']:
            if await conn.fetchval('SELECT to_regclass($1) IS NOT NULL',table):result['tables'].add(table)
        for name in entry['functions']:
            schema,fn=name.split('.')
            if await conn.fetchval('SELECT EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=$1 AND p.proname=$2)',schema,fn):result['functions'].add(name)
        for name,table in entry['triggers']:
            if await conn.fetchval('SELECT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid=to_regclass($1) AND tgname=$2)',table,name):result['triggers'].add((name,table))
        for name,table in entry['indexes']:
            if await conn.fetchval('SELECT EXISTS(SELECT 1 FROM pg_index WHERE indexrelid=to_regclass($1) AND indrelid=to_regclass($2))',table.split('.')[0]+'.'+name,table):result['indexes'].add((name,table))
    return result


class ReadinessBatchTests(unittest.IsolatedAsyncioTestCase):
    async def test_empty_and_large_duplicate_inputs_have_four_bounded_calls(self):
        entry={'tables':['public.test_only'], 'functions':['public.test_only_fn'],
            'triggers':[('test_only_trigger','public.test_only')],
            'indexes':[('test_only_index','public.test_only')]}
        for entries in ([],[entry]*1000):
            with self.subTest(empty=not entries):
                conn=SimpleNamespace(fetch=AsyncMock(return_value=[]))
                result=await readiness.migration_object_presence(conn,entries)
                self.assertEqual(result,{k:set() for k in entry})
                self.assertEqual(conn.fetch.await_count,4)
                self.assertTrue(all(len(arg)<=1 for call in conn.fetch.await_args_list for arg in call.args[1:]))

    async def test_fresh_inspections_do_not_reuse_previous_presence(self):
        conn=SimpleNamespace(fetch=AsyncMock(side_effect=[
            [{'name':'public.test_only'}],[],[],[],[],[],[],[]]))
        entries=[{'tables':['public.test_only'],'functions':[],'triggers':[],'indexes':[]}]
        self.assertEqual((await readiness.migration_object_presence(conn,entries))['tables'],{'public.test_only'})
        self.assertEqual((await readiness.migration_object_presence(conn,entries))['tables'],set())
        self.assertEqual(conn.fetch.await_count,8)

    async def test_query_failures_are_not_treated_as_missing_or_success(self):
        conn=SimpleNamespace(fetch=AsyncMock(side_effect=ConnectionError('TEST ONLY refused')))
        with self.assertRaises(ConnectionError):await readiness.migration_object_presence(conn,[])
        self.assertEqual(conn.fetch.await_count,1)


class ReadinessConfigurationTests(unittest.TestCase):
    def test_invalid_connection_is_held_without_echoing_connection_material(self):
        for dsn in ('','postgresql://owner:[YOUR-PASSWORD]@your-host/postgres','postgresql://owner:private-password@[bad-address]/db','postgresql://owner:private-password@host:bad/db'):
            self.assertFalse(readiness.connection_configured(dsn))
        self.assertTrue(readiness.connection_configured('postgresql://owner:private-password@host:5432/postgres'))
    def config(self,enabled=False):
        backend={'USE_PG':'true','DATABASE_URL':'postgresql://hidden:private-password@example.invalid/postgres'}
        frontend={'REACT_APP_USE_PG':'true'}
        for name,(browser,_) in readiness.FEATURES.items():
            backend[name+'_ENABLED']='true' if enabled else 'false'
            frontend['REACT_APP_'+browser]='true' if enabled else 'false'
        return backend,frontend

    def test_pg_modes_must_be_explicit_and_match_without_secret_output(self):
        backend,frontend=self.config()
        self.assertEqual(readiness.configuration(backend,frontend)['status'],'passed')
        self.assertTrue(readiness.configuration(backend,frontend)['allNativeFeaturesHeld'])
        for data,key in [(backend,'USE_PG'),(frontend,'REACT_APP_USE_PG')]:
            old=data.pop(key);self.assertEqual(readiness.configuration(backend,frontend)['status'],'held');data[key]=old
        backend['USE_PG']='false'
        report=readiness.configuration(backend,frontend)
        self.assertEqual(report['status'],'held');self.assertNotIn('private-password',str(report))

    def test_pair_mismatch_invalid_boolean_and_missing_prerequisite_are_held(self):
        backend,frontend=self.config(True)
        self.assertEqual(readiness.configuration(backend,frontend)['status'],'passed')
        backend['PREP_EXECUTION_ENABLED']='false';frontend['REACT_APP_PREP_EXECUTION']='false'
        self.assertIn('Requires PREP_EXECUTION',str(readiness.configuration(backend,frontend)['problems']))
        backend,frontend=self.config();frontend['REACT_APP_PREP_BATCHES']='true'
        self.assertIn('flags differ',str(readiness.configuration(backend,frontend)['problems']))
        backend['PREP_BATCHES_ENABLED']='yes';self.assertIn('explicit true/false',str(readiness.configuration(backend,frontend)['problems']))
        backend['PREP_BATCHES_ENABLED']=' true ';self.assertIn('explicit true/false',str(readiness.configuration(backend,frontend)['problems']))

    def test_dough_bots_switches_come_as_a_pair_and_its_file_is_never_a_native_install(self):
        backend,frontend=self.config();extra=lambda b,f:readiness.configuration({**backend,**b},{**frontend,**f})
        on=({'DOUGH_BOT_ENABLED':'true'},{'REACT_APP_DOUGH_BOT':'true'})
        self.assertEqual(readiness.configuration(backend,frontend)['extensions'],[{'feature':'DOUGH_BOT','backend':False,'frontend':False,'migration':'20261226_dough_bot.sql'}])
        for b,f in ((on[0],{}),({},on[1])):
            held=extra(b,f);self.assertEqual(held['status'],'held');self.assertEqual([p['key'] for p in held['problems']],['DOUGH_BOT'])
        both=extra(*on);self.assertEqual(both['status'],'passed');self.assertTrue(both['allNativeFeaturesHeld'])
        for name,(_,file) in readiness.EXTENSIONS.items():self.assertNotIn(file,readiness.MIGRATIONS,name)
        entry,=readiness.migration_entries(['20261226_dough_bot.sql'])
        self.assertEqual((len(entry['tables']),len(entry['triggers'])),(2,4))

    def test_plan_covers_native_files_once_and_excludes_already_applied_recurring_file(self):
        expected={p.name for p in (readiness.ROOT/'migrations').glob('*.sql')} - {'20261226_dough_bot.sql','20260930_recurring_prep_items.sql','20261025_manager_handoff_notes.sql','20261029_salad_manager_notes.sql',
            '20261111_prep_task_handoffs.sql','20261113_menu_portions.sql','20261119_auditor_position.sql','20261221_staff_roster_roles.sql',
            '20261203_agent_issues_par_proposals.sql','20261203_public_api_lockdown.sql','20261222_waste_reports.sql'}
        plan=readiness.migration_plan();self.assertEqual({e['file'] for e in plan['migrations']},expected)
        self.assertEqual(len(readiness.MIGRATIONS),len(expected));self.assertEqual(len(set(readiness.MIGRATIONS)),len(expected))
        self.assertEqual(readiness.MIGRATIONS[-1],'20261225_usf_pickup_invoice_posting.sql')
        self.assertEqual(readiness.MIGRATIONS[-2],'20261224_made_not_received.sql')
        self.assertEqual(readiness.MIGRATIONS[-3],'20261224_usf_unlisted_store_cost.sql')
        self.assertEqual(readiness.MIGRATIONS[-4],'20261224_bulk_sheet_entries.sql')
        self.assertEqual(readiness.MIGRATIONS[-5],'20261223_count_missed_items.sql')
        self.assertEqual(readiness.MIGRATIONS[-6],'20261222_maker_copies_uncounted.sql')
        self.assertEqual(readiness.MIGRATIONS[-7],'20261221_count_flows.sql')
        self.assertEqual(readiness.MIGRATIONS[-8],'20261221_count_zone_units.sql')
        self.assertEqual(readiness.MIGRATIONS[-9],'20261203_bulk_run_days_tue_fri.sql')
        self.assertEqual(readiness.MIGRATIONS[-10],'20261105_bulk_quick_counts.sql')
        self.assertEqual(readiness.MIGRATIONS[-11],'20261105_bulk_daily_pars.sql')
        self.assertEqual(readiness.MIGRATIONS[-12],'20261104_bulk_run_days.sql')
        self.assertEqual(readiness.MIGRATIONS[-13],'20261102_order_schedule_changes.sql')
        self.assertEqual(readiness.MIGRATIONS[-14],'20261102_order_calendar.sql')
        self.assertEqual(readiness.MIGRATIONS[-15],'20261101_staff_verified_production.sql')
        self.assertEqual(readiness.MIGRATIONS[-16],'20261101_staff_shortages.sql')
        self.assertEqual(readiness.MIGRATIONS[-17],'20261101_staff_personal_login.sql')
        self.assertEqual(readiness.MIGRATIONS[-18],'20261031_stations.sql')
        self.assertEqual(readiness.MIGRATIONS[-19],'20261031_login_positions.sql')
        self.assertEqual(readiness.MIGRATIONS[-20],'20261031_store_transfers.sql')
        self.assertEqual(readiness.MIGRATIONS[-21],'20261030_bulk_release_coverage.sql')
        self.assertEqual(readiness.MIGRATIONS[-22],'20261030_bulk_supply.sql')
        self.assertEqual(readiness.MIGRATIONS[-23],'20261029_prep_batch_rounding.sql')
        self.assertEqual(readiness.MIGRATIONS[-24],'20261029_prep_count_zones.sql')
        self.assertEqual(readiness.MIGRATIONS[-25],'20261029_count_walk_order.sql')
        self.assertEqual(readiness.MIGRATIONS[-26],'20261029_salad_prep_track.sql')
        self.assertEqual(readiness.MIGRATIONS[-27],'20261018_reviewed_inventory_pars.sql')
        self.assertEqual(readiness.MIGRATIONS[-28],'20261013_purchase_source_lookup_index.sql')
        self.assertEqual(readiness.MIGRATIONS[-29],'20261007_native_private_access.sql')
        self.assertEqual(len(readiness.ORIGINAL_NATIVE_MIGRATIONS),29)
        self.assertEqual(len(readiness.RUNTIME_CANDIDATE_MIGRATIONS),30)
        self.assertNotIn('20261018_reviewed_inventory_pars.sql',readiness.RUNTIME_CANDIDATE_MIGRATIONS)
        for e in plan['migrations']:
            self.assertRegex(e['sha256'],r'^[a-f0-9]{64}$')
            for name,table in e['triggers']:self.assertNotIn('%',table)

    def test_required_index_refuses_unusable_or_different_definition(self):
        expected=next(iter(readiness.INDEX_CONTRACTS.values()))
        self.assertEqual(readiness.index_mismatches(expected,expected),[])
        for field,changed in [('valid',False),('ready',False),('live',False),
            ('columns',list(reversed(expected['columns']))),('key_count',1),('column_count',3),
            ('is_unique',True),('is_partial',True),('has_expressions',True),
            ('method','hash'),('options',[1,0]),('opclasses',['other.uuid_ops']*2),
            ('collations',[1,0]),('table','public.store_state')]:
            with self.subTest(field=field):
                self.assertEqual(readiness.index_mismatches(expected|{field:changed},expected),[field])


@unittest.skipUnless(os.getenv('NATIVE_PURCHASE_TEST_DSN'),'Disposable PostgreSQL required')
class DeploymentReadinessTests(fixtures.NativeBackupTests):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        # Existing legacy prep is carried through cutover; native guards reject later writes.
        await self.seed_excluded_prep()
        self.client_role='native_purchase_test_client_'+uuid4().hex
        self.group_role='native_purchase_test_group_'+uuid4().hex
        self.migrations=[e for e in readiness.MIGRATIONS if e not in (
            '20261004_native_purchase_import.sql','20261004_actual_inventory_counts.sql','20261004_actual_inventory_corrections.sql',
            '20261004_actual_inventory_scope_bridges.sql','20261004_posted_invoice_corrections.sql','20261007_native_private_access.sql')]
        await self.admin.execute('CREATE ROLE "'+self.client_role+'" NOLOGIN')
        await self.admin.execute('CREATE ROLE "'+self.group_role+'" NOLOGIN')
        await self.admin.execute('GRANT "'+self.group_role+'" TO "'+self.client_role+'"')
        async with self.pool.acquire() as conn:
            for name in self.migrations:await conn.execute((readiness.ROOT/'migrations'/name).read_text())
            with self.assertRaises(asyncpg.RaiseError):
                await conn.execute("INSERT INTO public.prep_logs(store_id,kind,name,produced,total_cost) VALUES('berts','batch','Rejected late legacy prep',1,1)")
            await conn.execute("INSERT INTO store_state(store_id,revision) VALUES('berts',0),('rudds',0) ON CONFLICT DO NOTHING")

    async def asyncTearDown(self):
        await super().asyncTearDown()
        admin=await asyncpg.connect(os.environ['NATIVE_PURCHASE_TEST_DSN'])
        try:
            await admin.execute('DROP ROLE "'+self.client_role+'"')
            await admin.execute('DROP ROLE "'+self.group_role+'"')
        finally:await admin.close()

    async def probe(self):
        async with self.pool.acquire() as conn:return await readiness.inspect(conn,(self.client_role,),('berts','rudds'))

    async def test_readiness_detects_function_exposure_then_hardens_full_chain_and_restores(self):
        # RLS alone never proves that PUBLIC cannot execute security-definer RPCs.
        initial=await self.probe()
        self.assertEqual(initial['status'],'held')
        self.assertTrue(any(i['kind']=='client_function_execute' and i['object'].startswith('public.jmax_toast') for i in initial['issues']))
        async with self.pool.acquire() as conn:
            await conn.execute((readiness.ROOT/'migrations/20261007_native_private_access.sql').read_text())
        report=await self.probe();self.assertEqual(report['status'],'passed',report['issues'])
        self.assertTrue(report['readOnly']);self.assertFalse(report['operationalReleaseApproved'])
        self.assertEqual(len(report['migrations']),57)
        # The inspector itself cannot write, and captures no operational row data.
        async with self.pool.acquire() as conn:
            before=await conn.fetchval('SELECT count(*) FROM purchasing.posting_batches')
        self.assertEqual(await self.probe(),report)
        async with self.pool.acquire() as conn:self.assertEqual(await conn.fetchval('SELECT count(*) FROM purchasing.posting_batches'),before)
        await backup.create_backup(self.source,fixtures.PG_DUMP,self.directory)
        target=await self.target();proof=await backup.verify_restore(target,self.directory)
        self.assertEqual(proof['status'],'verified')
        restored=await asyncpg.connect(target)
        try:self.assertEqual(await readiness.inspect(restored,(self.client_role,),('berts','rudds')),report)
        finally:await restored.close()

    async def test_readiness_holds_missing_or_wrong_source_lookup_index(self):
        async with self.pool.acquire() as conn:
            await conn.execute((readiness.ROOT/'migrations/20261007_native_private_access.sql').read_text())
            self.assertEqual((await self.probe())['status'],'passed')
            tx=conn.transaction(isolation='repeatable_read');await tx.start()
            try:
                await conn.execute('DROP TABLE purchasing.inventory_par_versions')
                current=await readiness.inspect(conn,(self.client_role,))
                self.assertEqual(current['status'],'held')
                self.assertTrue(any(i.get('file')=='20261018_reviewed_inventory_pars.sql' for i in current['issues']))
                historical=await readiness.inspect(conn,(self.client_role,),migration_baseline='source_index_v1')
                self.assertEqual(historical['status'],'passed',historical['issues'])
                self.assertEqual(len(historical['migrations']),30)
                self.assertEqual(historical['migrationBaseline'],'source_index_v1')
            finally:await tx.rollback()
            await conn.execute('DROP INDEX purchasing.document_source_rows_version_run_idx')
            report=await self.probe()
            self.assertTrue(any(i['kind']=='index_contract' and i['reason']=='missing' for i in report['issues']))
            entry=next(e for e in report['migrations'] if e['file']=='20261013_purchase_source_lookup_index.sql')
            self.assertEqual(entry['status'],'missing_or_partial')
            await conn.execute('CREATE INDEX document_source_rows_version_run_idx ON purchasing.document_source_rows(parse_run_id,document_version_id)')
            report=await self.probe()
            self.assertTrue(any(i['kind']=='index_contract' and 'columns' in i.get('fields',[]) for i in report['issues']))
            await conn.execute('DROP INDEX purchasing.document_source_rows_version_run_idx')
            await conn.execute((readiness.ROOT/'migrations/20261013_purchase_source_lookup_index.sql').read_text())
            self.assertEqual((await self.probe())['status'],'passed')

    async def test_readiness_requires_dough_bots_tables_only_once_it_is_switched_on(self):
        async with self.pool.acquire() as conn:
            await conn.execute((readiness.ROOT/'migrations/20261007_native_private_access.sql').read_text())
            look=lambda *on:readiness.inspect(conn,(self.client_role,),('berts','rudds'),extensions=on)
            off=await look();self.assertEqual(off['status'],'passed',off['issues'])
            self.assertEqual([(e['switchedOn'],e['status']) for e in off['extensions']],[(False,'missing_or_partial')])
            held=await look('DOUGH_BOT');self.assertEqual(held['status'],'held')
            self.assertEqual([(i['kind'],i['feature'],len(i['missingObjects'])) for i in held['issues']],[('extension_schema','DOUGH_BOT',6)])
            await conn.execute((readiness.ROOT/'migrations/20261226_dough_bot.sql').read_text())
            ready=await look('DOUGH_BOT');self.assertEqual(ready['status'],'passed',ready['issues'])
            await conn.execute('DROP TRIGGER no_truncate ON prep_inventory.dough_counts')
            part=await look('DOUGH_BOT');self.assertEqual([i['missingObjects'] for i in part['issues']],[['prep_inventory.dough_counts:no_truncate']])
            with self.assertRaises(ValueError):await look('ANYTHING')

    async def test_readiness_catches_inherited_access_missing_roles_disabled_guards_and_later_ddl(self):
        async with self.pool.acquire() as conn:
            await conn.execute((readiness.ROOT/'migrations/20261007_native_private_access.sql').read_text())
            await conn.execute('GRANT USAGE ON SCHEMA purchasing TO "'+self.group_role+'"')
            await conn.execute('GRANT SELECT ON purchasing.posting_batches TO "'+self.group_role+'"')
            await conn.execute('ALTER TABLE prep_inventory.batch_events DISABLE TRIGGER staff_batch_acceptance_seal')
        report=await self.probe();self.assertEqual(report['status'],'held')
        self.assertTrue({'client_private_schema_access','client_private_object_access','disabled_trigger'}<={i['kind'] for i in report['issues']})
        async with self.pool.acquire() as conn:
            await conn.execute('REVOKE USAGE ON SCHEMA purchasing FROM "'+self.group_role+'"')
            await conn.execute('REVOKE SELECT ON purchasing.posting_batches FROM "'+self.group_role+'"')
            await conn.execute('ALTER TABLE prep_inventory.batch_events ENABLE TRIGGER staff_batch_acceptance_seal')
            await conn.execute('CREATE FUNCTION purchasing.invented_late_function() RETURNS integer LANGUAGE sql AS $$ SELECT 1 $$')
        report=await self.probe()
        self.assertTrue(any(i.get('object')=='purchasing.invented_late_function' for i in report['issues']))
        async with self.pool.acquire() as conn:
            await conn.execute((readiness.ROOT/'migrations/20261007_native_private_access.sql').read_text())
            await conn.execute('DROP FUNCTION purchasing.invented_late_function()')
            report=await readiness.inspect(conn,('missing_readiness_client',),('berts','rudds'))
        self.assertTrue(any(i['kind']=='client_role_not_checked' for i in report['issues']))
        with patch.dict(readiness.COLUMN_MARKERS,{'public.store_items':('invented_missing_column',)}):
            report=await self.probe()
        self.assertTrue(any(i['kind']=='partial_schema_column' for i in report['issues']))

    async def test_reconciled_waste_helper_denies_clients_and_nonowner_backend_is_held(self):
        async with self.pool.acquire() as conn:
            await conn.execute((readiness.ROOT/'migrations/20261007_native_private_access.sql').read_text())
            function='prep_inventory.can_reverse_container_waste(uuid,uuid)'
            self.assertFalse(await conn.fetchval('SELECT prosecdef FROM pg_proc WHERE oid=to_regprocedure($1)',function))
            self.assertFalse(await conn.fetchval("SELECT has_function_privilege($1,$2,'EXECUTE')",self.client_role,function))
            self.assertEqual((await self.probe())['status'],'passed')
            # USAGE alone cannot expose tables or an invoker function. Each failing
            # client statement runs in its own rolled-back local transaction.
            for sql,args in [('SELECT count(*) FROM prep_inventory.container_commands',()),
                             ('SELECT prep_inventory.can_reverse_container_waste($1,$2)',(uuid4(),uuid4()))]:
                with self.assertRaises(asyncpg.InsufficientPrivilegeError):
                    async with conn.transaction():
                        await conn.execute('GRANT USAGE ON SCHEMA prep_inventory TO "'+self.client_role+'"')
                        await conn.execute('SET LOCAL ROLE "'+self.client_role+'"')
                        await conn.fetchval(sql,*args)
            # The inspector must not mistake schema visibility for a usable
            # ordinary backend role. This is a hold check, not a grants design.
            for schema in readiness.PRIVATE:
                await conn.execute('GRANT USAGE ON SCHEMA '+schema+' TO "'+self.group_role+'"')
            try:
                await conn.execute('SET ROLE "'+self.group_role+'"')
                report=await readiness.inspect(conn,(),())
                self.assertEqual(report['status'],'held')
                self.assertTrue(any(i['kind']=='backend_owner_access_not_proven' for i in report['issues']))
            finally:
                await conn.execute('RESET ROLE')
                for schema in readiness.PRIVATE:
                    await conn.execute('REVOKE USAGE ON SCHEMA '+schema+' FROM "'+self.group_role+'"')
            self.assertEqual((await self.probe())['status'],'passed')
