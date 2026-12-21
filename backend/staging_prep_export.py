"""Nightly read-only export of staging's prep counts, pars and prep item setup (Jeff 2026-12-21).

Staging is becoming the source of truth for Bulk counts and pars, and it is also where migrations
are tried first. Each night this copies every table in `prep_inventory` (plus `public.stores`, which
those rows point to) into plain files, so real counts and pars survive a bad migration.

- export: one consistent READ ONLY snapshot. One JSON Lines file per table, each line the row as
  PostgreSQL's own `to_jsonb` text (numerics, arrays, bytea and times keep their exact values), and
  a manifest with each table's columns, row count and file sha256, plus the applied migrations.
- verify: checks a folder against its manifest, without a database.
- stage-sql: writes SQL that loads a verified folder into a NEW scratch schema for a person to
  compare with the live tables. It never writes into live tables; putting rows back stays a
  reviewed, manual step because prep facts are append-only and guarded by triggers.

- pack/unpack: the repository is public, so the nightly folder leaves the runner only as one
  encrypted file (Fernet: AES-128-CBC with an HMAC-SHA256 check) under a key that only Jeff holds.

Sign-in tables (PIN hashes, staff sessions, sign-in events) are never exported. The database URL and
the key are read from environment variables, never arguments, and are never printed.
"""
import argparse
import asyncio
import hashlib
import io
import json
import os
import re
import shutil
import sys
import tarfile
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit

FORMAT = 'jmax-staging-prep-export-v1'
SCHEMA = 'prep_inventory'
EXTRA_TABLES = (('public', 'stores'),)
# PIN hashes and session/sign-in records: never copied off the database.
EXCLUDED = frozenset({'staff_member_pins', 'staff_sessions', 'staff_sign_in_events'})
SECRET_COLUMN = re.compile(r'(pin_hash|password|secret|token)', re.I)
NAME = re.compile(r'[a-z_][a-z0-9_]{0,62}')
REF = re.compile(r'[a-z0-9]{20}')
LOOPBACK = ('127.0.0.1', '::1', 'localhost')


class ExportError(RuntimeError):
    """Fixed, credential-free reasons only."""


def check_target(dsn, expected_project):
    """Refuse any database that is not the expected Supabase project (or loopback for tests)."""
    try:
        url = urlsplit(dsn or '')
        host, user = (url.hostname or '').lower(), url.username or ''
    except ValueError:
        raise ExportError('Database URL is not a PostgreSQL URL') from None
    if url.scheme not in ('postgres', 'postgresql') or not host:
        raise ExportError('Database URL is not a PostgreSQL URL')
    if expected_project == 'loopback':
        if host not in LOOPBACK:
            raise ExportError('Loopback export needs a loopback database')
        return
    if not REF.fullmatch(expected_project or ''):
        raise ExportError('Expected project reference is required')
    # Direct: db.<ref>.supabase.co. Shared pooler: user name ends in .<ref>.
    if host != f'db.{expected_project}.supabase.co' and not user.endswith('.' + expected_project):
        raise ExportError('Database URL is not for the expected project')


def quote(name):
    if not NAME.fullmatch(name):
        raise ExportError('Unexpected table or column name')
    return '"' + name + '"'


