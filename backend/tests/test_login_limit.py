"""Wrong passwords on email logins (login_limit.py). Invented logins and a real SQLite counter; no app or hosted database."""
import asyncio
import os
from pathlib import Path
import sys

os.environ.setdefault('MONGO_URL', 'mongodb://127.0.0.1:27017')
os.environ.setdefault('DB_NAME', 'fictional_login_limit')
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pytest
from fastapi import HTTPException
from fastapi.responses import Response
from starlette.requests import Request

import login_limit
import server

RIGHT, WRONG = 'TEST-ONLY-right-password', 'TEST-ONLY-wrong-password'
HASH = server._password_hash(RIGHT)
GM = {'id': 'usr_gm', 'email': 'gm@example.invalid', 'role': 'manager', 'locations': ['berts'], 'position': 'GM'}
OWNER = {'id': 'usr_owner', 'email': 'owner@example.invalid', 'role': 'owner', 'locations': ['berts', 'papa_leonis', 'rudds'], 'position': None}


class Accounts:
    """The account pool, holding invented logins."""
    def __init__(self): self.rows = {u['id']: {**u, 'password_hash': HASH, 'created_at': None} for u in (GM, OWNER)}
    async def fetchrow(self, sql, value):
        return next((r for r in self.rows.values() if r['email' if 'email=$1' in sql else 'id'] == value), None)
    async def fetch(self, sql): return list(self.rows.values())
    async def fetchval(self, sql, user_id, password_hash):
        if user_id not in self.rows: return None
        self.rows[user_id]['password_hash'] = password_hash
        return user_id


class Clock:
    now = 1_000_000.0
    def __call__(self): return self.now


@pytest.fixture
def clock(monkeypatch, tmp_path):
    clock = Clock()
    monkeypatch.setattr(login_limit, 'logins', login_limit.LoginLimiter(tmp_path / 'logins.sqlite3', clock=clock))
    monkeypatch.setattr(login_limit, 'strangers', login_limit.LoginLimiter(tmp_path / 'strangers.sqlite3', clock=clock))
    monkeypatch.setattr(server, 'USE_PG', True)
    monkeypatch.setattr(server, 'AUTH_REQUIRED', True)
    monkeypatch.setattr(server, 'AUTH_SECRET', 'TEST-ONLY-login-limit-secret')
    monkeypatch.setattr(server, '_account_cache', {})
    accounts = Accounts()
    monkeypatch.setattr(server.db_auxiliary, 'pool', lambda: accounts)
    return clock


def sign_in(password=WRONG, email=GM['email'], **more):
    """The status a sign-in answers with, and what it says when refused."""
    try:
        return 200, asyncio.run(server.auth_login(server.LoginIn(email=email, password=password, **more)))
    except HTTPException as e:
        return e.status_code, e.detail


def request(user, path='/api/auth/users', method='GET'):
    token = server._token({**user, 'passwordHash': HASH})
    return Request({'type': 'http', 'method': method, 'path': path, 'query_string': b'', 'scheme': 'https', 'server': ('testserver', 443),
                    'client': ('127.0.0.1', 1), 'headers': [(b'authorization', ('Bearer ' + token).encode())]})


def lock(email=GM['email']):
    assert [sign_in(email=email)[0] for _ in range(login_limit.TRIES)] == [401] * login_limit.TRIES
    assert sign_in(email=email)[0] == 429


def listed():
    return {u['id']: u.get('lockedUntil') for u in asyncio.run(server.auth_list_users(request(OWNER)))}


def test_after_five_wrong_passwords_even_the_right_one_waits(clock):
    lock()
    status, said = sign_in(RIGHT)
    assert status == 429 and 'Too many wrong passwords' in said and 'ask an owner' in said
    with pytest.raises(HTTPException) as refused:
        asyncio.run(server.auth_login(server.LoginIn(email=GM['email'], password=RIGHT)))
    assert 0 < int(refused.value.headers['Retry-After']) <= login_limit.MINUTES * 60 + 1


def test_one_login_locked_leaves_the_others_alone(clock):
    lock()
    assert sign_in(RIGHT, OWNER['email'])[0] == 200


def test_the_wait_ends_by_itself_and_more_tries_never_lengthen_it(clock):
    lock()
    clock.now += login_limit.MINUTES * 60 - 1
    assert sign_in()[0] == 429
    clock.now += 2
    assert sign_in(RIGHT)[0] == 200


