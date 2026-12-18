"""Demo stops must not be marked arrived in the future. That is what drew a negative wait on the map."""
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from ingest.demo import arrival_if_past

CT = ZoneInfo("America/Chicago")
NOW = datetime(2026, 12, 17, 15, 0, tzinfo=CT)


def test_a_future_arrival_is_not_recorded():
    assert arrival_if_past(NOW + timedelta(minutes=40), NOW) is None
    assert arrival_if_past(None, NOW) is None


def test_an_arrival_that_already_happened_is_kept():
    then = NOW - timedelta(minutes=24)
    assert arrival_if_past(then, NOW) == then
    assert arrival_if_past(NOW, NOW) == NOW
