"""Restore missing journal entries recorded by a completed consumable cutover."""
from collections import Counter

from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from django.core.exceptions import ValidationError

from apps.assets.management.commands.check_ledger_consistency import (
    EFFECTIVE_TRANSFER_STATUSES,
    _line_plan_by_management_type,
)
from apps.assets.models import AssetStock, LedgerAdjustment
from apps.categories.models import Category, ConsumableMigrationRun
from apps.organizations.models import Branch
from apps.transfers.models import Transfer


RESTORE_REASON = '补录切换清零在用余额历史凭证'


class Command(BaseCommand):
    help = '从已完成的消耗品迁移快照恢复缺失的在用清零凭证，不修改台账余额'

    def add_arguments(self, parser):
        parser.add_argument('--run-id', required=True, help='已完成的消耗品迁移运行 UUID')
        parser.add_argument('--apply', action='store_true', help='写入缺失的历史调整凭证')
        parser.add_argument('--confirm-run-id', help='与 --run-id 相同的确认值')

    def handle(self, *args, **options):
        run_id = options['run_id']
        if options['apply'] and options.get('confirm_run_id') != run_id:
            raise CommandError('--apply 必须同时提供与 --run-id 完全一致的 --confirm-run-id')

        if not options['apply']:
            run = self._get_run(run_id)
            entries, already_restored = self._build_plan(run)
            self._report_plan(run, entries, already_restored, applied=False)
            return

        with transaction.atomic():
            run = self._get_run(run_id, lock=True)
            preview_entries, _already_restored = self._build_plan(run)
            branch_ids = sorted({entry['branch_id'] for entry in preview_entries})
            item_ids = sorted({entry['item_id'] for entry in preview_entries})
            list(Branch.objects.select_for_update().filter(pk__in=branch_ids).order_by('pk'))
            list(Category.objects.select_for_update().filter(pk__in=item_ids).order_by('pk'))
            list(
                AssetStock.objects.select_for_update()
                .filter(branch_id__in=branch_ids, item_id__in=item_ids)
                .order_by('branch_id', 'item_id')
            )
            entries, already_restored = self._build_plan(run)
            if not already_restored:
                LedgerAdjustment.objects.bulk_create([
                    LedgerAdjustment(
                        branch_id=entry['branch_id'],
                        item_id=entry['item_id'],
                        目标列=LedgerAdjustment.TARGET_IN_USE,
                        变动量=-entry['in_use_before'],
                        事由=self._restore_reason(run),
                        经办人姓名='系统维护',
                    )
                    for entry in entries
                ])

        self._report_plan(run, entries, already_restored, applied=not already_restored)

    @staticmethod
    def _get_run(run_id, lock=False):
        runs = ConsumableMigrationRun.objects
        if lock:
            runs = runs.select_for_update()
        try:
            return runs.get(pk=run_id)
        except (ConsumableMigrationRun.DoesNotExist, ValueError, ValidationError) as exc:
            raise CommandError(f'找不到有效的消耗品迁移运行记录：{run_id}') from exc

    def _build_plan(self, run):
        if run.status not in (
            ConsumableMigrationRun.STATUS_APPLIED,
            ConsumableMigrationRun.STATUS_REPORTED,
        ):
            raise CommandError('迁移运行状态不是已执行或已报告，不能恢复凭证')

        snapshot = run.snapshot
        if not isinstance(snapshot, dict) or snapshot.get('mode') != 'APPLIED':
            raise CommandError('迁移记录没有可用于恢复的已执行快照')
        snapshot_rows = snapshot.get('impact_rows')
        if not isinstance(snapshot_rows, list):
            raise CommandError('迁移快照缺少影响行，不能恢复凭证')

        codes = set(run.asset_codes or [])
        if not codes:
            raise CommandError('迁移记录没有品目编号')
        if len(codes) != snapshot.get('target_count'):
            raise CommandError('迁移记录的品目编号数量与快照不一致')

        entries_by_key = {}
        for row in snapshot_rows:
            amount = row.get('in_use_before', 0)
            if not isinstance(amount, int) or isinstance(amount, bool) or amount < 0:
                raise CommandError('迁移快照含无效的在用余额')
            if amount == 0:
                continue

            code = row.get('asset_code')
            branch_id = row.get('branch_id')
            key = (str(branch_id), code)
            if (
                not code
                or code not in codes
                or not branch_id
                or row.get('management_before') != Category.MANAGEMENT_QUANTITY
                or row.get('management_after') != Category.MANAGEMENT_CONSUMABLE
                or row.get('in_use_after') != 0
                or row.get('recycle_after') != 0
                or key in entries_by_key
            ):
                raise CommandError('迁移快照含重复或不一致的切换余额，不能自动恢复')
            entries_by_key[key] = amount

        if not entries_by_key:
            raise CommandError('迁移快照没有非零在用余额需要恢复')

        items = {
            item.asset_code: item
            for item in Category.objects.filter(asset_code__in=codes)
        }
        if set(items) != codes or any(
            item.management_type != Category.MANAGEMENT_CONSUMABLE
            for item in items.values()
        ):
            raise CommandError('迁移品目的当前管理方式与快照不符')

        branches = {
            str(branch.pk): branch
            for branch in Branch.objects.filter(pk__in={key[0] for key in entries_by_key})
        }
        if set(branches) != {key[0] for key in entries_by_key}:
            raise CommandError('迁移快照引用了不存在的分公司')

        stocks = {
            (str(stock.branch_id), stock.item.asset_code): stock
            for stock in AssetStock.objects.filter(
                item__asset_code__in=codes,
            ).select_related('item')
        }
        for key in entries_by_key:
            stock = stocks.get(key)
            if stock is None or any(
                getattr(stock, column) != 0
                for column in (
                    LedgerAdjustment.TARGET_IN_USE,
                    LedgerAdjustment.TARGET_RECYCLE,
                )
            ):
                raise CommandError('迁移影响行的当前在用或回收余额非零，停止自动恢复')

        zero_balance_columns = {
            LedgerAdjustment.TARGET_IN_USE: 0,
            LedgerAdjustment.TARGET_RECYCLE: 0,
        }
        if AssetStock.objects.filter(item__asset_code__in=codes).exclude(
            **zero_balance_columns,
        ).exists():
            raise CommandError('迁移品目仍有非零在用或回收余额，停止自动恢复')

        restore_reason = self._restore_reason(run)
        if LedgerAdjustment.objects.filter(
            item__asset_code__in=codes,
            目标列=LedgerAdjustment.TARGET_IN_USE,
        ).exclude(事由=restore_reason).exists():
            raise CommandError('迁移品目存在其他在用调整凭证，停止自动恢复')

        self._validate_assignment_replay(run, codes, entries_by_key)

        existing = list(LedgerAdjustment.objects.filter(
            事由=restore_reason,
        ).values('branch_id', 'item_id', '目标列', '变动量'))
        if existing:
            expected = {
                (branches[branch_id].pk, items[code].pk): -amount
                for (branch_id, code), amount in entries_by_key.items()
            }
            actual = Counter()
            for row in existing:
                if row['目标列'] != LedgerAdjustment.TARGET_IN_USE:
                    raise CommandError('已存在目标列不符的恢复凭证，停止重复写入')
                actual[(row['branch_id'], row['item_id'])] += row['变动量']
            if len(existing) == len(expected) and actual == expected:
                return [], True
            raise CommandError('已存在部分或不一致的恢复凭证，停止重复写入')

        return [
            {
                'branch_id': branches[branch_id].pk,
                'item_id': items[code].pk,
                'asset_code': code,
                'in_use_before': amount,
            }
            for (branch_id, code), amount in sorted(entries_by_key.items())
        ], False

    @staticmethod
    def _validate_assignment_replay(run, codes, snapshot_balances):
        initial = LedgerAdjustment.objects.filter(is_initial=True).order_by('created_at').first()
        transfers = Transfer.objects.filter(
            审批状态__in=EFFECTIVE_TRANSFER_STATUSES,
            action_type=Transfer.ACTION_ASSIGN,
            审批时间__lt=run.created_at,
            lines__item__asset_code__in=codes,
        ).distinct().select_related('from_branch', 'to_branch').prefetch_related('lines__item')
        if initial:
            transfers = transfers.filter(created_at__gte=initial.created_at)

        missing_approval = Transfer.objects.filter(
            审批状态__in=EFFECTIVE_TRANSFER_STATUSES,
            action_type=Transfer.ACTION_ASSIGN,
            审批时间__isnull=True,
            created_at__lt=run.created_at,
            lines__item__asset_code__in=codes,
        ).exists()
        if missing_approval:
            raise CommandError('切换前存在缺少审批时间的领用单，停止自动恢复')

        replayed = Counter()
        for transfer in transfers:
            for line in transfer.lines.all():
                if line.item.asset_code not in codes:
                    continue
                plan = _line_plan_by_management_type(
                    transfer,
                    line,
                    Category.MANAGEMENT_QUANTITY,
                )
                for branch, item, column, delta in plan:
                    if branch and column == LedgerAdjustment.TARGET_IN_USE:
                        replayed[(str(branch.pk), item.asset_code)] += delta

        normalized_replay = {
            key: amount for key, amount in replayed.items() if amount
        }
        if normalized_replay != snapshot_balances:
            raise CommandError('切换前领用流水与迁移快照逐行不一致，停止自动恢复')

    @staticmethod
    def _restore_reason(run):
        return f'消耗品迁移 {run.pk}：{RESTORE_REASON}'

    def _report_plan(self, run, entries, already_restored, applied):
        if already_restored:
            self.stdout.write(self.style.SUCCESS(
                f'迁移 {run.pk} 的 {run.snapshot.get("target_count", 0)} 个品目恢复凭证已存在，未重复写入'
            ))
            return

        total = sum(entry['in_use_before'] for entry in entries)
        action = '已补录' if applied else '只读预演'
        self.stdout.write(self.style.SUCCESS(
            f'{action}完成：迁移 {run.pk}，{len(entries)} 条在用清零凭证，'
            f'合计 {-total}；AssetStock 余额未修改'
        ))
