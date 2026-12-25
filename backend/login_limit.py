"""Wrong passwords on email logins: 5 for one login within 15 minutes, then it waits out the rest of that time.

The ways back in:
- The wait ends by itself, and trying again never lengthens it.
- A browser this login has signed in on before has 5 tries of its own, so a stranger who keeps trying the login can't keep
  its owner out, and a shared tablet can't lock the owner's phone. The browser holds a mark (server.py _browser_mark)
  that opens nothing and lasts through a new password. When someone leaves, remove their login.
- Any owner who is signed in presses Unlock on the Logins page (their own login included), or gives a new password. A lock
  only stops new sign-ins, so someone already signed in stays in.
- On Render a restart or a deploy starts a new counter, which clears every lock.

The counter is the one staff PINs use (staff_pin_security.py): one file on this server, holding hashed ids and counts,
never an email or a password. Like the PINs it doesn't tell callers apart by address, because the address a request
claims can't be trusted here (docs/STAFF_PIN_SECURITY.md).
"""
import asyncio
from datetime import datetime, timezone
import hashlib
import logging
from pathlib import Path
import tempfile

from fastapi import HTTPException

from staff_pin_security import PinAttemptLimiter

logger = logging.getLogger(__name__)
TRIES, MINUTES = 5, 15


class LoginLimiter(PinAttemptLimiter):
    TOO_MANY = f'Too many wrong passwords. Try again in up to {MINUTES} minutes, or ask an owner to unlock your login.'
    FULL = 'Too many sign-ins right now. Try again in a few minutes.'
    DOWN = 'Sign-in could not be checked. Try again shortly.'

    def __init__(self, path, **more):
        super().__init__(path, **{'limit': TRIES, 'window': MINUTES * 60, **more})


_folder = Path(tempfile.gettempdir()) / 'jaymax-login'
logins = LoginLimiter(_folder / 'logins.sqlite3')
# Emails with no login are held to the same limit, so the answer doesn't tell which emails have one. They are counted
# apart: filling that file with made-up emails never keeps a real login out.
strangers = LoginLimiter(_folder / 'strangers.sqlite3')


def _key(value):
    return hashlib.sha256(f'login-limit-v1:{value}'.encode()).hexdigest()


def _login(user_id, browser=None):
    """A login's tries on browsers new to it, or on one it has signed in on before."""
    return _key(user_id) if browser is None else f'{_key(user_id)}:{browser}'


async def count_try(user_id, email, browser=None):
    """Counts a sign-in as wrong before its password is checked, so tries sent together can't pass the limit."""
    if user_id:
        return await asyncio.to_thread(logins.reserve, _login(user_id, browser))
    try:
        await asyncio.to_thread(strangers.reserve, _key(email))
    except HTTPException as e:
        if e.detail != strangers.FULL: raise   # a full counter answers like any wrong password; there is none to guess


async def passed(user_id, browser=None):
    """The password was right: its earlier wrong tries are forgotten. A counter that can't be written keeps nobody out."""
    try:
        await asyncio.to_thread(logins.clear, _login(user_id, browser))
    except HTTPException:
        logger.warning('Earlier wrong passwords could not be cleared after a sign-in')


async def clear(user_id):
    """An owner let them back in, on every browser."""
    await asyncio.to_thread(logins.clear, _login(user_id))


async def locked_until(user_ids):
    """When each locked login can try again. The list of logins still opens when the counter can't be read."""
    try:
        ends = await asyncio.to_thread(logins.locked, [_login(u) for u in user_ids])
    except HTTPException:
        return {}
    return {u: datetime.fromtimestamp(ends[_login(u)], timezone.utc).isoformat() for u in user_ids if _login(u) in ends}