def sha256(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


async def tables(conn, schema=SCHEMA, extra=EXTRA_TABLES):
    rows = await conn.fetch("""SELECT n.nspname, c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                               WHERE n.nspname = $1 AND c.relkind IN ('r', 'p') AND NOT c.relispartition
                               ORDER BY c.relname""", schema)
    found = [(r['nspname'], r['relname']) for r in rows if r['relname'] not in EXCLUDED]
    for item in extra:
        if await conn.fetchval('SELECT to_regclass($1) IS NOT NULL', f'{quote(item[0])}.{quote(item[1])}'):
            found.append(item)
    if not found:
        raise ExportError('No prep tables found')
    return found


async def columns(conn, schema, table):
    rows = await conn.fetch("""SELECT a.attname, format_type(a.atttypid, a.atttypmod) AS type FROM pg_attribute a
                               WHERE a.attrelid = to_regclass($1) AND a.attnum > 0 AND NOT a.attisdropped
                               ORDER BY a.attnum""", f'{quote(schema)}.{quote(table)}')
    result = [dict(name=r['attname'], type=r['type']) for r in rows]
    if any(SECRET_COLUMN.search(c['name']) for c in result):
        raise ExportError('A selected table has a secret-looking column; review the exclusions')
    return result


async def export(conn, folder, schema=SCHEMA, extra=EXTRA_TABLES, label=''):
    """Write every selected table from one READ ONLY snapshot into a new folder; return the manifest."""
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=False)
    manifest = dict(format=FORMAT, label=label, schema=schema, excluded=sorted(f'{schema}.{t}' for t in EXCLUDED), tables=[])
    async with conn.transaction(isolation='repeatable_read', readonly=True):
        manifest['snapshot_at'] = (await conn.fetchval('SELECT now()')).astimezone(timezone.utc).isoformat()
        if await conn.fetchval("SELECT to_regclass('supabase_migrations.schema_migrations') IS NOT NULL"):
            manifest['migrations'] = [r['version'] for r in await conn.fetch(
                'SELECT version FROM supabase_migrations.schema_migrations ORDER BY version')]
        bypass = await conn.fetchval('SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user')
        for table_schema, table in await tables(conn, schema, extra):
            cols = await columns(conn, table_schema, table)
            relation = f'{quote(table_schema)}.{quote(table)}'
            # Row security would make this login see zero rows without any error; refuse instead.
            if not bypass and await conn.fetchval("""SELECT relrowsecurity AND NOT pg_has_role(current_user, relowner, 'USAGE')
                                                     FROM pg_class WHERE oid = to_regclass($1)""", relation):
                raise ExportError('This login cannot see past row security on a prep table; it needs BYPASSRLS')
            name = f'{table_schema}.{table}.jsonl'
            count = 0
            with open(folder / name, 'w', encoding='utf-8', newline='\n') as out:
                # Sorted by the row's own text so the same data always gives the same file.
                async for record in conn.cursor(f'SELECT to_jsonb(t)::text AS row FROM {relation} t ORDER BY 1'):
                    out.write(record['row'] + '\n')
                    count += 1
            manifest['tables'].append(dict(schema=table_schema, table=table, file=name, rows=count,
                                           sha256=sha256(folder / name), columns=cols))
    (folder / 'manifest.json').write_text(json.dumps(manifest, indent=2, sort_keys=True) + '\n', encoding='utf-8')
    return manifest


def verify(folder):
    """Check every file against the manifest; return the manifest or raise."""
    folder = Path(folder)
    try:
        manifest = json.loads((folder / 'manifest.json').read_text(encoding='utf-8'))
    except (OSError, ValueError):
        raise ExportError('Manifest missing or unreadable') from None
    if manifest.get('format') != FORMAT or not isinstance(manifest.get('tables'), list):
        raise ExportError('Not a staging prep export')
    for entry in manifest['tables']:
        quote(entry['schema']); quote(entry['table'])
        name = entry['file']
        if name != f"{entry['schema']}.{entry['table']}.jsonl":
            raise ExportError('Unexpected file name in manifest')
        path = folder / name
        if not path.is_file() or sha256(path) != entry['sha256']:
            raise ExportError(f'{name} does not match the manifest')
        with open(path, encoding='utf-8') as rows:
            count = sum(1 for _ in rows)
        if count != entry['rows']:
            raise ExportError(f'{name} row count does not match the manifest')
    return manifest


def dollar_quote(text):
    tag = 'r'
    while f'${tag}$' in text:
        tag += 'r'
    return f'${tag}${text}${tag}$'


