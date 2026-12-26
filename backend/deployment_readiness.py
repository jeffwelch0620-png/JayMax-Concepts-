"""Supabase cutover preflight: file/config review and read-only catalog inspection."""
import argparse
import asyncio
import hashlib
import json
import os
from pathlib import Path
import re
from urllib.parse import urlparse
import asyncpg
from readonly_snapshot import readonly_snapshot, preserve_cleanup_failure, error_details
from dotenv import dotenv_values

ROOT=Path(__file__).resolve().parents[1]
PRIVATE=('purchasing','actual_inventory','prep_inventory')
COLUMN_MARKERS={'public.store_items':('control_number',),'prep_inventory.batch_events':('source_kind','opening_decision_id'),
    'prep_inventory.container_moves':('compartment',),'prep_inventory.execution_events':('link_event_id','task_complete','created_xid')}
INDEX_CONTRACTS={'purchasing.document_source_rows_version_run_idx':{
    'table':'purchasing.document_source_rows','method':'btree',
    'columns':['document_version_id','parse_run_id'],'key_count':2,'column_count':2,
    'is_unique':False,'is_partial':False,'has_expressions':False,
    'options':[0,0],'opclasses':['pg_catalog.uuid_ops','pg_catalog.uuid_ops'],
    'collations':[0,0],'valid':True,'ready':True,'live':True}}
# Explicit dependency order; same-date alphabetical ordering is not a migration plan.
MIGRATIONS=(
 '20261004_native_purchase_import.sql','20261004_actual_inventory_counts.sql',
 '20261004_actual_inventory_corrections.sql','20261004_actual_inventory_scope_bridges.sql',
 '20261004_posted_invoice_corrections.sql','20261005_manual_purchase_sources.sql',
 '20261005_native_order_receiving.sql','20261005_po_receipt_reconciliation.sql',
 '20261005_staff_count_drafts.sql','20261005_prep_mapping_foundation.sql',
 '20261005_prep_batch_events.sql','20261005_prep_observations.sql',
 '20261005_prep_opening_sources.sql','20261005_prep_period_journal.sql',
 '20261006_shared_catalog.sql','20261006_supplier_price_history.sql',
 '20261006_order_commands.sql','20261006_supplier_contacts.sql',
 '20261007_prep_planning.sql','20261007_prep_day_tasks.sql','20261007_prep_execution.sql',
 '20261007_prep_progress.sql','20261007_staff_prep_counts.sql','20261007_prep_containers.sql',
 '20261007_staff_prep_tasks.sql','20261007_container_waste.sql','20261007_staff_prep_production.sql',
 '20261008_container_waste_corrections.sql','20261007_native_private_access.sql',
 '20261013_purchase_source_lookup_index.sql','20261018_reviewed_inventory_pars.sql',
 '20261029_salad_prep_track.sql','20261029_count_walk_order.sql',
 '20261029_prep_count_zones.sql','20261029_prep_batch_rounding.sql',
 '20261030_bulk_supply.sql','20261030_bulk_release_coverage.sql',
 '20261031_store_transfers.sql',
 '20261031_login_positions.sql',
 '20261031_stations.sql',
 '20261101_staff_personal_login.sql',
 '20261101_staff_shortages.sql',
 '20261101_staff_verified_production.sql', '20261102_order_calendar.sql', '20261102_order_schedule_changes.sql', '20261104_bulk_run_days.sql',
    '20261105_bulk_daily_pars.sql', '20261105_bulk_quick_counts.sql', '20261203_bulk_run_days_tue_fri.sql',
    '20261221_count_zone_units.sql', '20261221_count_flows.sql', '20261222_maker_copies_uncounted.sql', '20261223_count_missed_items.sql',
    '20261224_bulk_sheet_entries.sql', '20261224_usf_unlisted_store_cost.sql',
    '20261224_made_not_received.sql', '20261225_usf_pickup_invoice_posting.sql')
