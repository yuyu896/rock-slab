from io import StringIO

import pytest
from django.core.management import call_command
from django.core.management.base import CommandError
from django.utils import timezone

from apps.assets.models import AssetStock, LedgerAdjustment
from apps.categories.models import Category, ConsumableMigrationRun
from apps.transfers.models import Transfer, TransferLine


COMMAND = 'restore_consumable_migration_adjustments'


def _create_cutover(branch, item, in_use_before=5):
    item.management_type = Category.MANAGEMENT_CONSUMABLE
    item.save(update_fields=['management_type'])

    LedgerAdjustment.objects.create(
        branch=branch,
        item=item,
        目标列=LedgerAdjustment.TARGET_STOCK,
        变动量=in_use_before,
        事由='系统期初',
        is_initial=True,
    )
    transfer = Transfer.objects.create(
        调拨日期=timezone.localdate(),
        调出分公司=branch.name,
        from_branch=branch,
        action_type=Transfer.ACTION_ASSIGN,
        审批状态='已通过',
    )
    Transfer.objects.filter(pk=transfer.pk).update(审批时间=timezone.now())
    TransferLine.objects.create(
        transfer=transfer,
        item=item,
        行号=1,
        数量=in_use_before,
    )
    stock = AssetStock.objects.create(
        branch=branch,
        item=item,
        在用数量=0,
        回收库数量=0,
    )
    cutover_time = timezone.now()
    run = ConsumableMigrationRun.objects.create(
        source_filename='cutover.xlsx',
        source_sha256='a' * 64,
        asset_codes=[item.asset_code],
        snapshot={
            'mode': 'APPLIED',
            'status': '已执行待导出',
            'target_count': 1,
            'impact_rows': [{
                'asset_code': item.asset_code,
                'branch_id': str(branch.pk),
                'management_before': Category.MANAGEMENT_QUANTITY,
                'management_after': Category.MANAGEMENT_CONSUMABLE,
                'in_use_before': in_use_before,
                'in_use_after': 0,
                'recycle_before': 0,
                'recycle_after': 0,
            }],
        },
    )
    ConsumableMigrationRun.objects.filter(pk=run.pk).update(created_at=cutover_time)
    run.refresh_from_db()
    return run, stock


@pytest.mark.django_db
def test_default_run_is_read_only_and_reports_exact_adjustment_plan(branch, category):
    run, stock = _create_cutover(branch, category, in_use_before=5)
    output = StringIO()

    call_command(COMMAND, run_id=str(run.pk), stdout=output)

    assert '只读预演完成' in output.getvalue()
    assert '1 条在用清零凭证' in output.getvalue()
    assert '合计 -5' in output.getvalue()
    assert LedgerAdjustment.objects.count() == 1
    assert LedgerAdjustment.objects.filter(is_initial=False).count() == 0
    stock.refresh_from_db()
    assert stock.在用数量 == 0


@pytest.mark.django_db
def test_apply_requires_matching_run_confirmation(branch, category):
    run, _stock = _create_cutover(branch, category)

    with pytest.raises(CommandError, match='confirm-run-id'):
        call_command(COMMAND, run_id=str(run.pk), apply=True)

    assert LedgerAdjustment.objects.count() == 1
    assert LedgerAdjustment.objects.filter(is_initial=False).count() == 0


@pytest.mark.django_db
def test_apply_restores_journal_without_mutating_stock_and_is_idempotent(branch, category):
    run, stock = _create_cutover(branch, category, in_use_before=5)
    output = StringIO()

    call_command(
        COMMAND,
        run_id=str(run.pk),
        apply=True,
        confirm_run_id=str(run.pk),
        stdout=output,
    )

    adjustment = LedgerAdjustment.objects.filter(is_initial=False).get()
    assert adjustment.item == category
    assert adjustment.branch == branch
    assert adjustment.目标列 == LedgerAdjustment.TARGET_IN_USE
    assert adjustment.变动量 == -5
    assert str(run.pk) in adjustment.事由
    assert adjustment.经办人姓名 == '系统维护'
    stock.refresh_from_db()
    assert stock.在用数量 == 0

    second_output = StringIO()
    call_command(
        COMMAND,
        run_id=str(run.pk),
        apply=True,
        confirm_run_id=str(run.pk),
        stdout=second_output,
    )
    assert LedgerAdjustment.objects.count() == 2
    assert LedgerAdjustment.objects.filter(is_initial=False).count() == 1
    assert '已存在，未重复写入' in second_output.getvalue()

    check_output = StringIO()
    call_command('check_ledger_consistency', stdout=check_output)
    assert '台账对账零差异' in check_output.getvalue()


@pytest.mark.django_db
def test_refuses_when_current_stock_or_transfer_snapshot_does_not_match(branch, category):
    run, stock = _create_cutover(branch, category, in_use_before=5)
    stock.在用数量 = 1
    stock.save(update_fields=['在用数量'])

    with pytest.raises(CommandError, match='当前在用或回收余额非零'):
        call_command(COMMAND, run_id=str(run.pk))
    assert LedgerAdjustment.objects.count() == 1
    assert LedgerAdjustment.objects.filter(is_initial=False).count() == 0

    stock.在用数量 = 0
    stock.save(update_fields=['在用数量'])
    snapshot = run.snapshot
    snapshot['impact_rows'][0]['in_use_before'] = 4
    run.snapshot = snapshot
    run.save(update_fields=['snapshot'])

    with pytest.raises(CommandError, match='流水与迁移快照逐行不一致'):
        call_command(COMMAND, run_id=str(run.pk))
    assert LedgerAdjustment.objects.count() == 1
    assert LedgerAdjustment.objects.filter(is_initial=False).count() == 0

    snapshot['impact_rows'][0]['in_use_before'] = 5
    run.snapshot = snapshot
    run.save(update_fields=['snapshot'])
    LedgerAdjustment.objects.create(
        branch=branch,
        item=category,
        目标列=LedgerAdjustment.TARGET_IN_USE,
        变动量=1,
        事由='其他调整',
    )
    with pytest.raises(CommandError, match='存在其他在用调整凭证'):
        call_command(COMMAND, run_id=str(run.pk))
