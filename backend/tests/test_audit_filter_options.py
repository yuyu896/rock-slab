"""HTTP contract tests for the administrator-only audit filter catalog."""

import pytest
from rest_framework import status

from apps.audit.models import AuditLog


FILTER_OPTIONS_URL = '/api/audit/filter_options/'


@pytest.mark.django_db
class TestAuditFilterOptions:
    def test_returns_known_extended_actions_and_stable_labels(self, authenticated_client):
        response = authenticated_client.get(FILTER_OPTIONS_URL)

        assert response.status_code == status.HTTP_200_OK
        body = response.json()
        assert set(body) == {'actions', 'resources'}
        assert all(set(item) == {'value', 'label'} for group in body.values() for item in group)
        actions = body['actions']
        action_codes = [item['value'] for item in actions]
        action_labels = {item['value']: item['label'] for item in actions}

        assert len(action_codes) == len(set(action_codes))
        assert action_codes[:10] == [code for code, _ in AuditLog.ACTION_CHOICES]
        assert action_labels['change_password'] == '修改密码'
        assert action_labels['submit'] == '提交'
        assert action_labels['rematch'] == '重新对账'
        assert action_labels['logout'] == '登出'
        assert authenticated_client.get(FILTER_OPTIONS_URL).json() == body

    def test_includes_every_resource_and_unknown_historical_code(self, authenticated_client):
        resource_codes = [
            'UncataloguedResourceZ',
            'Asset',
            'UncataloguedResourceA',
            *[f'HistoricalResource{number:02d}' for number in range(28)],
        ]
        for index, resource_type in enumerate(resource_codes):
            AuditLog.objects.create(
                action='historical_action_z' if index == 0 else 'create',
                resource_type=resource_type,
            )
        AuditLog.objects.create(action='historical_action_a', resource_type='')

        response = authenticated_client.get(FILTER_OPTIONS_URL)

        assert response.status_code == status.HTTP_200_OK
        resources = response.data['resources']
        values = [item['value'] for item in resources]
        labels = {item['value']: item['label'] for item in resources}
        assert len(values) == len(set(values))
        assert set(resource_codes).issubset(values)
        assert values.index('Asset') < values.index('HistoricalResource00')
        known_resource_codes = {
            'Asset', 'AssetStock', 'FixedAsset', 'LedgerAdjustment', 'Transfer',
            'InventoryTask', 'ReconciliationTask', 'ReconciliationIssue', 'User',
            'user_authorization', 'position_permission_baseline', 'Token',
        }
        dynamic_resources = [value for value in values if value not in known_resource_codes]
        assert dynamic_resources == sorted(set(resource_codes) - known_resource_codes)
        assert labels['UncataloguedResourceA'] == 'UncataloguedResourceA'
        assert labels['Asset'] == '资产'

        actions = response.data['actions']
        action_values = [item['value'] for item in actions]
        dynamic_values = [
            value for value in action_values
            if value not in dict(AuditLog.ACTION_CHOICES)
            and value not in {
                'change_password', 'purchase', 'assign', 'transfer', 'recovery',
                'inbound_reject', 'submit', 'resubmit', 'withdraw', 'start',
                'cancel', 'rematch',
            }
        ]
        assert dynamic_values == ['historical_action_a', 'historical_action_z']
        action_labels = {item['value']: item['label'] for item in actions}
        assert action_labels['historical_action_a'] == 'historical_action_a'
        assert action_labels['historical_action_z'] == 'historical_action_z'

    def test_filter_values_remain_exact_original_codes(self, authenticated_client):
        matching = AuditLog.objects.create(
            action='change_password', resource_type='user_authorization',
        )
        AuditLog.objects.create(action='change_password', resource_type='User')
        AuditLog.objects.create(action='submit', resource_type='user_authorization')

        options = authenticated_client.get(FILTER_OPTIONS_URL)
        response = authenticated_client.get('/api/audit/', {
            'action': 'change_password',
            'resource_type': 'user_authorization',
        })

        assert options.status_code == status.HTTP_200_OK
        assert {'value': 'change_password', 'label': '修改密码'} in options.data['actions']
        assert {'value': 'user_authorization', 'label': '用户授权'} in options.data['resources']
        assert response.status_code == status.HTTP_200_OK
        assert response.data['count'] == 1
        assert response.data['results'][0]['id'] == str(matching.id)
        assert response.data['results'][0]['action'] == 'change_password'
        assert response.data['results'][0]['action_display'] == '修改密码'

    def test_list_and_detail_use_the_same_known_action_label(self, authenticated_client):
        log = AuditLog.objects.create(
            action='change_password', resource_type='User', resource_name='测试员工',
        )

        list_response = authenticated_client.get('/api/audit/', {'action': 'change_password'})
        detail_response = authenticated_client.get(f'/api/audit/{log.id}/')

        assert list_response.status_code == status.HTTP_200_OK
        assert detail_response.status_code == status.HTTP_200_OK
        assert list_response.data['results'][0]['action_display'] == '修改密码'
        assert detail_response.data['action_display'] == '修改密码'

    def test_rendered_resource_distribution_exposes_the_original_code(self, authenticated_client):
        AuditLog.objects.create(action='update', resource_type='ReconciliationTask')

        response = authenticated_client.get('/api/audit/by_resource/', HTTP_ACCEPT='application/json')

        assert response.status_code == status.HTTP_200_OK
        assert {'resourceType': 'ReconciliationTask', 'count': 1} in response.json()

    def test_unknown_historical_action_keeps_its_code_as_label(self, authenticated_client):
        log = AuditLog.objects.create(
            action='legacy_custom_action', resource_type='Asset',
        )

        response = authenticated_client.get(FILTER_OPTIONS_URL)
        detail = authenticated_client.get(f'/api/audit/{log.id}/')

        assert response.status_code == status.HTTP_200_OK
        action = next(item for item in response.data['actions'] if item['value'] == log.action)
        assert action['label'] == log.action
        assert detail.data['action_display'] == log.action

    @pytest.mark.parametrize(
        ('client_fixture', 'expected_status'),
        [('staff_client', status.HTTP_403_FORBIDDEN), ('manager_client', status.HTTP_403_FORBIDDEN)],
    )
    def test_non_admins_cannot_read_codes_from_any_scope(
        self, request, client_fixture, expected_status,
    ):
        AuditLog.objects.create(action='private_historical_action', resource_type='PrivateResource')
        response = request.getfixturevalue(client_fixture).get(FILTER_OPTIONS_URL)

        assert response.status_code == expected_status
        assert 'actions' not in response.data
        assert 'resources' not in response.data

    def test_anonymous_user_cannot_read_filter_options(self, api_client):
        response = api_client.get(FILTER_OPTIONS_URL)
        assert response.status_code == status.HTTP_401_UNAUTHORIZED
        assert 'actions' not in response.data
        assert 'resources' not in response.data