# Historical installation receipts and the unapproved runtime candidate retain
# their reviewed baselines. Later feature DDL never becomes part of those receipts.
ORIGINAL_NATIVE_MIGRATIONS=MIGRATIONS[:MIGRATIONS.index('20261013_purchase_source_lookup_index.sql')]
RUNTIME_CANDIDATE_MIGRATIONS=ORIGINAL_NATIVE_MIGRATIONS+('20261013_purchase_source_lookup_index.sql',)
FEATURES={
 'PURCHASE_IMPORT':('NATIVE_PURCHASES',()),'ACTUAL_INVENTORY':('ACTUAL_INVENTORY',('PURCHASE_IMPORT',)),
 'CATALOG_MAPPING':('CATALOG_MAPPING',('ACTUAL_INVENTORY',)),
 'ORDER_WORKFLOW':('ORDER_WORKFLOW',('CATALOG_MAPPING',)), 'SUPPLIER_CONTACTS':('SUPPLIER_CONTACTS',('ORDER_WORKFLOW',)),
 'PREP_SETUP':('PREP_SETUP',('PURCHASE_IMPORT',)), 'PREP_BATCHES':('PREP_BATCHES',('PREP_SETUP',)),
 'PREP_OBSERVATIONS':('PREP_OBSERVATIONS',('PREP_BATCHES',)),
 'PREP_PLANNING':('PREP_PLANNING',('PREP_SETUP','CATALOG_MAPPING')),
 'PREP_DAY_TASKS':('PREP_DAY_TASKS',('PREP_PLANNING','PREP_OBSERVATIONS')),
 'PREP_EXECUTION':('PREP_EXECUTION',('PREP_DAY_TASKS',)),
 'STAFF_PREP_COUNTS':('STAFF_PREP_COUNTS',('PREP_OBSERVATIONS',)),
 'PREP_CONTAINERS':('PREP_CONTAINERS',('PREP_OBSERVATIONS',)),
 'STAFF_PREP_TASKS':('STAFF_PREP_TASKS',('PREP_EXECUTION',)),
 'STAFF_PREP_PRODUCTION':('STAFF_PREP_PRODUCTION',('STAFF_PREP_TASKS',))}

# A feature outside the native installers: its own switch pair and its own tables, checked beside them and never installed
# by them. Switched on without its tables is held; switched off, what is missing is only reported.
EXTENSIONS={'DOUGH_BOT':('DOUGH_BOT','20261226_dough_bot.sql')}

def configuration(backend,frontend):
    problems=[];values={};pairs=[]
    def boolean(data,key,default=None):
        value=str(data.get(key,default) or '').lower()
        if value not in ('true','false'):problems.append({'key':key,'reason':'Set an explicit true/false value'});return False
        return value=='true'
    pg=boolean(backend,'USE_PG');browser_pg=boolean(frontend,'REACT_APP_USE_PG')
    if not pg or not browser_pg:problems.append({'key':'PostgreSQL mode','reason':'Both backend and frontend must explicitly select PostgreSQL; Mongo fallback is held for this deployment'})
    for name,(browser,deps) in FEATURES.items():
        values[name]=boolean(backend,name+'_ENABLED','false')
        view=boolean(frontend,'REACT_APP_'+browser,'false')
        pairs.append({'feature':name,'backend':values[name],'frontend':view})
        if values[name]!=view:problems.append({'key':name,'reason':'Backend and built frontend feature flags differ'})
    for name,(_,deps) in FEATURES.items():
        if values[name]:
            for dependency in deps:
                if not values[dependency]:problems.append({'key':name,'reason':'Requires '+dependency})
    # Personal staff sign-in is reviewed beside the native features: switched on in the backend alone,
    # it retires the store PIN while the built screens still ask for it, so nobody could sign in.
    login=boolean(backend,'STAFF_PERSONAL_LOGIN_ENABLED','false');login_view=boolean(frontend,'REACT_APP_STAFF_PERSONAL_LOGIN','false')
    if login!=login_view:problems.append({'key':'STAFF_PERSONAL_LOGIN','reason':'Backend and built frontend feature flags differ'})
    if login and not pg:problems.append({'key':'STAFF_PERSONAL_LOGIN','reason':'Requires PostgreSQL'})
    # M6 analytics is a read only: off in one place and on in the other just shows a tab that answers 503.
    insight=boolean(backend,'ANALYTICS_ENABLED','false');insight_view=boolean(frontend,'REACT_APP_ANALYTICS','false')
    if insight!=insight_view:problems.append({'key':'ANALYTICS','reason':'Backend and built frontend feature flags differ'})
    extensions=[]
    for name,(browser,file) in EXTENSIONS.items():
        on=boolean(backend,name+'_ENABLED','false');view=boolean(frontend,'REACT_APP_'+browser,'false')
        extensions.append({'feature':name,'backend':on,'frontend':view,'migration':file})
        if on!=view:problems.append({'key':name,'reason':'Backend and built frontend feature flags differ'})
        if on and not pg:problems.append({'key':name,'reason':'Requires PostgreSQL'})
    # Open manager sessions follow login changes (server.ACCOUNT_RECHECK); only the test harness turns that off.
    if str(backend.get('ACCOUNT_RECHECK','true')).lower() in ('0','false','no'):
        problems.append({'key':'ACCOUNT_RECHECK','reason':'Open sessions must follow store, position and login changes'})
    return {'status':'held' if problems else 'passed','problems':problems,'features':pairs,
        'staffPersonalLogin':{'backend':login,'frontend':login_view},'analytics':{'backend':insight,'frontend':insight_view},'extensions':extensions,
        'allNativeFeaturesHeld':not any(values.values()),'secretValuesIncluded':False}

