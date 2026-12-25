"""Positions from the JMAX org hierarchy (Jeff 2026-10-30) and what each may do.

A login keeps its access class (`role`: owner, manager, staff, readonly), which every existing
check uses. Its `position` (a role code from the org chart) narrows or widens a few decisions:
pars, prepping above or below par, Bulk request and sign-off, staff work acceptance and wages.
A login with no position keeps exactly what its access class allowed before positions existed.
migrations/20261031_login_positions.sql and 20261119_auditor_position.sql hold the same codes and access classes.
"""

# code: (access class, label, level)
POSITIONS = {
    'OWN': ('owner', 'Owner', 1),
    'OPS': ('owner', 'Operations & Integration Lead', 2),
    'GM': ('manager', 'General Manager', 3),
    'KM': ('manager', 'Kitchen Manager', 4),
    'FOHM': ('manager', 'FOH Manager', 4),
    # The Prep Manager (Jeff 2026-12-21): Bulk and Daily prep at both stores, read and write. Code kept as BPM.
    'BPM': ('manager', 'Prep Manager (Bulk and Daily)', 4),
    'SL-BOH': ('manager', 'BOH Shift Leader', 5),
    'SL-FOH': ('manager', 'FOH Shift Leader', 5),
    'BPC': ('staff', 'Bulk Prep Cook', 5),
    'LC-GRL': ('staff', 'Grill Cook', 6),
    'LC-PZA': ('staff', 'Pizza Cook', 6),
    'LC-APZ': ('staff', 'Assistant Pizza Cook', 6),
    'LC-EXP': ('staff', 'Expo', 6),
    'LC-SLP': ('staff', 'Salad/Pasta Cook', 6),
    'LC-FRY': ('staff', 'Fry Cook', 6),
    'LC-PRP': ('staff', 'Prep Cook', 6),
    'LC-SBA': ('staff', 'Salad Bar Attendant', 6),
    'FOH-SRV': ('staff', 'Server', 6),
    'FOH-HST': ('staff', 'Host', 6),
    'FOH-RUN': ('staff', 'Runner', 6),
    'FOH-BW': ('staff', 'Back Window / Take Out', 6),
    'DSH': ('staff', 'Dishwasher', 7),
    # Read-only (Jeff 2026-11-18): the daily ops check and the Tier 1 Inventory MCP server. Its access
    # class refuses every change; it reads the stores on its login, analytics included (Jeff 2026-11-19).
    'AUD': ('readonly', 'Auditor (read-only)', 8),
}

# Who may do what (DECISIONS.md, 2026-10-29 and 2026-10-30).
PERMISSIONS = {
    'set_pars': {'OWN', 'OPS'},                          # establish or change pars
    'par_exception': {'OWN', 'OPS', 'GM', 'BPM'},        # prep above or below par for a day; the Prep Manager too (Jeff 2026-12-21)
    'bulk_par_exception': {'OWN', 'OPS', 'BPM'},         # the same on a Bulk run (Bulk reports to the Ops Lead; Prep Manager, Jeff 2026-12-21)
    'see_wages': {'OWN', 'OPS', 'GM'},                   # others see gross labor only
    'accept_staff_work': {'OWN', 'OPS', 'GM', 'KM', 'BPM', 'SL-BOH'},  # task lists, checklists, nightly counts
    'edit_staff_work': {'OWN', 'OPS', 'GM', 'KM', 'BPM'},              # review, edit or reassign
    'bulk_fulfill': {'OWN', 'OPS', 'BPM'},               # sign off what the Bulk kitchen made and holds
    'bulk_request': {'OWN', 'OPS', 'GM', 'KM'},          # send and accept a store's Bulk requests
    'issue_pins': {'OWN', 'OPS'},                        # an employee's first PIN and any reset (Jeff 2026-10-31)
    'edit_staff_list': {'OWN', 'OPS'},                   # add, change or remove someone on a store's staff list; the Staff page already worked this way
    'unlock_pins': {'OWN', 'OPS', 'GM', 'KM', 'FOHM', 'BPM'},  # unlock after 5 wrong PINs
    'create_orders': {'OWN', 'OPS', 'GM', 'KM', 'FOHM'},  # create, edit, submit and send supplier orders (Jeff 2026-11-01)
    'approve_orders': {'OWN', 'OPS', 'GM'},              # approve or reject someone else's order (P4, Jeff 2026-11-01)
    'edit_order_schedule': {'OWN', 'OPS'},               # order days, deadlines, suppliers; skip or move a cycle (Jeff 2026-11-01)
    'see_analytics': {'OWN', 'OPS', 'GM', 'AUD'},        # M6 analytics: prep, waste, acceptance, transfers, on-time (Jeff 2026-11-06); Auditor reads it (2026-11-19)
    'set_portions': {'OWN', 'OPS'},                      # menu portions: prep used per Toast item sold (proposed 2026-11-13, P8 for Jay and Rudd)
    'review_waste': {'OWN', 'OPS', 'GM', 'KM', 'BPM'},   # waste sent by the Companion: match it to an item and amount, or close it (proposed 2026-12-21)
}

