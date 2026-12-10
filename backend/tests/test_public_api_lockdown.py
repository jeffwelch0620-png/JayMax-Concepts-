"""Public API lockdown (2026-12-03): Supabase's anon/authenticated roles get no rights in `public`."""
import os
import unittest
from pathlib import Path

import asyncpg

MIGRATION = Path(__file__).resolve().parents[2] / 'migrations/20261203_public_api_lockdown.sql'
API_ROLES = ('anon', 'authenticated')
RIGHTS = """
SELECT r.rolname,
       bool_or(has_table_privilege(r.rolname, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'))
         FILTER (WHERE c.relkind IN ('r','v','p')) AS tables,
       bool_or(has_sequence_privilege(r.rolname, c.oid, 'USAGE,SELECT,UPDATE')) FILTER (WHERE c.relkind = 'S') AS sequences
FROM pg_roles r CROSS JOIN pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE r.rolname = ANY($1::text[]) AND n.nspname = 'public' AND c.relname LIKE 'lockdown_probe%'
GROUP BY r.rolname ORDER BY r.rolname"""


@unittest.skipUnless(os.getenv('NATIVE_PURCHASE_TEST_DSN'), 'Disposable PostgreSQL required')
class PublicApiLockdownTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.c = await asyncpg.connect(os.environ['NATIVE_PURCHASE_TEST_DSN'])
        self.made = []
        for role in API_ROLES:  # Supabase's roles; a plain test cluster has none
            if not await self.c.fetchval('SELECT 1 FROM pg_roles WHERE rolname = $1', role):
                await self.c.execute(f'CREATE ROLE {role} NOLOGIN')
                self.made.append(role)
        await self.c.execute("""
            CREATE TABLE public.lockdown_probe (id bigserial PRIMARY KEY, pin text);
            CREATE FUNCTION public.lockdown_probe_fn() RETURNS int LANGUAGE sql AS 'SELECT 1';
            GRANT ALL ON public.lockdown_probe, public.lockdown_probe_id_seq TO anon, authenticated;
            GRANT EXECUTE ON FUNCTION public.lockdown_probe_fn() TO anon, authenticated;
            ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated;
            ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated;
            ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated;""")

    async def asyncTearDown(self):
        await self.c.execute("""
            DROP TABLE IF EXISTS public.lockdown_probe, public.lockdown_probe_later;
            DROP FUNCTION IF EXISTS public.lockdown_probe_fn()""")
        for role in API_ROLES:
            if await self.c.fetchval('SELECT 1 FROM pg_roles WHERE rolname = $1', role):
                await self.c.execute(f'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM {role}; '
                                     f'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM {role}; '
                                     f'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM {role}')
        for role in self.made:
            await self.c.execute(f'DROP OWNED BY {role}; DROP ROLE {role}')
        await self.c.close()

    async def explicit_function_grants(self):
        acl = await self.c.fetchval("SELECT proacl::text FROM pg_proc WHERE proname = 'lockdown_probe_fn'")
        return [role for role in API_ROLES if f'{role}=' in (acl or '')]

    async def test_api_roles_lose_existing_rights_and_new_objects_get_none(self):
        before = await self.c.fetch(RIGHTS, list(API_ROLES))
        self.assertEqual([(r['tables'], r['sequences']) for r in before], [(True, True)] * 2)
        self.assertEqual(await self.explicit_function_grants(), list(API_ROLES))
        await self.c.execute(MIGRATION.read_text(encoding='utf-8'))
        await self.c.execute('CREATE TABLE public.lockdown_probe_later (id bigserial PRIMARY KEY)')
        after = await self.c.fetch(RIGHTS, list(API_ROLES))
        self.assertEqual([(r['tables'], r['sequences']) for r in after], [(False, False)] * 2)
        self.assertEqual(await self.explicit_function_grants(), [])
        # Running it again changes nothing and doesn't fail.
        await self.c.execute(MIGRATION.read_text(encoding='utf-8'))
        self.assertEqual([(r['tables'], r['sequences']) for r in await self.c.fetch(RIGHTS, list(API_ROLES))], [(False, False)] * 2)

    async def test_the_owner_keeps_its_rights(self):
        await self.c.execute(MIGRATION.read_text(encoding='utf-8'))
        await self.c.execute("INSERT INTO public.lockdown_probe (pin) VALUES ('0000')")
        self.assertEqual(await self.c.fetchval('SELECT count(*) FROM public.lockdown_probe'), 1)
        self.assertEqual(await self.c.fetchval('SELECT public.lockdown_probe_fn()'), 1)


if __name__ == '__main__':
    unittest.main()