def migration_entries(names):
    entries=[]
    for name in names:
        raw=(ROOT/'migrations'/name).read_bytes();text=raw.decode('utf-8-sig')
        tables=sorted(set(re.findall(r'CREATE\s+TABLE\s+([a-z_]+\.[a-z_]+)',text,re.I)))
        functions=sorted(set(re.findall(r'CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+([a-z_]+\.[a-z_]+)',text,re.I)))
        triggers=sorted(set(re.findall(r'CREATE\s+(?:CONSTRAINT\s+)?TRIGGER\s+([a-z_]+)\s+[^;]*?\s+ON\s+([a-z_]+\.[a-z_]+)\b',text,re.I|re.S)))
        indexes=sorted(set(re.findall(r'CREATE\s+(?:UNIQUE\s+)?INDEX\s+([a-z_]+)\s+ON\s+([a-z_]+\.[a-z_]+)\b',text,re.I)))
        entries.append({'file':name,'sha256':hashlib.sha256(raw).hexdigest(),'tables':tables,'functions':functions,'triggers':triggers,'indexes':indexes})
    return entries

def migration_plan():
    entries=migration_entries(MIGRATIONS)
    return {'base':'Existing reviewed application public schema; reference snapshot is not a live migration',
        'alreadyInBase':'20260930_recurring_prep_items.sql','applyAutomatically':False,'migrations':entries,
        'limit':'Catalog presence is not proof of an applied file checksum. Retain hosted migration history and review partially installed objects before any DDL.'}

def index_mismatches(actual,expected):
    return sorted(key for key,value in expected.items() if actual.get(key)!=value)

async def migration_object_presence(conn,entries):
    """Four snapshot-local queries; retain each original existence predicate.

    Results are never cached between inspections or across a DDL boundary.
    Duplicate references still produce their original per-file diagnostics.
    """
    tables=sorted({name for entry in entries for name in entry['tables']})
    functions=sorted({tuple(name.split('.')) for entry in entries for name in entry['functions']})
    triggers=sorted({(name,table) for entry in entries for name,table in entry['triggers']})
    indexes=sorted({(name,table) for entry in entries for name,table in entry['indexes']})
    present_tables=await conn.fetch('''SELECT requested.name FROM unnest($1::text[]) requested(name)
        WHERE to_regclass(requested.name) IS NOT NULL''',tables)
    present_functions=await conn.fetch('''SELECT requested.schema_name||'.'||requested.name AS name
        FROM unnest($1::text[],$2::text[]) requested(schema_name,name)
        WHERE EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
            WHERE n.nspname=requested.schema_name AND p.proname=requested.name)''',
        [schema for schema,name in functions],[name for schema,name in functions])
    present_triggers=await conn.fetch('''SELECT requested.name,requested.table_name
        FROM unnest($1::text[],$2::text[]) requested(name,table_name)
        WHERE EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid=to_regclass(requested.table_name)
            AND tgname=requested.name)''',[name for name,table in triggers],[table for name,table in triggers])
    present_indexes=await conn.fetch('''SELECT requested.name,requested.table_name
        FROM unnest($1::text[],$2::text[],$3::text[]) requested(name,table_name,index_name)
        WHERE EXISTS(SELECT 1 FROM pg_index WHERE indexrelid=to_regclass(requested.index_name)
            AND indrelid=to_regclass(requested.table_name))''',
        [name for name,table in indexes],[table for name,table in indexes],
        [table.split('.')[0]+'.'+name for name,table in indexes])
    return {'tables':{row['name'] for row in present_tables},
        'functions':{row['name'] for row in present_functions},
        'triggers':{(row['name'],row['table_name']) for row in present_triggers},
        'indexes':{(row['name'],row['table_name']) for row in present_indexes}}

