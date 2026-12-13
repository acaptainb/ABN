"""Time zone of a US state or Canadian province, for receipts that only print local time.

States split between two zones use the one most truck stops are in; SPLIT lists them so a time check
can allow one extra hour either way.
"""
from __future__ import annotations

from zoneinfo import ZoneInfo

_ZONES = {
    "America/New_York": "CT DC DE FL GA IN KY MA MD ME MI NC NH NJ NY OH PA RI SC VA VT WV ON QC",
    "America/Chicago": "AL AR IA IL KS LA MN MO MS ND NE OK SD TN TX WI MB SK",
    "America/Denver": "CO ID MT NM UT WY AB",
    "America/Phoenix": "AZ",
    "America/Los_Angeles": "CA NV OR WA BC",
    "America/Halifax": "NB NS PE",
    "America/Anchorage": "AK",
    "Pacific/Honolulu": "HI",
}
STATE_TZ = {s: ZoneInfo(z) for z, states in _ZONES.items() for s in states.split()}
SPLIT = frozenset("FL ID IN KS KY MI ND NE OR SD TN TX".split())
CENTRAL = ZoneInfo("America/Chicago")


def tz_for(state) -> ZoneInfo:
    """Local time zone of a state; company time (US Central) when the state is missing or unknown."""
    return STATE_TZ.get(str(state or "").strip().upper(), CENTRAL)
