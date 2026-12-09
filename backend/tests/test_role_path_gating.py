"""Regression tests for the collaboration_security middleware's role-based path
gating (server.py OWNER_PATHS / STAFF_PATHS / STAFF_WRITE_PATHS). These tuples
must include the "/api" prefix, since request.url.path is always "/api/..." by
the time it reaches the .startswith() checks — see _is_pin_optional for the
reference pattern. Without the prefix the checks never match, which (a) makes
the "Owner role required" gate on /api/owner/* a no-op for any authenticated
role, and (b) makes the staff-write check `not path.startswith(STAFF_WRITE_PATHS)`
always True, blocking staff-role users from every non-GET request, including
legitimate prep-workflow writes like Enter Counts.
"""
import os
import uuid
import requests
import pytest

BASE_URL = os.environ.get("REACT_APP_BACKEND_URL", "").rstrip("/")
if not BASE_URL:
    with open("/app/frontend/.env") as _f:
        for _l in _f:
            if _l.startswith("REACT_APP_BACKEND_URL="):
                BASE_URL = _l.split("=", 1)[1].strip().rstrip("/")
API = f"{BASE_URL}/api"
RID = "berts"


def _create_user_and_login(owner_headers, role):
    email = f"pytest-{role}-{uuid.uuid4().hex[:8]}@jaymax.test"
    password = "PytestRolePassword123!"
    r = requests.post(f"{API}/auth/users", headers=owner_headers,
                       json={"email": email, "password": password, "role": role, "locations": [RID]},
                       timeout=30)
    assert r.status_code == 200, r.text
    r = requests.post(f"{API}/auth/login", json={"email": email, "password": password}, timeout=30)
    assert r.status_code == 200, r.text
    token = r.json()["token"]
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture(scope="module")
def manager_headers(auth_headers):
    return _create_user_and_login(auth_headers, "manager")


@pytest.fixture(scope="module")
def staff_headers(auth_headers):
    return _create_user_and_login(auth_headers, "staff")


def test_non_owner_is_blocked_from_owner_paths(manager_headers):
    r = requests.get(f"{API}/owner/summary", headers=manager_headers, timeout=30)
    assert r.status_code == 403, r.text
    assert "owner" in r.json()["detail"].lower()


def test_owner_can_access_owner_paths(auth_headers):
    r = requests.get(f"{API}/owner/summary", headers=auth_headers, timeout=30)
    assert r.status_code == 200, r.text


def test_staff_can_write_prep_workflow_paths(staff_headers):
    # Reaching the handler (not a 403) proves the middleware let the write through.
    # A made-up session id 404s inside the handler, which is the expected business
    # outcome here, not an auth failure.
    r = requests.post(f"{API}/prepcount/{RID}/session/does-not-exist/entry",
                       headers=staff_headers, json={"onHand": 1}, timeout=30)
    assert r.status_code == 404, r.text
    assert r.status_code != 403


def test_staff_is_blocked_outside_prep_workflow_paths(staff_headers):
    # /api/prep-items/{rid} is in STAFF_PATHS but not STAFF_WRITE_PATHS, and its POST
    # handler has no internal role check of its own — so this exercises the middleware's
    # STAFF_WRITE_PATHS gate in isolation, not double-gating from the handler.
    r = requests.post(f"{API}/prep-items/{RID}", headers=staff_headers,
                       json={"name": "x", "sourceType": "item", "controlNumber": "does-not-exist"},
                       timeout=30)
    assert r.status_code == 403, r.text
