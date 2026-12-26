"""Issue 217: the structure comparison sees small changes, and the 14 planned updates go in after the lockdown.
Disposable databases and invented logins only."""
import os
import re
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import asyncpg

import deployment_readiness as readiness
from test_s1_observation_pg import local_control

ROOT = Path(__file__).resolve().parents[2]
FOLDER = ROOT / 'supabase/pending/staging-changes'
API_ROLES = ('anon', 'authenticated', 'service_role')


def updates():
    """The 14 names, read from the README so the list and the test can't drift apart."""
    text = (FOLDER / 'README.md').read_text(encoding='utf-8').split('## The order for production')[1].split('\n## ')[0]
    return re.findall(r'^   \d+\. `(\w+)`$', text, re.M)


def read(path):
    return path.read_text(encoding='utf-8-sig')


@unittest.skipUnless(os.getenv('NATIVE_PURCHASE_TEST_DSN'), 'Disposable PostgreSQL required')
class StagingChangesDatabaseTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        # This fixture makes databases and logins, so it checks the address itself, before any connection.
        control = local_control(os.environ.get('NATIVE_PURCHASE_TEST_DSN'))
        self.admin = await asyncpg.connect(control.geturl())
        self.name, self.roles, self.conn = 'staging_changes_' + uuid4().hex[:12], [], None
        await self.admin.execute(f'CREATE DATABASE {self.name}')
        self.conn = await asyncpg.connect(control._replace(path='/' + self.name).geturl())

    async def asyncTearDown(self):
        if self.conn:
            await self.conn.close()
        await self.admin.execute(f'DROP DATABASE IF EXISTS {self.name} WITH (FORCE)')
        for role in self.roles:
            await self.admin.execute(f'DROP ROLE {role}')
        await self.admin.close()

    async def role(self, name):
        if not await self.admin.fetchval('SELECT 1 FROM pg_roles WHERE rolname = $1', name):
            await self.admin.execute(f'CREATE ROLE {name} NOLOGIN')
            self.roles.append(name)

    async def structure(self):
        rows = await self.conn.fetch(read(FOLDER / 'compare_structure.sql'))
        self.assertEqual(len({(r['kind'], r['name']) for r in rows}), len(rows))  # every line names one object
        return {(r['kind'], r['name']): r['detail'] for r in rows}

    async def changed(self, sql, before):
        await self.conn.execute(sql)
        after = await self.structure()
        return {key for key in before.keys() | after.keys() if before.get(key) != after.get(key)}, after

    async def test_the_comparison_sees_small_changes_and_ignores_only_line_endings(self):
        await self.conn.execute("""
            CREATE SCHEMA operations;
            CREATE SEQUENCE operations.numbers;
            CREATE TABLE operations.notes (id int, note text DEFAULT 'A B', CONSTRAINT kind CHECK (note <> 'A B'));
            CREATE VIEW operations.shown AS SELECT id FROM operations.notes WHERE note = 'A B';
            CREATE FUNCTION operations.words(a text) RETURNS text LANGUAGE sql AS $$ SELECT 'A B'
              || a $$;""")
        state = await self.structure()
        words, shown = ('function', 'operations.words(a text)'), 'operations.shown'
        body = "CREATE OR REPLACE FUNCTION operations.words(a text) RETURNS text LANGUAGE sql {} AS $$ SELECT 'A{}B'{}  || a $$"
        difference, state = await self.changed(body.format('', ' ', '\r\n            '), state)
        self.assertEqual(difference, set())  # the same text with Windows line endings
        for sql, expected in (
                (body.format('', '  ', '\n            '), {words}),  # one more space inside a quoted value
                (body.format('', '\r', '\n            '), {words}),  # a lone CR in the quoted value is not a line ending
                (body.format('', '  ', '\n            '), {words}),
                (body.format('STRICT', '  ', '\n            '), {words}),
                ("DROP FUNCTION operations.words(text); CREATE FUNCTION operations.words(a text) RETURNS varchar LANGUAGE sql STRICT "
                 "AS $$ SELECT 'A  B'\n              || a $$", {words}),  # the return type
                ('ALTER FUNCTION operations.words(text) SET search_path = pg_catalog', {words}),
                ('ALTER SEQUENCE operations.numbers INCREMENT 5', {('sequence', 'operations.numbers')}),
                ("ALTER TABLE operations.notes ALTER note SET DEFAULT 'A  B'", {('column', 'operations.notes.note')}),
                ("ALTER TABLE operations.notes DROP CONSTRAINT kind, ADD CONSTRAINT kind CHECK (note <> 'A  B')",
                 {('constraint', 'operations.notes.kind')}),
                ("CREATE OR REPLACE VIEW operations.shown AS SELECT id FROM operations.notes WHERE note = 'A  B'", {('view', shown)}),
                ('ALTER VIEW operations.shown SET (security_invoker = true)', {('relation', shown)}),
                ('ALTER TABLE operations.notes ENABLE ROW LEVEL SECURITY', {('relation', 'operations.notes')})):
            with self.subTest(sql=sql):
                difference, state = await self.changed(sql, state)
                self.assertEqual(difference, expected)

    async def test_the_fourteen_go_in_after_the_lockdown_and_leave_the_app_login_as_it_was(self):
        for name in API_ROLES:
            await self.role(name)
        login = 'jaymax_build_inventory_0123456789ab'
        await self.role(login)
        await self.conn.execute('CREATE SCHEMA extensions')
        await self.conn.execute(read(ROOT / 'supabase/schema.sql'))
        names = updates()
        self.assertEqual(len(names), 14)
        start = readiness.MIGRATIONS.index('20261203_bulk_run_days_tue_fri.sql')
        planned = [name for name in names if name + '.sql' in readiness.MIGRATIONS]
        self.assertEqual([n + '.sql' for n in planned], list(readiness.MIGRATIONS[start:start + len(planned)]))
        for name in readiness.MIGRATIONS[:start] + ('20261025_manager_handoff_notes.sql', '20261029_salad_manager_notes.sql',
                                                    '20261113_menu_portions.sql'):
            await self.conn.execute(read(ROOT / 'migrations' / name))
        await self.conn.execute(f"""
            GRANT USAGE ON SCHEMA public, prep_inventory TO {login};
            GRANT SELECT ON public.items TO {login};
            GRANT SELECT, INSERT ON prep_inventory.products TO {login};
            CREATE POLICY runtime_candidate_select ON public.items FOR SELECT TO {login} USING (true)""")
        rules = "SELECT schemaname, tablename, policyname, cmd, qual, with_check FROM pg_policies WHERE $1 = ANY(roles) ORDER BY 1, 2, 3"
        rights = """SELECT c.oid::regclass::text, p FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace,
            unnest(ARRAY['select','insert','update','delete']) p WHERE n.nspname IN ('public','prep_inventory','purchasing','actual_inventory','operations')
            AND c.relkind IN ('r','v') AND has_table_privilege($1, c.oid, p) ORDER BY 1, 2"""
        rights_before = await self.conn.fetch(rights, login)
        for path in ('migrations/20261203_public_api_lockdown.sql', 'supabase/pending/20261210_02_enable_rls_private_schemas.sql',
                     'supabase/pending/20261210_03_pin_function_search_path.sql'):
            await self.conn.execute(read(ROOT / path))
        rules_locked = await self.conn.fetch(rules, login)
        self.assertEqual([tuple(r)[:4] for r in rules_locked], [('prep_inventory', 'products', 'runtime_candidate_insert', 'INSERT'),
            ('prep_inventory', 'products', 'runtime_candidate_select', 'SELECT'), ('public', 'items', 'runtime_candidate_select', 'SELECT')])
        for name in names:
            with self.subTest(update=name):
                await self.conn.execute(read(ROOT / 'migrations' / (name + '.sql')))
        self.assertEqual(await self.conn.fetch(rules, login), rules_locked)
        self.assertEqual(await self.conn.fetch(rights, login), rights_before)
        # Neither draft adds anything beyond the 14: the setting, and a check the combined one already makes.
        before = await self.structure()
        difference, state = await self.changed(read(next(FOLDER.glob('*_count_guards_keep_search_path.sql'))), before)
        self.assertEqual({key[0] for key in difference}, {'function'})
        self.assertEqual({key[1].split('(')[0] for key in difference},
                         {'prep_inventory.check_zone_total', 'prep_inventory.guard_day_version', 'prep_inventory.guard_bulk_request'})
        difference, _ = await self.changed(read(next(FOLDER.glob('*_par_proposals_one_based_same_unit.sql'))), state)
        self.assertEqual(difference, {('constraint', 'prep_inventory.par_proposals.par_proposals_one_based'),
                                      ('function', 'prep_inventory.guard_par_proposal_decision()')})  # comments only


class StagingChangesSafetyTests(unittest.IsolatedAsyncioTestCase):
    async def test_any_other_address_is_refused_before_a_connection_opens(self):
        good = 'postgresql://purchase_implementation_test@127.0.0.1:5432/native_purchase_test_control'
        for dsn in ('', good.replace('127.0.0.1', 'db.invalid'), good.replace('native_purchase_test_control', 'postgres'),
                    good.replace('purchase_implementation_test', 'postgres'), good.replace(':5432', ''), good + '?host=db.invalid'):
            with self.subTest(dsn=dsn), patch.dict(os.environ, NATIVE_PURCHASE_TEST_DSN=dsn), \
                    patch.object(asyncpg, 'connect', AsyncMock()) as connect:
                with self.assertRaises(ValueError):
                    await StagingChangesDatabaseTests('asyncSetUp').asyncSetUp()
                connect.assert_not_called()


if __name__ == '__main__':
    unittest.main()