def stage_sql(folder, scratch):
    """SQL that loads a verified export into a new scratch schema; it never touches live tables.

    Each table becomes <scratch>.<schema>__<table>(row jsonb). Compare with, for example:
      SELECT (jsonb_populate_record(NULL::prep_inventory.planning_versions, row)).* FROM <scratch>.prep_inventory__planning_versions;
    """
    manifest = verify(folder)
    quote(scratch)
    if scratch in ('public', SCHEMA) or scratch.startswith('pg_'):
        raise ExportError('Scratch schema must be a new, separate schema')
    lines = [f"-- Staging prep export snapshot {manifest.get('snapshot_at', '')}; loads into scratch schema {scratch} only.",
             'BEGIN;', f'CREATE SCHEMA {quote(scratch)};',
             f'REVOKE ALL ON SCHEMA {quote(scratch)} FROM PUBLIC;']
    for entry in manifest['tables']:
        target = f"{quote(scratch)}.{quote(entry['schema'] + '__' + entry['table'])}"
        lines.append(f'CREATE TABLE {target} (row jsonb NOT NULL);')
        lines.append(f'REVOKE ALL ON {target} FROM PUBLIC;')
        with open(Path(folder) / entry['file'], encoding='utf-8') as rows:
            values = [line.rstrip('\n') for line in rows if line.strip()]
        for start in range(0, len(values), 500):
            chunk = ',\n'.join(f'({dollar_quote(v)}::jsonb)' for v in values[start:start + 500])
            lines.append(f'INSERT INTO {target} (row) VALUES\n{chunk};')
    # Supabase's API roles get nothing in the scratch copy (skipped where those roles do not exist).
    lines.append("DO $grant$ BEGIN IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'anon') AND "
                 "EXISTS (SELECT FROM pg_roles WHERE rolname = 'authenticated') THEN "
                 f"EXECUTE 'REVOKE ALL ON SCHEMA {quote(scratch)} FROM anon, authenticated'; "
                 f"EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA {quote(scratch)} FROM anon, authenticated'; "
                 "END IF; END $grant$;")
    lines.append('COMMIT;')
    return '\n'.join(lines) + '\n'


def fernet(key_env):
    from cryptography.fernet import Fernet
    key = os.environ.get(key_env, '')
    if not key:
        raise ExportError(f'{key_env} is not set')
    try:
        return Fernet(key.strip().encode('ascii'))
    except (ValueError, UnicodeError):
        raise ExportError('Encryption key is not a valid key') from None


def pack(folder, key_env):
    """Verify a folder, then write it as one encrypted tar.gz beside it; return that file."""
    folder = Path(folder)
    verify(folder)
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode='w:gz') as tar:
        for path in sorted(folder.iterdir()):
            tar.add(path, arcname=f'{folder.name}/{path.name}', recursive=False)
    archive = folder.parent / f'{folder.name}.tar.gz.enc'
    archive.write_bytes(fernet(key_env).encrypt(buffer.getvalue()))
    return archive


def unpack(archive, key_env, out):
    """Decrypt and check an archive into a new folder under out; return the export folder."""
    from cryptography.fernet import InvalidToken
    try:
        data = fernet(key_env).decrypt(Path(archive).read_bytes())
    except InvalidToken:
        raise ExportError('Wrong key, or the file was changed') from None
    except OSError:
        raise ExportError('Archive missing or unreadable') from None
    out = Path(out)
    out.mkdir(parents=True, exist_ok=False)
    try:
        with tarfile.open(fileobj=io.BytesIO(data), mode='r:gz') as tar:
            names = tar.getnames()
            tops = {n.split('/', 1)[0] for n in names}
            if len(tops) != 1 or not all(m.isfile() or m.isdir() for m in tar.getmembers()):
                raise ExportError('Unexpected archive contents')
            tar.extractall(out, filter='data')
    except (tarfile.TarError, OSError):
        raise ExportError('Unexpected archive contents') from None
    folder = out / tops.pop()
    verify(folder)
    return folder