def test_the_right_password_forgets_earlier_wrong_ones(clock):
    for _ in range(3):
        assert [sign_in()[0] for _ in range(login_limit.TRIES - 1)] == [401] * (login_limit.TRIES - 1)
        assert sign_in(RIGHT)[0] == 200


def test_tries_sent_together_cannot_pass_the_limit(clock):
    async def together():
        return await asyncio.gather(*(server.auth_login(server.LoginIn(email=GM['email'], password=WRONG)) for _ in range(12)), return_exceptions=True)
    assert sorted(e.status_code for e in asyncio.run(together())) == [401] * login_limit.TRIES + [429] * (12 - login_limit.TRIES)


def test_an_email_with_no_login_answers_the_same_way(clock):
    known = [sign_in() for _ in range(login_limit.TRIES + 1)]
    assert [sign_in(email='nobody@example.invalid') for _ in range(login_limit.TRIES + 1)] == known


def test_a_flood_of_made_up_emails_never_keeps_a_real_login_out(clock, monkeypatch, tmp_path):
    monkeypatch.setattr(login_limit, 'strangers', login_limit.LoginLimiter(tmp_path / 'full.sqlite3', capacity=2, clock=clock))
    assert [sign_in(email=f'made-up-{n}@example.invalid')[0] for n in range(4)] == [401] * 4   # a full counter tells nothing about which emails have a login
    assert sign_in(RIGHT)[0] == 200


def test_an_owner_sees_the_lock_and_clears_it(clock):
    assert listed() == {'usr_gm': None, 'usr_owner': None}
    lock()
    until = listed()
    assert until['usr_owner'] is None and until['usr_gm'].endswith('+00:00')
    assert asyncio.run(server.auth_unlock('usr_gm', request(OWNER, '/api/auth/users/usr_gm/unlock', 'POST'))) == {'ok': True}
    assert listed()['usr_gm'] is None and sign_in(RIGHT)[0] == 200


def test_only_an_owner_clears_a_lock(clock):
    lock()
    with pytest.raises(HTTPException) as refused:
        asyncio.run(server.auth_unlock('usr_gm', request(GM, '/api/auth/users/usr_gm/unlock', 'POST')))
    assert refused.value.status_code == 403 and sign_in(RIGHT)[0] == 429


def test_a_new_password_from_an_owner_clears_the_lock(clock):
    lock()
    asyncio.run(server.auth_reset_password('usr_gm', server.PasswordIn(password='TEST-ONLY-new-password'), request(OWNER, '/api/auth/users/usr_gm/password', 'PUT')))
    assert sign_in('TEST-ONLY-new-password')[0] == 200


def test_someone_already_signed_in_stays_in_and_an_owner_can_unlock_their_own_login(clock, monkeypatch):
    async def quiet(*args): pass
    monkeypatch.setattr(server, '_record_activity', quiet)
    monkeypatch.setattr(server, 'ACCOUNT_RECHECK', True)
    lock(OWNER['email'])
    open_session = request(OWNER, '/api/auth/users/usr_owner/unlock', 'POST')
    async def route(req): await server.auth_unlock('usr_owner', req); return Response(status_code=204)
    assert asyncio.run(server.collaboration_security(open_session, route)).status_code == 204
    assert sign_in(RIGHT, OWNER['email'])[0] == 200


def test_a_browser_that_signed_in_before_gets_in_while_someone_else_keeps_the_login_waiting(clock):
    mark = sign_in(RIGHT, OWNER['email'], knownBrowsers=[])[1]['knownBrowser']
    for _ in range(3):  # someone else, window after window
        lock(OWNER['email'])
        assert sign_in(RIGHT, OWNER['email'], knownBrowsers=[mark])[0] == 200
        assert sign_in(RIGHT, OWNER['email'])[0] == 429 and listed()['usr_owner']   # still locked elsewhere, and said so
        clock.now += login_limit.MINUTES * 60 + 1


def test_a_known_browser_has_the_same_limit_and_an_unlock_clears_both(clock):
    mark = sign_in(RIGHT, knownBrowsers=[])[1]['knownBrowser']
    lock()
    assert [sign_in(knownBrowsers=['x', mark])[0] for _ in range(login_limit.TRIES + 1)] == [401] * login_limit.TRIES + [429]
    asyncio.run(server.auth_unlock('usr_gm', request(OWNER, '/api/auth/users/usr_gm/unlock', 'POST')))
    assert sign_in(knownBrowsers=[mark])[0] == 401 and sign_in()[0] == 401 and listed()['usr_gm'] is None


