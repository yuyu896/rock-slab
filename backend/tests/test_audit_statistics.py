"""HTTP contract tests for audit statistics and their Beijing calendar window."""

from datetime import UTC, datetime

import pytest
from rest_framework import status

from apps.audit.models import AuditLog


STATISTICS_URL = '/api/audit/statistics/'
BY_ACTION_URL = '/api/audit/by_action/'
BY_RESOURCE_URL = '/api/audit/by_resource/'
FIXED_NOW = datetime(2026, 12, 9, 4, 0, tzinfo=UTC)


@pytest.fixture
def fixed_audit_time(monkeypatch):
    from apps.audit import views

    monkeypatch.setattr(views.timezone, 'now', lambda: FIXED_NOW)


def _log_at(*, created_at, action='create', resource_type='Asset', is_success=True):
    log = AuditLog.objects.create(
        action=action,
        resource_type=resource_type,
        is_success=is_success,
    )
    AuditLog.objects.filter(pk=log.pk).update(created_at=created_at)
    return log


def _clear_fixture_audit_logs():
    # authenticated_client creates an expiring token and its login signal writes a log.
    AuditLog.objects.all().delete()


@pytest.mark.django_db
class TestAuditStatistics:
    def test_statistics_use_beijing_half_open_window_and_fill_all_seven_days(
        self, authenticated_client, monkeypatch,
    ):
        from apps.audit import views

        _clear_fixture_audit_logs()
        monkeypatch.setattr(views.timezone, 'now', lambda: FIXED_NOW)
        _log_at(created_at=datetime(2026, 12, 2, 15, 59, 59, 999999, tzinfo=UTC))
        _log_at(created_at=datetime(2026, 12, 2, 16, 0, tzinfo=UTC))
        _log_at(created_at=datetime(2026, 12, 3, 2, 0, tzinfo=UTC), is_success=False)
        _log_at(created_at=datetime(2026, 12, 3, 3, 0, tzinfo=UTC))
        _log_at(created_at=datetime(2026, 12, 9, 15, 59, 59, 999999, tzinfo=UTC), is_success=False)
        _log_at(created_at=datetime(2026, 12, 9, 16, 0, tzinfo=UTC))

        response = authenticated_client.get(
            STATISTICS_URL,
            {'action': 'unmatched', 'start_date': '1900-01-01', 'is_success': 'false'},
            HTTP_ACCEPT='application/json',
        )

        assert response.status_code == status.HTTP_200_OK
        assert response.headers['Content-Type'].startswith('application/json')
        data = response.json()
        assert len(data) == 7
        assert [item['date'] for item in data] == [
            '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06',
            '2026-12-07', '2026-12-08', '2026-12-09',
        ]
        assert data == [
            {'date': '2026-12-03', 'total': 3, 'success': 2, 'failed': 1},
            {'date': '2026-12-04', 'total': 0, 'success': 0, 'failed': 0},
            {'date': '2026-12-05', 'total': 0, 'success': 0, 'failed': 0},
            {'date': '2026-12-06', 'total': 0, 'success': 0, 'failed': 0},
            {'date': '2026-12-07', 'total': 0, 'success': 0, 'failed': 0},
            {'date': '2026-12-08', 'total': 0, 'success': 0, 'failed': 0},
            {'date': '2026-12-09', 'total': 1, 'success': 0, 'failed': 1},
        ]

    def test_statistics_returns_seven_zero_days_when_window_is_empty(
        self, authenticated_client, monkeypatch,
    ):
        from apps.audit import views

        _clear_fixture_audit_logs()
        monkeypatch.setattr(views.timezone, 'now', lambda: FIXED_NOW)

        response = authenticated_client.get(STATISTICS_URL, HTTP_ACCEPT='application/json')

        assert response.status_code == status.HTTP_200_OK
        assert response.json() == [
            {'date': f'2026-12-{day:02d}', 'total': 0, 'success': 0, 'failed': 0}
            for day in range(3, 10)
        ]

    @pytest.mark.parametrize('active_timezone', ['UTC', 'America/New_York'])
    def test_statistics_do_not_depend_on_active_timezone(
        self, authenticated_client, monkeypatch, active_timezone,
    ):
        from django.utils import timezone
        from apps.audit import views

        _clear_fixture_audit_logs()
        monkeypatch.setattr(views.timezone, 'now', lambda: FIXED_NOW)
        _log_at(created_at=datetime(2026, 12, 2, 16, 0, tzinfo=UTC))
        _log_at(created_at=datetime(2026, 12, 9, 15, 59, 59, 999999, tzinfo=UTC))

        with timezone.override(active_timezone):
            response = authenticated_client.get(STATISTICS_URL, HTTP_ACCEPT='application/json')

        assert response.status_code == status.HTTP_200_OK
        data = response.json()
        assert len(data) == 7
        assert data[0] == {'date': '2026-12-03', 'total': 1, 'success': 1, 'failed': 0}
        assert data[-1] == {'date': '2026-12-09', 'total': 1, 'success': 1, 'failed': 0}

    def test_distribution_endpoints_ignore_list_filters_and_stably_sort_ties(
        self, authenticated_client, fixed_audit_time,
    ):
        _clear_fixture_audit_logs()
        for action in ('beta', 'alpha'):
            _log_at(created_at=FIXED_NOW, action=action, resource_type='SharedResource')
            _log_at(created_at=FIXED_NOW, action=action, resource_type='SharedResource')
        for resource_type in ('B-resource', 'A-resource'):
            _log_at(created_at=FIXED_NOW, action='largest', resource_type=resource_type)
        for index in range(22):
            _log_at(
                created_at=FIXED_NOW,
                action='largest',
                resource_type=f'Resource-{index:02d}',
            )
        for _ in range(25):
            _log_at(
                created_at=datetime(2026, 12, 2, 15, 59, 59, tzinfo=UTC),
                action='historically_largest',
                resource_type='HistoricallyLargestResource',
            )

        action_response = authenticated_client.get(
            BY_ACTION_URL,
            {'action': 'does-not-exist', 'start_date': '1900-01-01'},
            HTTP_ACCEPT='application/json',
        )
        resource_response = authenticated_client.get(
            BY_RESOURCE_URL,
            {'resource_type': 'does-not-exist', 'end_date': '1900-01-01'},
            HTTP_ACCEPT='application/json',
        )

        assert action_response.status_code == status.HTTP_200_OK
        actions = action_response.json()
        assert [(item['action'], item['count']) for item in actions] == [
            ('largest', 24),
            ('alpha', 2),
            ('beta', 2),
        ]

        assert resource_response.status_code == status.HTTP_200_OK
        resources = resource_response.json()
        assert len(resources) == 20
        assert resources[0] == {'resourceType': 'SharedResource', 'count': 4}
        assert resources[1] == {'resourceType': 'A-resource', 'count': 1}
        assert resources[2] == {'resourceType': 'B-resource', 'count': 1}
        assert [item['resourceType'] for item in resources[3:]] == [
            f'Resource-{index:02d}' for index in range(17)
        ]

    @pytest.mark.parametrize('endpoint, code_field', [
        (BY_ACTION_URL, 'action'),
        (BY_RESOURCE_URL, 'resourceType'),
    ])
    @pytest.mark.parametrize('active_timezone', ['Asia/Shanghai', 'UTC', 'America/New_York'])
    def test_distribution_endpoints_use_same_beijing_window_as_trend(
        self, authenticated_client, fixed_audit_time, endpoint, code_field, active_timezone,
    ):
        from django.utils import timezone

        _clear_fixture_audit_logs()
        for created_at in (
            datetime(2026, 12, 2, 16, 0, tzinfo=UTC),
            FIXED_NOW,
            datetime(2026, 12, 9, 15, 59, 59, 999999, tzinfo=UTC),
        ):
            _log_at(created_at=created_at, action='inside', resource_type='inside')
        for created_at in (
            datetime(2026, 12, 2, 15, 59, 59, 999999, tzinfo=UTC),
            datetime(2026, 12, 9, 16, 0, tzinfo=UTC),
        ):
            _log_at(created_at=created_at, action='outside', resource_type='outside')

        with timezone.override(active_timezone):
            response = authenticated_client.get(endpoint, HTTP_ACCEPT='application/json')
            trend_response = authenticated_client.get(STATISTICS_URL, HTTP_ACCEPT='application/json')

        assert response.status_code == status.HTTP_200_OK
        assert response.json() == [{code_field: 'inside', 'count': 3}]
        assert trend_response.status_code == status.HTTP_200_OK
        assert sum(day['total'] for day in trend_response.json()) == 3

    @pytest.mark.parametrize('endpoint', [BY_ACTION_URL, BY_RESOURCE_URL])
    def test_distribution_endpoints_return_empty_when_only_old_logs_exist(
        self, authenticated_client, fixed_audit_time, endpoint,
    ):
        _clear_fixture_audit_logs()
        _log_at(created_at=datetime(2026, 12, 2, 15, 59, 59, 999999, tzinfo=UTC))

        response = authenticated_client.get(endpoint, HTTP_ACCEPT='application/json')

        assert response.status_code == status.HTTP_200_OK
        assert response.json() == []

    @pytest.mark.parametrize('endpoint', [STATISTICS_URL, BY_ACTION_URL, BY_RESOURCE_URL])
    def test_statistics_endpoints_remain_admin_only(
        self, api_client, staff_client, endpoint,
    ):
        anonymous_response = api_client.get(endpoint)
        staff_response = staff_client.get(endpoint)

        assert anonymous_response.status_code == status.HTTP_401_UNAUTHORIZED
        assert staff_response.status_code == status.HTTP_403_FORBIDDEN
