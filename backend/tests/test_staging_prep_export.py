"""Nightly staging prep export (Jeff 2026-12-21): guards, file checks and a disposable round trip.
All data here is invented."""
import json
import os
import tempfile
import unittest
import unittest.mock
from pathlib import Path
from uuid import uuid4

import staging_prep_export as export

REF = 'abcdefghijklmnopqrst'


class ExportGuardTests(unittest.TestCase):
    def test_only_the_expected_project_or_loopback_is_accepted(self):
        export.check_target(f'postgresql://reader.{REF}:x@aws-0-us-east-1.pooler.supabase.com:5432/postgres', REF)
        export.check_target(f'postgresql://postgres:x@db.{REF}.supabase.co:5432/postgres', REF)
        export.check_target('postgresql://u:x@127.0.0.1:5432/scratch', 'loopback')
        for dsn, ref in (('postgresql://reader.zzzzzzzzzzzzzzzzzzzz:x@aws-0-us-east-1.pooler.supabase.com:5432/postgres', REF),
                         ('postgresql://postgres:x@db.zzzzzzzzzzzzzzzzzzzz.supabase.co:5432/postgres', REF),
                         (f'postgresql://reader.{REF}:x@aws-0-us-east-1.pooler.supabase.com:5432/postgres', ''),
                         (f'mysql://reader.{REF}:x@host/postgres', REF), ('', REF),
                         ('postgresql://u:x@db.example.com:5432/scratch', 'loopback')):
            with self.assertRaises(export.ExportError):
                export.check_target(dsn, ref)

    def test_refusals_never_repeat_the_url(self):
        try:
            export.check_target('postgresql://reader.zzzzzzzzzzzzzzzzzzzz:invented-pass@pooler.example.com/postgres', REF)
        except export.ExportError as error:
            self.assertNotIn('invented-pass', str(error)); self.assertNotIn('pooler', str(error))

    def test_sign_in_tables_are_never_exported(self):
        self.assertEqual(export.EXCLUDED, {'staff_member_pins', 'staff_sessions', 'staff_sign_in_events'})
        self.assertTrue(export.SECRET_COLUMN.search('pin_hash')); self.assertFalse(export.SECRET_COLUMN.search('review_hash'))

    def write(self, folder, rows):
        folder.mkdir()
        (folder / 'prep_inventory.items.jsonl').write_text(''.join(r + '\n' for r in rows), encoding='utf-8')
        manifest = dict(format=export.FORMAT, tables=[dict(schema='prep_inventory', table='items', file='prep_inventory.items.jsonl',
                                                            rows=len(rows), sha256=export.sha256(folder / 'prep_inventory.items.jsonl'), columns=[])])
        (folder / 'manifest.json').write_text(json.dumps(manifest), encoding='utf-8')
        return manifest

    def test_verify_catches_a_changed_or_short_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp) / 'night'
            self.write(folder, ['{"id": 1, "par": 2.5}', '{"id": 2, "par": 3}'])
            self.assertEqual(export.verify(folder)['tables'][0]['rows'], 2)
            (folder / 'prep_inventory.items.jsonl').write_text('{"id": 1, "par": 9}\n', encoding='utf-8')
            with self.assertRaisesRegex(export.ExportError, 'does not match'):
                export.verify(folder)
            (folder / 'manifest.json').write_text('{"format": "other"}', encoding='utf-8')
            with self.assertRaisesRegex(export.ExportError, 'Not a staging prep export'):
                export.verify(folder)

    def test_stage_sql_loads_a_scratch_schema_only(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp) / 'night'
            self.write(folder, ['{"id": 1, "note": "a $r$ b"}'])
            sql = export.stage_sql(folder, 'prep_restore_20261221')
            self.assertIn('CREATE SCHEMA "prep_restore_20261221"', sql)
            self.assertIn('"prep_restore_20261221"."prep_inventory__items"', sql)
            self.assertIn('$rr${"id": 1, "note": "a $r$ b"}$rr$::jsonb', sql)
            self.assertNotIn('INSERT INTO prep_inventory', sql); self.assertNotIn('INSERT INTO "prep_inventory"', sql)
            for bad in ('prep_inventory', 'public', 'pg_temp', 'Bad-Name', 'x; DROP'):
                with self.assertRaises(export.ExportError):
                    export.stage_sql(folder, bad)

    def test_the_nightly_file_is_encrypted_and_opens_only_with_its_key(self):
        from cryptography.fernet import Fernet
        key, other = Fernet.generate_key().decode(), Fernet.generate_key().decode()
        with tempfile.TemporaryDirectory() as tmp, unittest.mock.patch.dict(os.environ, {'NIGHT_KEY': key, 'OTHER_KEY': other, 'BAD_KEY': 'invented'}):
            folder = Path(tmp) / 'staging-prep-2026-12-21T0830Z'
            self.write(folder, ['{"id": 1, "note": "Invented ranch par"}'])
            archive = export.pack(folder, 'NIGHT_KEY')
            self.assertNotIn(b'ranch', archive.read_bytes())
            opened = export.unpack(archive, 'NIGHT_KEY', Path(tmp) / 'opened')
            self.assertEqual(opened.name, folder.name)
            self.assertEqual((opened / 'prep_inventory.items.jsonl').read_bytes(), (folder / 'prep_inventory.items.jsonl').read_bytes())
            with self.assertRaisesRegex(export.ExportError, 'Wrong key'):
                export.unpack(archive, 'OTHER_KEY', Path(tmp) / 'wrong')
            for env in ('BAD_KEY', 'MISSING_KEY'):
                with self.assertRaises(export.ExportError):
                    export.pack(folder, env)
            changed = bytearray(archive.read_bytes()); changed[-5] ^= 1
            archive.write_bytes(bytes(changed))
            with self.assertRaisesRegex(export.ExportError, 'Wrong key'):
                export.unpack(archive, 'NIGHT_KEY', Path(tmp) / 'changed')

    def test_an_archive_cannot_write_outside_its_folder(self):
        import io
        import tarfile
        from cryptography.fernet import Fernet
        key = Fernet.generate_key().decode()
        with tempfile.TemporaryDirectory() as tmp, unittest.mock.patch.dict(os.environ, {'NIGHT_KEY': key}):
            buffer = io.BytesIO()
            with tarfile.open(fileobj=buffer, mode='w:gz') as tar:
                data = b'invented'
                info = tarfile.TarInfo('../escaped.txt'); info.size = len(data)
                tar.addfile(info, io.BytesIO(data))
            archive = Path(tmp) / 'evil.tar.gz.enc'
            archive.write_bytes(Fernet(key).encrypt(buffer.getvalue()))
            with self.assertRaises(export.ExportError):
                export.unpack(archive, 'NIGHT_KEY', Path(tmp) / 'out')
            self.assertFalse((Path(tmp) / 'escaped.txt').exists())


