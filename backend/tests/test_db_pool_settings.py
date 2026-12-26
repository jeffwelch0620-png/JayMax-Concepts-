"""How the inventory pool is opened (db_pg): every command has a time limit, so one slow query cannot hold
a connection for good. No database is opened."""
import asyncio
from unittest.mock import AsyncMock, patch

import db_pg


def opened_with():
    with patch.object(db_pg.asyncpg, 'create_pool', AsyncMock(return_value=object())) as create:
        assert asyncio.run(db_pg._try_connect('postgresql://invented@127.0.0.1:5432/invented')) is not None
    return create.call_args.kwargs


def test_every_command_on_the_inventory_pool_has_a_time_limit():
    assert opened_with()['command_timeout'] == db_pg.COMMAND_TIMEOUT == 60


def test_the_limit_sits_under_the_databases_own_two_minutes_and_over_the_accounts_pool():
    # The database ends a statement at 120 seconds; the accounts pool (short lookups only) uses 30.
    assert 30 <= db_pg.COMMAND_TIMEOUT < 120


def test_the_pool_keeps_its_reviewed_size():
    # Two connections per pool is what the connection rotation plan budgets for (parallel_install_plan.py).
    assert (opened_with()['min_size'], opened_with()['max_size']) == (1, 2)