async def inspect_index_contracts(conn):
    issues=[]
    for name,expected in INDEX_CONTRACTS.items():
        actual=await conn.fetchrow('''SELECT tn.nspname||'.'||t.relname AS table,
            am.amname AS method,i.indnkeyatts AS key_count,i.indnatts AS column_count,
            i.indisunique AS is_unique,i.indpred IS NOT NULL AS is_partial,
            i.indexprs IS NOT NULL AS has_expressions,i.indisvalid AS valid,
            i.indisready AS ready,i.indislive AS live,
            i.indoption::smallint[] AS options,i.indcollation::oid[] AS collations,
            ARRAY(SELECT a.attname::text FROM unnest(i.indkey) WITH ORDINALITY k(attnum,position)
                LEFT JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=k.attnum
                ORDER BY k.position) AS columns,
            ARRAY(SELECT n.nspname||'.'||o.opcname FROM unnest(i.indclass) WITH ORDINALITY k(opclass,position)
                JOIN pg_opclass o ON o.oid=k.opclass JOIN pg_namespace n ON n.oid=o.opcnamespace
                ORDER BY k.position) AS opclasses
            FROM pg_index i JOIN pg_class x ON x.oid=i.indexrelid
            JOIN pg_am am ON am.oid=x.relam JOIN pg_class t ON t.oid=i.indrelid
            JOIN pg_namespace tn ON tn.oid=t.relnamespace WHERE i.indexrelid=to_regclass($1)''',name)
        if actual is None:
            issues.append({'kind':'index_contract','object':name,'reason':'missing'})
        else:
            differences=index_mismatches(dict(actual),expected)
            if differences:issues.append({'kind':'index_contract','object':name,'reason':'definition_or_state','fields':differences})
    return issues

def missing_objects(entry,present):
    return ([table for table in entry['tables'] if table not in present['tables']]
        +[name+'()' for name in entry['functions'] if name not in present['functions']]
        +[table+':'+name for name,table in entry['triggers'] if (name,table) not in present['triggers']]
        +[table+':'+name for name,table in entry['indexes'] if (name,table) not in present['indexes']])