@unittest.skipUnless(os.getenv('NATIVE_PURCHASE_TEST_DSN'), 'Disposable PostgreSQL required')
class StagingPrepExportDatabaseTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        import asyncpg
        self.conn = await asyncpg.connect(os.environ['NATIVE_PURCHASE_TEST_DSN'])
        self.schema, self.scratch = 'export_test_' + uuid4().hex[:12], 'export_restore_' + uuid4().hex[:12]
        await self.conn.execute(f"""
            CREATE SCHEMA {self.schema};
            CREATE TABLE {self.schema}.planning (id uuid PRIMARY KEY, weekday_par numeric, daily_pars numeric[],
              fingerprint bytea, created_xid xid8 DEFAULT pg_current_xact_id(), snapshot jsonb, recorded_at timestamptz, note text);
            CREATE TABLE {self.schema}.staff_member_pins (id uuid PRIMARY KEY, pin_hash text);
            CREATE TABLE {self.schema}.empty_counts (id int);
            INSERT INTO {self.schema}.planning (id, weekday_par, daily_pars, fingerprint, snapshot, recorded_at, note) VALUES
              (gen_random_uuid(), 12.500000000001, ARRAY[1, 2.25, 3, 0, 0, 7, 0.333333333333]::numeric[], '\\x00ff10'::bytea,
               '{{"lines": [{{"qty": "2.5"}}]}}', '2026-12-20T22:15:00-05:00', E'Invented note with ''quotes'', $r$ and\\na new line'),
              (gen_random_uuid(), 0, NULL, NULL, NULL, NULL, NULL);
            INSERT INTO {self.schema}.staff_member_pins VALUES (gen_random_uuid(), 'pbkdf2$invented$00');""")
        self.tmp = tempfile.TemporaryDirectory()

    async def asyncTearDown(self):
        await self.conn.execute(f'DROP SCHEMA IF EXISTS {self.schema} CASCADE; DROP SCHEMA IF EXISTS {self.scratch} CASCADE')
        await self.conn.close()
        self.tmp.cleanup()

    async def test_rows_come_back_exactly_through_a_scratch_schema(self):
        folder = Path(self.tmp.name) / 'night'
        manifest = await export.export(self.conn, folder, schema=self.schema, extra=())
        self.assertEqual([t['table'] for t in manifest['tables']], ['empty_counts', 'planning'])  # PIN table left out
        self.assertEqual({t['table']: t['rows'] for t in manifest['tables']}, {'empty_counts': 0, 'planning': 2})
        self.assertFalse(any('pin' in p.name for p in folder.iterdir()))
        export.verify(folder)
        await self.conn.execute(export.stage_sql(folder, self.scratch))
        original = await self.conn.fetch(f'SELECT to_jsonb(t)::text AS r FROM {self.schema}.planning t ORDER BY 1')
        restored = await self.conn.fetch(f"""SELECT to_jsonb(p)::text AS r FROM {self.scratch}.{self.schema}__planning s,
                                              jsonb_populate_record(NULL::{self.schema}.planning, s.row) p ORDER BY 1""")
        self.assertEqual([r['r'] for r in restored], [r['r'] for r in original])
        # Exact numeric and byte values, not floats.
        self.assertEqual(await self.conn.fetchval(f"""SELECT sum(p.weekday_par)::text FROM {self.scratch}.{self.schema}__planning s,
                                                      jsonb_populate_record(NULL::{self.schema}.planning, s.row) p"""), '12.500000000001')

    async def test_the_export_runs_read_only_and_refuses_secret_columns(self):
        await self.conn.execute(f'CREATE TABLE {self.schema}.logins (id int, password text)')
        with self.assertRaisesRegex(export.ExportError, 'secret-looking column'):
            await export.export(self.conn, Path(self.tmp.name) / 'refused', schema=self.schema, extra=())
        await self.conn.execute(f'DROP TABLE {self.schema}.logins')
        # A write inside the export's transaction is refused by PostgreSQL itself.
        original = export.columns

        async def writing_columns(conn, schema, table):
            await conn.execute(f'INSERT INTO {self.schema}.empty_counts VALUES (1)')
        export.columns = writing_columns
        try:
            import asyncpg
            with self.assertRaises(asyncpg.exceptions.ReadOnlySQLTransactionError):
                await export.export(self.conn, Path(self.tmp.name) / 'readonly', schema=self.schema, extra=())
        finally:
            export.columns = original
        self.assertEqual(await self.conn.fetchval(f'SELECT count(*) FROM {self.schema}.empty_counts'), 0)

    async def test_a_login_that_row_security_would_hide_rows_from_is_refused(self):
        role = 'export_reader_' + uuid4().hex[:8]
        await self.conn.execute(f"""CREATE ROLE {role} NOLOGIN; GRANT USAGE ON SCHEMA {self.schema} TO {role};
                                    GRANT SELECT ON ALL TABLES IN SCHEMA {self.schema} TO {role};
                                    ALTER TABLE {self.schema}.planning ENABLE ROW LEVEL SECURITY""")
        try:
            await self.conn.execute(f'SET ROLE {role}')
            with self.assertRaisesRegex(export.ExportError, 'BYPASSRLS'):
                await export.export(self.conn, Path(self.tmp.name) / 'hidden', schema=self.schema, extra=())
            await self.conn.execute('RESET ROLE')
            await self.conn.execute(f'ALTER ROLE {role} BYPASSRLS; SET ROLE {role}')
            manifest = await export.export(self.conn, Path(self.tmp.name) / 'seen', schema=self.schema, extra=())
            self.assertEqual({t['table']: t['rows'] for t in manifest['tables']}['planning'], 2)
        finally:
            await self.conn.execute(f'RESET ROLE; REVOKE ALL ON ALL TABLES IN SCHEMA {self.schema} FROM {role}; '
                                    f'REVOKE ALL ON SCHEMA {self.schema} FROM {role}; DROP ROLE {role}')

    async def test_extra_reference_tables_and_missing_ones(self):
        await self.conn.execute(f"CREATE TABLE public.{self.schema}_ref (id text PRIMARY KEY); INSERT INTO public.{self.schema}_ref VALUES ('berts')")
        try:
            manifest = await export.export(self.conn, Path(self.tmp.name) / 'night', schema=self.schema,
                                           extra=(('public', f'{self.schema}_ref'), ('public', 'no_such_table_' + uuid4().hex[:8])))
        finally:
            await self.conn.execute(f'DROP TABLE public.{self.schema}_ref')
        self.assertIn(('public', f'{self.schema}_ref', 1), [(t['schema'], t['table'], t['rows']) for t in manifest['tables']])
