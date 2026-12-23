import pytest
from rest_framework.test import APIClient

from conftest import _client_for


def _correction_url(task, item):
    return f'/api/inventories/{task.pk}/instance-items/{item.pk}/assignee-correction'


def _instance_task(branch, category, admin_user, department, count=1):
    from apps.assets.models import FixedAsset
    from apps.inventories.models import InventoryInstanceItem, InventoryTask

    category.management_type = 'instance'
    category.save(update_fields=['management_type'])
    task = InventoryTask.objects.create(
        name='实例使用人更正盘点', branch=branch,
        kind=InventoryTask.KIND_INSTANCE, status='in_progress',
        created_by=admin_user, created_by_name=admin_user.name,
    )
    rows = []
    for index in range(count):
        instance = FixedAsset.objects.create(
            item=category,
            内部编号=f'{category.asset_code}-{branch.code}-CORR-{index}',
            当前状态=FixedAsset.STATUS_IN_USE,
            使用人=f'原使用人{index}',
            department=department,
            branch=branch,
        )
        rows.append(InventoryInstanceItem.objects.create(
            task=task, instance=instance, result='matched',
        ))
    return task, rows


@pytest.mark.django_db
class TestInventoryAssigneeCorrection:
    def test_correction_waits_for_approval_and_writes_history(
        self, authenticated_client, branch, category, admin_user, department,
    ):
        from apps.assets.models import FixedAsset, FixedAssetAssigneeChange
        from apps.inventories.models import InventoryInstanceItem

        task, (row,) = _instance_task(branch, category, admin_user, department)
        instance = row.instance
        response = authenticated_client.post(
            _correction_url(task, row),
            {'action': 'save', 'assignee': '新使用人', 'reason': '盘点现场确认'},
            format='json',
        )

        assert response.status_code == 200, response.data
        assert response.data['correction_status'] == 'confirmed'
        assert response.data['assignee_before_snapshot'] == '原使用人0'
        assert response.data['proposed_assignee'] == '新使用人'
        instance.refresh_from_db()
        assert instance.使用人 == '原使用人0'
        assert instance.department_id == department.pk
        assert not FixedAssetAssigneeChange.objects.filter(instance=instance).exists()

        report = authenticated_client.get(f'/api/inventories/{task.pk}/report')
        assert report.status_code == 200
        assert report.data['items'][0]['proposed_assignee'] == '新使用人'

        submitted = authenticated_client.post(f'/api/inventories/{task.pk}/submit', {}, format='json')
        assert submitted.status_code == 200, submitted.data
        instance.refresh_from_db()
        assert instance.使用人 == '原使用人0'

        approved = authenticated_client.post(f'/api/inventories/{task.pk}/approve', {}, format='json')
        assert approved.status_code == 200, approved.data
        instance.refresh_from_db()
        row.refresh_from_db()
        assert instance.使用人 == '新使用人'
        assert instance.department_id == department.pk
        assert row.correction_status == InventoryInstanceItem.CORRECTION_STATUS_APPLIED
        history = FixedAssetAssigneeChange.objects.get(instance=instance)
        assert history.old_assignee == '原使用人0'
        assert history.new_assignee == '新使用人'
        assert history.reason == '盘点现场确认'

    def test_department_required_when_instance_has_none(
        self, authenticated_client, branch, category, admin_user, department,
    ):
        task, (row,) = _instance_task(branch, category, admin_user, department)
        row.instance.department = None
        row.instance.save(update_fields=['department', 'updated_at'])

        response = authenticated_client.post(
            _correction_url(task, row),
            {'action': 'save', 'assignee': '新使用人'},
            format='json',
        )

        assert response.status_code == 400
        row.refresh_from_db()
        assert row.correction_status == 'none'

    def test_instance_outside_task_branch_cannot_be_corrected(
        self, authenticated_client, branch, second_branch, category, admin_user, department,
    ):
        task, (row,) = _instance_task(branch, category, admin_user, department)
        row.instance.branch = second_branch
        row.instance.save(update_fields=['branch', 'updated_at'])

        response = authenticated_client.post(
            _correction_url(task, row),
            {'action': 'save', 'assignee': '新使用人'},
            format='json',
        )

        assert response.status_code == 400
        row.refresh_from_db()
        assert row.correction_status == 'none'

    def test_user_with_inventory_permission_but_no_assignee_permission_is_denied(
        self, branch, category, admin_user, department,
    ):
        from apps.permissions.models import ManagementScope, OperationGrant
        from apps.users.models import User

        task, (row,) = _instance_task(branch, category, admin_user, department)
        user = User.objects.create_user(
            phone='13990004561', name='仅盘点权限', password='test123456',
            role='manager', status='active', branch=branch,
        )
        ManagementScope.objects.create(user=user, branch=branch)
        OperationGrant.objects.create(user=user, code='view_inventory')
        OperationGrant.objects.create(user=user, code='edit_inventory')
        client = _client_for(user)

        response = client.post(
            _correction_url(task, row),
            {'action': 'save', 'assignee': '越权修改', 'department': str(department.pk)},
            format='json',
        )

        assert response.status_code == 403
        row.refresh_from_db()
        assert row.correction_status == 'none'

    def test_stale_snapshot_rolls_back_every_correction(
        self, authenticated_client, branch, category, admin_user, department,
    ):
        from apps.assets.models import FixedAssetAssigneeChange

        task, rows = _instance_task(branch, category, admin_user, department, count=2)
        for index, row in enumerate(rows):
            response = authenticated_client.post(
                _correction_url(task, row),
                {'action': 'save', 'assignee': f'新使用人{index}', 'department': str(department.pk)},
                format='json',
            )
            assert response.status_code == 200, response.data

        rows[1].instance.使用人 = '其他流程已修改'
        rows[1].instance.save(update_fields=['使用人', 'updated_at'])
        authenticated_client.post(f'/api/inventories/{task.pk}/submit', {}, format='json')
        approved = authenticated_client.post(f'/api/inventories/{task.pk}/approve', {}, format='json')

        assert approved.status_code == 400
        task.refresh_from_db()
        assert task.status == 'pending_review'
        rows[0].instance.refresh_from_db()
        assert rows[0].instance.使用人 == '原使用人0'
        assert not FixedAssetAssigneeChange.objects.filter(instance__in=[r.instance for r in rows]).exists()

    def test_approver_without_instance_change_permission_cannot_apply_corrections(
        self, branch, category, admin_user, department,
    ):
        from apps.permissions.models import ManagementScope, OperationGrant
        from apps.users.models import User

        task, (row,) = _instance_task(branch, category, admin_user, department)
        submitter = _client_for(admin_user)
        saved = submitter.post(
            _correction_url(task, row),
            {'action': 'save', 'assignee': '新使用人', 'department': str(department.pk)},
            format='json',
        )
        assert saved.status_code == 200, saved.data
        submitter.post(f'/api/inventories/{task.pk}/submit', {}, format='json')

        reviewer = User.objects.create_user(
            phone='13990004562', name='仅盘点审批权限', password='test123456',
            role='leader', status='active', branch=branch,
        )
        ManagementScope.objects.create(user=reviewer, region=branch.team.region)
        OperationGrant.objects.create(user=reviewer, code='view_inventory')
        OperationGrant.objects.create(user=reviewer, code='review_inventory')
        response = _client_for(reviewer).post(f'/api/inventories/{task.pk}/approve', {}, format='json')

        assert response.status_code == 403
        task.refresh_from_db()
        row.instance.refresh_from_db()
        assert task.status == 'pending_review'
        assert row.instance.使用人 == '原使用人0'

    def test_transfer_occupancy_rolls_back_prior_correction_in_same_approval(
        self, authenticated_client, branch, category, admin_user, department,
    ):
        from apps.assets.models import FixedAssetAssigneeChange
        from apps.transfers.models import Transfer, TransferLine, TransferLineInstance

        task, rows = _instance_task(branch, category, admin_user, department, count=2)
        for index, row in enumerate(rows):
            response = authenticated_client.post(
                _correction_url(task, row),
                {'action': 'save', 'assignee': f'新使用人{index}', 'department': str(department.pk)},
                format='json',
            )
            assert response.status_code == 200, response.data

        from datetime import date

        transfer_values = {
            'action_type': Transfer.ACTION_RETURN,
            'from_branch': branch,
            'to_branch': branch,
        }
        for field in Transfer._meta.fields:
            if field.get_internal_type() == 'DateField' and not field.null:
                transfer_values[field.name] = date.today()
        transfer = Transfer.objects.create(**transfer_values)
        line_values = {'transfer': transfer, 'item': rows[1].instance.item}
        for field in TransferLine._meta.fields:
            if field.get_internal_type() in ('IntegerField', 'PositiveIntegerField'):
                line_values[field.name] = 1
        line = TransferLine.objects.create(**line_values)
        TransferLineInstance.objects.create(line=line, instance=rows[1].instance)
        authenticated_client.post(f'/api/inventories/{task.pk}/submit', {}, format='json')

        response = authenticated_client.post(f'/api/inventories/{task.pk}/approve', {}, format='json')

        assert response.status_code == 400
        task.refresh_from_db()
        assert task.status == 'pending_review'
        for index, row in enumerate(rows):
            row.instance.refresh_from_db()
            assert row.instance.使用人 == f'原使用人{index}'
        assert not FixedAssetAssigneeChange.objects.filter(instance__in=[row.instance for row in rows]).exists()

    @pytest.mark.django_db(transaction=True)
    def test_concurrent_approval_applies_correction_once_on_postgresql(
        self, branch, category, admin_user, department,
    ):
        from concurrent.futures import ThreadPoolExecutor
        from threading import Barrier
        from django.db import close_old_connections, connection
        from apps.assets.models import FixedAssetAssigneeChange

        if connection.vendor != 'postgresql':
            pytest.skip('select_for_update concurrency verification requires PostgreSQL')

        task, (row,) = _instance_task(branch, category, admin_user, department)
        submitter = _client_for(admin_user)
        saved = submitter.post(
            _correction_url(task, row),
            {'action': 'save', 'assignee': '并发新使用人', 'department': str(department.pk)},
            format='json',
        )
        assert saved.status_code == 200, saved.data
        submitted = submitter.post(f'/api/inventories/{task.pk}/submit', {}, format='json')
        assert submitted.status_code == 200, submitted.data

        barrier = Barrier(2)

        def approve_concurrently():
            close_old_connections()
            try:
                from apps.users.models import User
                user = User.objects.get(pk=admin_user.pk)
                client = _client_for(user)
                barrier.wait(timeout=5)
                return client.post(f'/api/inventories/{task.pk}/approve', {}, format='json').status_code
            finally:
                close_old_connections()

        with ThreadPoolExecutor(max_workers=2) as pool:
            statuses = sorted(pool.map(lambda _: approve_concurrently(), range(2)))

        assert statuses == [200, 400]
        task.refresh_from_db()
        row.instance.refresh_from_db()
        assert task.status == 'completed'
        assert row.instance.使用人 == '并发新使用人'
        assert FixedAssetAssigneeChange.objects.filter(instance=row.instance).count() == 1

    def test_recount_retains_correction_and_requires_reconfirmation(
        self, authenticated_client, branch, category, admin_user, department,
    ):
        from apps.inventories.models import InventoryInstanceItem

        task, (row,) = _instance_task(branch, category, admin_user, department)
        authenticated_client.post(
            _correction_url(task, row),
            {'action': 'save', 'assignee': '新使用人', 'department': str(department.pk)},
            format='json',
        )
        authenticated_client.post(f'/api/inventories/{task.pk}/submit', {}, format='json')
        authenticated_client.post(
            f'/api/inventories/{task.pk}/reject', {'reason': '请重新核实'}, format='json',
        )
        recounted = authenticated_client.post(
            f'/api/inventories/{task.pk}/recount', {'reset_scope': 'all'}, format='json',
        )
        assert recounted.status_code == 200, recounted.data
        row.refresh_from_db()
        assert row.proposed_assignee == '新使用人'
        assert row.correction_status == InventoryInstanceItem.CORRECTION_STATUS_NEEDS_REVIEW

        blocked = authenticated_client.post(f'/api/inventories/{task.pk}/submit', {}, format='json')
        assert blocked.status_code == 400
        authenticated_client.post(
            f'/api/inventories/{task.pk}/check-instance',
            {'instanceId': str(row.instance_id), 'found': True}, format='json',
        )
        confirmed = authenticated_client.post(
            _correction_url(task, row), {'action': 'confirm'}, format='json',
        )
        assert confirmed.status_code == 200, confirmed.data
        assert confirmed.data['correction_status'] == 'confirmed'
        submitted = authenticated_client.post(f'/api/inventories/{task.pk}/submit', {}, format='json')
        assert submitted.status_code == 200, submitted.data

    def test_non_matched_instance_cannot_receive_correction(
        self, authenticated_client, branch, category, admin_user, department,
    ):
        from apps.inventories.models import InventoryInstanceItem

        task, (row,) = _instance_task(branch, category, admin_user, department)
        row.result = InventoryInstanceItem.RESULT_CHOICES[1][0]
        row.save(update_fields=['result', 'updated_at'])
        response = authenticated_client.post(
            _correction_url(task, row),
            {'action': 'save', 'assignee': '新使用人'}, format='json',
        )
        assert response.status_code == 400