async def run_export(env_name, expected_project, out_root, label):
    dsn = os.environ.get(env_name, '')
    if not dsn:
        raise ExportError(f'{env_name} is not set')
    check_target(dsn, expected_project)
    import asyncpg
    from db_tls import connection_tls
    try:
        tls = connection_tls(dsn)
    except ValueError:
        raise ExportError('Database URL is not usable') from None
    stamp = datetime.now(timezone.utc).strftime('%Y-%m-%dT%H%MZ')
    folder = Path(out_root) / f'staging-prep-{stamp}'
    try:
        conn = await asyncpg.connect(dsn, ssl=tls, timeout=30, statement_cache_size=0,
                                     server_settings={'application_name': 'jmax-staging-prep-export'})
    except Exception:
        # Driver errors can echo connection details; keep the reason fixed.
        raise ExportError('Could not connect to the database') from None
    try:
        await conn.execute("SET statement_timeout = '120s'")
        manifest = await export(conn, folder, label=label)
    finally:
        await conn.close()
    return folder, manifest


def summary(manifest):
    return dict(snapshot_at=manifest.get('snapshot_at'), tables=len(manifest['tables']),
                rows=sum(t['rows'] for t in manifest['tables']),
                counts={t['table']: t['rows'] for t in manifest['tables'] if t['table'] in (
                    'planning_versions', 'count_observations', 'count_zone_quantities', 'bulk_quick_counts', 'products')})


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    commands = parser.add_subparsers(dest='action', required=True)
    out = commands.add_parser('export')
    out.add_argument('--connection-env', required=True, help='Name of the environment variable holding the database URL')
    out.add_argument('--expected-project', required=True, help='Supabase project reference the URL must belong to')
    out.add_argument('--out', required=True, help='Folder to create the dated export folder in')
    out.add_argument('--label', default='')
    out.add_argument('--key-env', required=True, help='Name of the environment variable holding the encryption key')
    check = commands.add_parser('verify')
    check.add_argument('folder')
    opened = commands.add_parser('unpack', help='Decrypt a nightly file into a new folder and verify it')
    opened.add_argument('archive')
    opened.add_argument('--key-env', required=True)
    opened.add_argument('--out', required=True)
    stage = commands.add_parser('stage-sql')
    stage.add_argument('folder')
    stage.add_argument('--scratch-schema', required=True, help='New schema to load into, e.g. prep_restore_20261221')
    stage.add_argument('--output', required=True, help='SQL file to write; review it before running it anywhere')
    args = parser.parse_args(argv)
    try:
        if args.action == 'export':
            fernet(args.key_env)  # refuse before connecting when the key is missing or wrong
            folder, manifest = asyncio.run(run_export(args.connection_env, args.expected_project, args.out, args.label))
            try:
                archive = pack(folder, args.key_env)
            finally:
                shutil.rmtree(folder, ignore_errors=True)  # only the encrypted file leaves the machine
            print(json.dumps(dict(status='exported', archive=archive.name, **summary(manifest)), indent=2))
        elif args.action == 'unpack':
            folder = unpack(args.archive, args.key_env, args.out)
            print(json.dumps(dict(status='verified', folder=str(folder), **summary(verify(folder))), indent=2))
        elif args.action == 'verify':
            print(json.dumps(dict(status='verified', folder=args.folder, **summary(verify(args.folder))), indent=2))
        else:
            Path(args.output).write_text(stage_sql(args.folder, args.scratch_schema), encoding='utf-8')
            print(json.dumps(dict(status='staged', output=args.output, scratch_schema=args.scratch_schema)))
    except ExportError as error:
        print(json.dumps(dict(status='held', reason=str(error))))
        return 2
    except Exception as error:
        # Never echo driver text: it can carry connection details.
        print(json.dumps(dict(status='held', reason='Export failed', kind=type(error).__name__)))
        return 2
    return 0


if __name__ == '__main__':
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    raise SystemExit(main())
