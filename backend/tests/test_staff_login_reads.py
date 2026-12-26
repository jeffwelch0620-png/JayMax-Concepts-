"""What a shared staff email login may read. It opens the prep and count screens, so it reads what those
load and nothing else. A name + PIN session has its own, narrower list (PERSONAL_STAFF_ROUTE)."""
import asyncio
import json

from fastapi import Response
from fastapi.responses import JSONResponse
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


SENT = {'items': [{'code': 'berts_0001', 'name': 'Invented flour', 'par': '2', 'costingType': 'weight', 'vendorSkus': [
            {'id': 'sku-1', 'vendorName': 'Invented supplier', 'purchaseUnit': 'case', 'price': '41.50',
             'priceUpdatedAt': '2026-12-01T00:00:00+00:00', 'priceSource': 'invoice', 'priceIssues': ['stale']}]}],
        'dishes': [{'name': 'Invented plate', 'price': 9.5, 'targetPct': 30, 'yieldQty': 4}],
        'salesPeriod': {'periodStart': '2027-03-01', 'dishSales': {'d1': 7}, 'itemCounts': {'berts_0001': 2}},
        'prepLogs': [{'kind': 'batch', 'produced': 4, 'totalCost': 1.54, 'usage': [{'name': 'Invented flour', 'units': 0.125, 'cost': 1.54}]}]}


def sent(user, path='/api/pg/prep/berts/state'):
    async def route(_): return JSONResponse(SENT)
    answer = asyncio.run(server.collaboration_security(request(user, path), route))
    return json.loads(answer.body), int(answer.headers['content-length']) == len(answer.body)


def test_a_staff_login_is_sent_no_price_cost_or_sales_whichever_route_answers(monkeypatch):
    setup(monkeypatch)
    got, sized = sent(STAFF)
    sku = got['items'][0]['vendorSkus'][0]
    assert (sku['price'], sku['priceUpdatedAt'], sku['priceSource'], sku['priceIssues']) == (None, None, None, [])
    assert (got['dishes'][0]['price'], got['dishes'][0]['targetPct']) == (None, None)
    assert got['salesPeriod'] == {'periodStart': '2027-03-01', 'dishSales': {}, 'itemCounts': {'berts_0001': 2}}
    assert got['prepLogs'] == [{'kind': 'batch', 'produced': 4, 'totalCost': None, 'usage': [{'name': 'Invented flour', 'units': 0.125, 'cost': None}]}]
    # What the screens work with is untouched: names, pars, units, yields, and how an item is costed.
    assert (got['items'][0]['name'], got['items'][0]['par'], got['items'][0]['costingType'], sku['purchaseUnit'], got['dishes'][0]['yieldQty']) \
        == ('Invented flour', '2', 'weight', 'case', 4)
    assert sized


def test_other_logins_are_sent_every_answer_as_it_was(monkeypatch):
    setup(monkeypatch)
    for user in (KM, AUDITOR, OWNER):
        assert sent(user) == (SENT, True), user['role']


def test_a_name_and_pin_session_is_sent_its_own_screens_answers_as_they_were(monkeypatch):
    setup(monkeypatch)
    async def open_session(pool, user): return True
    monkeypatch.setattr(server.staff_login, 'check_session', open_session)
    monkeypatch.setattr(server.db_pg, 'pool', lambda: None)
    token = server._sign({'sub': 'staff:m-1', 'kind': 'staff', 'role': 'staff', 'store': 'berts', 'locations': ['berts'], 'exp': 4102444800})
    async def route(_): return JSONResponse(SENT)
    call = Request({'type': 'http', 'method': 'POST', 'path': '/api/pg/staff/berts/prepsheet', 'query_string': b'',
                    'headers': [(b'authorization', ('Bearer ' + token).encode())],
                    'scheme': 'http', 'server': ('testserver', 80), 'client': ('127.0.0.1', 1)})
    answer = asyncio.run(server.collaboration_security(call, route))
    assert (answer.status_code, json.loads(answer.body)) == (200, SENT)
