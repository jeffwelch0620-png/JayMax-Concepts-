"""What a shared staff email login may read. It opens the prep and count screens, so it reads what those
load and nothing else. A name + PIN session has its own, narrower list (PERSONAL_STAFF_ROUTE)."""
import asyncio

from fastapi import Response
from starlette.requests import Request

import server

STAFF = {'id': 'usr_line', 'email': 'line@example.invalid', 'role': 'staff', 'locations': ['berts']}
KM = {'id': 'usr_km', 'email': 'km@example.invalid', 'role': 'manager', 'locations': ['berts'], 'position': 'KM'}
AUDITOR = {'id': 'usr_aud', 'email': 'aud@example.invalid', 'role': 'readonly', 'locations': ['berts'], 'position': 'AUD'}
OWNER = {'id': 'usr_owner', 'email': 'owner@example.invalid', 'role': 'owner', 'locations': ['berts', 'rudds', 'papa_leonis']}

PREP_AND_COUNT_READS = (
    '/api/auth/me', '/api/restaurants', '/api/state/berts', '/api/pg/items/berts', '/api/pg/dishes/berts',
    '/api/pg/prep/berts/state', '/api/pg/prepcount/berts/session', '/api/pg/prepcount/berts/history',
    '/api/pg/preplists/berts', '/api/pg/prep-items/berts', '/api/pg/prep-overrides/berts',
    '/api/pg/staff/berts/push/public-key')
OTHER_READS = (
    '/api/pg/invoices/berts', '/api/pg/vendors', '/api/pg/catalog/berts', '/api/orders/berts',
    '/api/orders/berts/po_1/pdf', '/api/vendor-contacts/berts', '/api/reports/berts/prep',
    '/api/projections/berts', '/api/ai/history/berts', '/api/ai/par-advisor/berts',
    '/api/pg/purchases/berts/documents', '/api/pg/analytics/berts/food-cost', '/api/pg/some-later-route/berts')


def setup(monkeypatch):
    monkeypatch.setattr(server, 'AUTH_SECRET', 'TEST-ONLY-staff-reads-secret')
    monkeypatch.setattr(server, 'AUTH_REQUIRED', True)
    monkeypatch.setattr(server, 'USE_PG', True)
    monkeypatch.setattr(server, 'ACCOUNT_RECHECK', False)
    async def no_activity(*args): pass
    monkeypatch.setattr(server, '_record_activity', no_activity)


def request(user, path, method='GET'):
    return Request({'type': 'http', 'method': method, 'path': path, 'query_string': b'',
                    'headers': [(b'authorization', ('Bearer ' + server._token(user)).encode())],
                    'scheme': 'http', 'server': ('testserver', 80), 'client': ('127.0.0.1', 1)})


def read(user, path):
    async def ok(_): return Response(status_code=204)
    return asyncio.run(server.collaboration_security(request(user, path), ok)).status_code


def test_a_staff_login_reads_what_the_prep_and_count_screens_load(monkeypatch):
    setup(monkeypatch)
    assert {path: read(STAFF, path) for path in PREP_AND_COUNT_READS} == {path: 204 for path in PREP_AND_COUNT_READS}


def test_a_staff_login_reads_nothing_else(monkeypatch):
    setup(monkeypatch)
    assert {path: read(STAFF, path) for path in OTHER_READS} == {path: 403 for path in OTHER_READS}


def test_manager_owner_and_read_only_logins_read_as_before(monkeypatch):
    setup(monkeypatch)
    for user in (KM, AUDITOR, OWNER):
        paths = PREP_AND_COUNT_READS + OTHER_READS
        assert {path: read(user, path) for path in paths} == {path: 204 for path in paths}, user['role']


def test_a_staff_login_gets_the_item_list_without_supplier_prices(monkeypatch):
    setup(monkeypatch)
    item = {'code': 'berts_0001', 'name': 'Invented flour', 'par': '2', 'vendorSkus': [
        {'id': 'sku-1', 'vendorName': 'Invented supplier', 'purchaseUnit': 'case', 'price': '41.50',
         'priceUpdatedAt': '2026-12-01T00:00:00+00:00', 'priceSource': 'invoice', 'priceIssues': ['stale']}]}

    class Pool:
        async def acquire(self): return object()
        async def release(self, conn): pass
    async def rows(conn, store_id): return [item]
    monkeypatch.setattr(server.db_pg, 'pool', lambda: Pool())
    monkeypatch.setattr(server, '_pg_catalog_rows', rows)

    def listed(user): return asyncio.run(server.pg_list_items('berts', request(user, '/api/pg/items/berts')))[0]
    sku = listed(STAFF)['vendorSkus'][0]
    assert (sku['price'], sku['priceUpdatedAt'], sku['priceSource'], sku['priceIssues']) == (None, None, None, [])
    assert (listed(STAFF)['name'], listed(STAFF)['par'], sku['purchaseUnit']) == ('Invented flour', '2', 'case')
    assert listed(KM) == item and listed(AUDITOR) == item and listed(OWNER) == item
