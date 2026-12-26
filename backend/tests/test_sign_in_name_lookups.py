"""Name lookups on the sign-in screen. The screen asks for matching names before anyone has signed in, so
each store has a budget of lookups per minute. Invented names and a temporary counter; no database."""
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

import staff_login

NAMES = '/api/pg/staff/{}/sign-in/names'


class Clock:
    now = 1_000_000.0
    def __call__(self): return self.now


class Pool:
    opened = 0   # database connections handed out
    @asynccontextmanager
    async def acquire(self):
        Pool.opened += 1
        yield object()


@pytest.fixture
def screen(monkeypatch, tmp_path):
    clock = Clock()
    monkeypatch.setattr(staff_login, 'name_limiter', staff_login.NameLookupLimiter(tmp_path / 'names.sqlite3', clock=clock))
    # The real rule for what counts as a lookup: two letters or more once the text is folded.
    async def names(conn, store, q): return [{'id': 'm-a', 'name': 'Invented cook A'}] if len(staff_login.typed(q)) >= 2 else []
    monkeypatch.setattr(staff_login, 'names', names)
    monkeypatch.setattr(Pool, 'opened', 0)
    app = FastAPI()
    app.include_router(staff_login.create_router(lambda: Pool(), lambda store: None, None, None, None))
    client = TestClient(app)
    client.clock = clock
    return client


def lookup(screen, store='berts', q='in'):
    return screen.get(NAMES.format(store), params={'q': q})


def test_a_store_has_a_budget_of_name_lookups_each_minute(screen):
    budget = staff_login.NAME_LOOKUPS_PER_MINUTE
    assert {lookup(screen).status_code for _ in range(budget)} == {200}
    refused = lookup(screen)
    assert (refused.status_code, refused.json()['detail']) == (429, 'Too many name lookups. Wait a minute and try again.')
    assert int(refused.headers['retry-after']) >= 1
    assert lookup(screen, 'rudds').json() == {'names': [{'id': 'm-a', 'name': 'Invented cook A'}]}   # each store has its own
    screen.clock.now += 61
    assert lookup(screen).status_code == 200


def test_the_budget_covers_a_closing_crew_signing_in_together(screen):
    # Eight people typing six letters each inside one minute, one lookup per letter from the second on.
    assert staff_login.NAME_LOOKUPS_PER_MINUTE >= 8 * 5 * 2
    assert {lookup(screen, q='invent'[:n]).status_code for _ in range(8) for n in range(2, 7)} == {200}


def test_a_first_letter_spends_nothing_and_opens_no_database_connection(screen):
    for q in [' i ', '', '   ', 'i'] * (staff_login.NAME_LOOKUPS_PER_MINUTE // 4 + 2):
        assert lookup(screen, q=q).json() == {'names': []}
    assert Pool.opened == 0
    assert lookup(screen).status_code == 200
    assert Pool.opened == 1


def test_a_refused_lookup_opens_no_database_connection(screen):
    for _ in range(staff_login.NAME_LOOKUPS_PER_MINUTE):
        lookup(screen)
    opened = Pool.opened
    assert lookup(screen).status_code == 429
    assert Pool.opened == opened


def test_one_character_that_folds_to_two_letters_is_a_lookup_and_spends(screen):
    assert lookup(screen, q='\ufb02').json() == {'names': [{'id': 'm-a', 'name': 'Invented cook A'}]}   # the "fl" ligature
    for _ in range(staff_login.NAME_LOOKUPS_PER_MINUTE - 1):
        assert lookup(screen).status_code == 200
    assert lookup(screen, q='\ufb02').status_code == 429