def test_one_browser_locked_leaves_the_logins_other_browsers_alone(clock, monkeypatch):
    slots = iter([3, 7]); monkeypatch.setattr(server.secrets, 'randbelow', lambda n: next(slots))
    tablet, phone = (sign_in(RIGHT, knownBrowsers=[])[1]['knownBrowser'] for _ in range(2))
    assert [sign_in(knownBrowsers=[tablet])[0] for _ in range(login_limit.TRIES + 1)][-1] == 429
    lock()
    assert sign_in(RIGHT, knownBrowsers=[phone])[0] == 200
    assert sign_in(RIGHT, knownBrowsers=[tablet])[0] == 429 and listed()['usr_gm']


def test_a_browser_keeps_its_mark_through_later_sign_ins_and_a_new_password(clock):
    mark = sign_in(RIGHT, knownBrowsers=[])[1]['knownBrowser']
    assert sign_in(RIGHT, knownBrowsers=[mark])[1]['knownBrowser'] == mark
    asyncio.run(server.auth_reset_password('usr_gm', server.PasswordIn(password='TEST-ONLY-new-password'), request(OWNER, '/api/auth/users/usr_gm/password', 'PUT')))
    lock()  # someone keeps trying after the reset
    assert sign_in('TEST-ONLY-new-password', knownBrowsers=[mark])[0] == 200


def test_a_mark_is_for_one_login_cannot_be_made_up_and_is_no_session(clock):
    mark = sign_in(RIGHT, knownBrowsers=[])[1]['knownBrowser']
    slot, signature = mark.split('.')
    lock(OWNER['email']); lock()
    assert sign_in(RIGHT, OWNER['email'], knownBrowsers=[mark])[0] == 429
    others = [f'{(int(slot) + 1) % server.BROWSER_SLOTS}.{signature}', f'0{mark}', f' {mark}', f'{slot}.', '.', 'é.é', '', '999.x']
    assert sign_in(RIGHT, knownBrowsers=others[:8])[0] == 429
    assert server._decode_token(mark) is None


def test_the_number_of_known_browsers_is_bounded(clock):
    assert len({server._browser_mark('usr_gm', slot) for slot in range(server.BROWSER_SLOTS)}) == server.BROWSER_SLOTS <= 16
    assert server._browser_slot('usr_gm', [server._browser_mark('usr_gm', server.BROWSER_SLOTS)]) is None


def test_the_answer_keeps_its_shape_for_callers_that_send_no_marks(clock):
    assert set(sign_in(RIGHT)[1]) == {'user', 'token'}


def test_a_right_password_gets_in_even_if_the_counter_cannot_be_cleared(clock, monkeypatch):
    def broken(*args): raise HTTPException(503, 'counter')
    monkeypatch.setattr(login_limit.logins, 'clear', broken)
    assert sign_in(RIGHT)[0] == 200


def test_a_counter_that_cannot_be_read_refuses_sign_in_but_still_lists_logins(clock, monkeypatch, tmp_path):
    (tmp_path / 'file').write_text('not a folder')
    monkeypatch.setattr(login_limit, 'logins', login_limit.LoginLimiter(tmp_path / 'file' / 'logins.sqlite3', clock=clock))
    status, said = sign_in(RIGHT)
    assert status == 503 and 'PIN' not in said
    damaged = tmp_path / 'damaged.sqlite3'; damaged.write_bytes(b'not a database' * 100)
    monkeypatch.setattr(login_limit, 'logins', login_limit.LoginLimiter(damaged, clock=clock))
    with pytest.raises(HTTPException): login_limit.logins.locked(['any'])
    assert listed() == {'usr_gm': None, 'usr_owner': None}


def test_the_counter_file_holds_no_email_or_password(clock, tmp_path):
    lock(); sign_in(email='nobody@example.invalid')
    kept = b''.join(p.read_bytes() for p in tmp_path.iterdir() if p.is_file())
    assert kept and not any(text.encode() in kept for text in (GM['email'], 'usr_gm', WRONG, 'nobody@example.invalid'))