async def inspect(conn,client_roles=('anon','authenticated'),stores=(),*,migration_baseline='current',extensions=()):
    """extensions: the EXTENSIONS that are switched on, so their tables are required and not only reported."""
    if set(extensions)-set(EXTENSIONS):raise ValueError('Unknown feature extension')
    plan=migration_plan();issues=[];warnings=[];installed=[];added=[]
    if migration_baseline == 'source_index_v1':
        # The index-only installer verifies its historical 30-file contract.
        # Permission/trigger/constraint checks below still inspect every object.
        plan['migrations']=[e for e in plan['migrations'] if e['file'] in RUNTIME_CANDIDATE_MIGRATIONS]
    elif migration_baseline != 'current':
        raise ValueError('Unknown reviewed migration baseline')
    async with readonly_snapshot(conn):
        await conn.execute("SET LOCAL statement_timeout='20s'")
        await conn.execute("SET LOCAL search_path=pg_catalog")
        role=await conn.fetchrow('SELECT current_user AS name,rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user')
        present=await migration_object_presence(conn,plan['migrations'])
        for entry in plan['migrations']:
            missing=missing_objects(entry,present)
            installed.append({'file':entry['file'],'missingObjects':missing,'status':'missing_or_partial' if missing else 'objects_present_not_checksum_proof'})
            if missing:issues.append({'kind':'schema','file':entry['file'],'missingObjects':missing})
        if migration_baseline=='current':
            names=sorted(EXTENSIONS);entries=migration_entries([EXTENSIONS[n][1] for n in names])
            here=await migration_object_presence(conn,entries)
            for name,entry in zip(names,entries):
                missing=missing_objects(entry,here);on=name in extensions
                added.append({'feature':name,'file':entry['file'],'switchedOn':on,'missingObjects':missing,'status':'missing_or_partial' if missing else 'objects_present_not_checksum_proof'})
                if missing and on:issues.append({'kind':'extension_schema','feature':name,'file':entry['file'],'missingObjects':missing})
        issues.extend(await inspect_index_contracts(conn))
        for table in ('public.app_users','public.store_state','public.stores'):
            if not await conn.fetchval('SELECT to_regclass($1) IS NOT NULL',table):issues.append({'kind':'base_schema','object':table})
        for table,columns in COLUMN_MARKERS.items():
            for column in columns:
                if not await conn.fetchval('SELECT EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid=to_regclass($1) AND attname=$2 AND NOT attisdropped)',table,column):
                    issues.append({'kind':'partial_schema_column','object':table+'.'+column})
        if stores and await conn.fetchval("SELECT to_regclass('public.store_state') IS NOT NULL"):
            missing=await conn.fetch('SELECT id FROM unnest($1::text[]) id WHERE NOT EXISTS(SELECT 1 FROM public.store_state s WHERE s.store_id=id)',list(stores))
            if missing:issues.append({'kind':'store_coordination','missing':[r['id'] for r in missing]})
        disabled=await conn.fetch('''SELECT n.nspname,c.relname,t.tgname FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
            JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=ANY($1::text[]) AND t.tgenabled NOT IN ('O','A')''',list(PRIVATE)+['public'])
        for r in disabled:issues.append({'kind':'disabled_trigger','object':'.'.join(r.values())})
        invalid=await conn.fetch('SELECT n.nspname,k.conname FROM pg_constraint k JOIN pg_namespace n ON n.oid=k.connamespace WHERE n.nspname=ANY($1::text[]) AND NOT k.convalidated',list(PRIVATE))
        for r in invalid:issues.append({'kind':'unvalidated_constraint','object':'.'.join(r.values())})
        # Object ACLs are checked independently of RLS and schema exposure. A future
        # USAGE grant must not make an old PUBLIC/function grant usable silently.
        schema_acl=await conn.fetch('''SELECT n.nspname,a.privilege_type FROM pg_namespace n,
            LATERAL aclexplode(coalesce(n.nspacl,acldefault('n',n.nspowner))) a
            WHERE n.nspname=ANY($1::text[]) AND a.grantee=0''',list(PRIVATE))
        for r in schema_acl:issues.append({'kind':'public_private_schema_grant','object':r['nspname'],'privilege':r['privilege_type']})
        public_acl=await conn.fetch('''SELECT 'relation' AS kind,n.nspname,c.relname AS name,a.privilege_type
            FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace,
            LATERAL aclexplode(coalesce(c.relacl,acldefault(CASE WHEN c.relkind='S' THEN 's'::"char" ELSE 'r'::"char" END,c.relowner))) a
            WHERE n.nspname=ANY($1::text[]) AND c.relkind IN ('r','p','v','m','S') AND a.grantee=0
            UNION ALL SELECT 'function',n.nspname,p.proname,a.privilege_type FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace,
            LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE n.nspname=ANY($1::text[]) AND a.grantee=0''',list(PRIVATE))
        for r in public_acl:issues.append({'kind':'public_private_object_grant','object':r['nspname']+'.'+r['name'],'privilege':r['privilege_type']})
        for client in client_roles:
            if not await conn.fetchval('SELECT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=$1)',client):
                issues.append({'kind':'client_role_not_checked','role':client});continue
            for schema in PRIVATE:
                exists=await conn.fetchval('SELECT EXISTS(SELECT 1 FROM pg_namespace WHERE nspname=$1)',schema)
                if exists and await conn.fetchval('SELECT has_schema_privilege($1,$2,\'USAGE\')',client,schema):issues.append({'kind':'client_private_schema_access','role':client,'object':schema})
            relations=await conn.fetch('''SELECT n.nspname,c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
                WHERE n.nspname=ANY($1::text[]) AND c.relkind IN ('r','p','v','m')
                AND CASE WHEN c.relkind IN ('r','p','v','m') THEN has_table_privilege($2,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') ELSE false END''',list(PRIVATE),client)
            for r in relations:issues.append({'kind':'client_private_object_access','role':client,'object':r['nspname']+'.'+r['relname']})
            sequences=await conn.fetch('''SELECT n.nspname,c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
                WHERE n.nspname=ANY($1::text[]) AND c.relkind='S' AND CASE WHEN c.relkind='S' THEN has_sequence_privilege($2,c.oid,'USAGE,SELECT,UPDATE') ELSE false END''',list(PRIVATE),client)
            for r in sequences:issues.append({'kind':'client_private_sequence_access','role':client,'object':r['nspname']+'.'+r['relname']})
            funcs=await conn.fetch('''SELECT n.nspname,p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
                WHERE (n.nspname=ANY($1::text[]) OR (n.nspname='public' AND p.prosecdef)) AND has_function_privilege($2,p.oid,'EXECUTE')''',list(PRIVATE),client)
            for r in funcs:issues.append({'kind':'client_function_execute','role':client,'object':r['nspname']+'.'+r['proname']})
        defaults=await conn.fetch('''SELECT pg_get_userbyid(d.defaclrole) AS creator,coalesce(n.nspname,'global') AS scope,d.defaclobjtype::text AS object_type
            FROM pg_default_acl d LEFT JOIN pg_namespace n ON n.oid=d.defaclnamespace,
            LATERAL aclexplode(d.defaclacl) a WHERE (d.defaclnamespace=0 OR n.nspname=ANY($1::text[]))
            AND (a.grantee=0 OR a.grantee IN (SELECT oid FROM pg_roles WHERE rolname=ANY($2::text[])))''',list(PRIVATE),list(client_roles))
        if defaults:warnings.append({'kind':'future_client_default_grants','entries':[dict(r) for r in defaults],
            'reason':'Later DDL can reintroduce access. Inspect again after each migration; defaults belong to their creating role.'})
        foreign=await conn.fetch('SELECT n.nspname,c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=ANY($1::text[]) AND c.relowner<>(SELECT oid FROM pg_roles WHERE rolname=current_user)',list(PRIVATE))
        if foreign and not role['rolsuper']:issues.append({'kind':'backend_owner_access_not_proven','reason':'Configured backend must own the native objects or have an explicitly reviewed role grant model'})
    return {'status':'held' if issues else 'passed','issues':issues,'warnings':warnings,'migrations':installed,'extensions':added,'readOnly':True,
        'migrationBaseline':migration_baseline,
        'operationalReleaseApproved':False,'externalChecksPending':['Hosted Data API exposed schemas/configuration','Reviewed applied migration checksums','Operational backup and isolated hosted restore','Application connection recycle and browser walkthrough'],
        'limits':'Catalog/ACL checks only; no business rows, credentials, migration or restore performed.'}