# Before positions: owners could do everything; managers could request and sign off Bulk and
# accept staff work, but not set pars or sign off par exceptions. Unlocking staff sign-in is new
# with personal PINs and goes to every manager. Managers could already create and approve
# others' orders, so a manager without a position keeps that.
LEGACY = {
    'owner': set(PERMISSIONS),
    'manager': {'bulk_fulfill', 'bulk_request', 'accept_staff_work', 'edit_staff_work', 'unlock_pins', 'create_orders', 'approve_orders', 'review_waste'},
}

DENIED = {
    'set_pars': 'Only owners and the Operations & Integration Lead can establish or change pars',
    'par_exception': 'Preparing more or less than par needs sign-off from the General Manager, the Prep Manager, the Operations & Integration Lead or an owner',
    'bulk_par_exception': 'Bulk prep above or below par needs sign-off from the Prep Manager, the Operations & Integration Lead or an owner',
    'see_wages': 'Wages are visible to the General Manager and above',
    'accept_staff_work': 'Accepting staff work needs a BOH Shift Leader or above',
    'edit_staff_work': 'Editing or reassigning staff work needs a Kitchen Manager or above',
    'bulk_fulfill': 'Only the Prep Manager, the Operations & Integration Lead or an owner signs off Bulk prep made',
    'bulk_request': "Only the store's Kitchen Manager or General Manager, the Operations & Integration Lead or an owner sends or accepts Bulk requests",
    'issue_pins': 'Only an owner or the Operations & Integration Lead issues staff PINs',
    'edit_staff_list': 'Only an owner or the Operations & Integration Lead changes the staff list',
    'unlock_pins': 'Unlocking staff sign-in needs a manager or above',
    'create_orders': 'Creating or submitting supplier orders needs a Kitchen Manager, FOH Manager, General Manager or above',
    'approve_orders': "Approving an order needs the General Manager, the Operations & Integration Lead or an owner",
    'edit_order_schedule': 'Only an owner or the Operations & Integration Lead changes the order schedule',
    'see_analytics': 'Analytics is visible to the General Manager and above',
    'set_portions': 'Only an owner or the Operations & Integration Lead sets menu portions',
    'review_waste': 'Reviewing waste reports needs a Kitchen Manager, Prep Manager, General Manager or above',
}


def decision_permission(decision):
    """Staff work (Jeff 2026-10-30): a BOH Shift Leader or above accepts it; sending it back needs a
    Kitchen Manager or above (positions.py accept_staff_work / edit_staff_work)."""
    return 'accept_staff_work' if decision == 'accepted' else 'edit_staff_work'


def assignment_permission(expected_revision):
    """A Shift Leader can give an unassigned task to someone; changing or removing an assignment
    (reassigning) needs a Kitchen Manager or above."""
    return 'accept_staff_work' if expected_revision == 0 else 'edit_staff_work'


def role_for(position):
    """The access class a position belongs to."""
    if position not in POSITIONS: raise ValueError('Unknown position')
    return POSITIONS[position][0]


# One store per login (Jeff 2026-12-22): "Each GM Landing at their store dashboard with no buttons or access to
# other stores. Each Staff Login should also be logged in only to their own store." Owners see every store; the
# Prep Manager runs Bulk for both kitchens (Jeff 2026-12-21), and a read-only login reads the stores it is given.
def many_stores(position, role):
    """Whether a login may hold more than one store."""
    if position is not None: role = role_for(position)
    return role in ('owner', 'readonly') or position == 'BPM'


def can(user, permission):
    """Whether a signed-in user (token payload) has a permission."""
    if permission not in PERMISSIONS: raise ValueError(f'Unknown permission: {permission}')
    user = user or {}
    position = user.get('position')
    if position in POSITIONS and POSITIONS[position][0] == user.get('role'):
        return position in PERMISSIONS[permission]
    return permission in LEGACY.get(user.get('role'), set())