async def main(args):
    backend=dict(dotenv_values(args.backend_env)) if args.backend_env else dict(os.environ)
    frontend=dict(dotenv_values(args.frontend_env)) if args.frontend_env else dict(os.environ)
    report={'target':'existing_hosted_supabase','configuration':configuration(backend,frontend),'plan':migration_plan(),
        'database':{'status':'not_checked'},'operationalReleaseApproved':False}
    if args.inspect_database:
        dsn=backend.get('DATABASE_URL') or ''
        if not connection_configured(dsn):
            report['database']={'status':'held','reason':'Configure DATABASE_URL privately before read-only inspection'}
        else:
            conn=None
            try:
                conn=await asyncpg.connect(dsn,timeout=20,statement_cache_size=0,ssl='require',server_settings={'default_transaction_read_only':'on'})
                async with preserve_cleanup_failure(conn.close, 'connectionCloseErrorType'):
                    report['database']=await inspect(conn,stores=args.store,extensions=[e['feature'] for e in report['configuration']['extensions'] if e['backend']])
            except Exception as e:
                # Driver errors can contain connection material. Never echo the DSN/error text.
                report['database']={'status':'held','reason':'Read-only inspection failed',**error_details(e)}
    output=json.dumps(report,indent=2)+'\n'
    if args.output:Path(args.output).write_text(output,encoding='utf-8')
    else:print(output,end='')
    return 2 if report['configuration']['status']=='held' or (args.inspect_database and report['database']['status']!='passed') else 0

def connection_configured(dsn):
    if not dsn or '[YOUR-PASSWORD]' in dsn:return False
    try:
        parsed=urlparse(dsn)
        _=parsed.port
        return parsed.scheme in ('postgres','postgresql') and bool(parsed.hostname and parsed.username and parsed.path.strip('/'))
    except ValueError:return False

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--backend-env');parser.add_argument('--frontend-env');parser.add_argument('--inspect-database',action='store_true')
    parser.add_argument('--store',action='append',default=[]);parser.add_argument('--output')
    raise SystemExit(asyncio.run(main(parser.parse_args())))
