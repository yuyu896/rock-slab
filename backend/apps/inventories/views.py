from django.utils import timezone
from django.db.models import Case, Count, F, IntegerField, Q, When
from django.db import transaction
from rest_framework import viewsets, status
from rest_framework.decorators import action
from rest_framework.parsers import MultiPartParser
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.exceptions import PermissionDenied, ValidationError
from core.pagination import StandardPagination
from core.permissions import DataScopeMixin, validate_branches_in_scope
from apps.permissions.permissions import OperationPermission
from apps.audit.decorators import audit_log
from apps.organizations.models import Branch
from .models import (
    InventoryTask, InventoryItem, InventoryInstanceItem, InventoryCheck,
    INVENTORY_LOCKED_STATUSES, lock_branch_inventory_rows,
)
from .serializers import (
    InventoryTaskSerializer,
    InventoryItemSerializer,
    InventoryInstanceItemSerializer,
    InventoryCheckSerializer,
    CheckItemSerializer,
    CheckInstanceSerializer,
    AssigneeCorrectionSerializer,
    RejectSerializer,
    RecountSerializer,
)
from .filters import InventoryTaskFilterSet
from .services import generate_variance_adjustments, task_target_column
from .authorization import can_approve_inventory


def generate_task_checklist(task):
    """生成应盘清单（inventory-checklist-integrity：start 于状态转换事务内调用，幂等）。

    台账盘=非实例管理品目台账行（应盘=总量三列合计，条件=任一列>0，
    inventory-scope-rework 语义）；实例盘=全部非退役实例快照（一台一行）。
    """
    if task.is_instance_inventory:
        from apps.assets.models import FixedAsset
        qs = FixedAsset.objects.select_related('item', 'department').filter(
            branch=task.branch,
        ).exclude(当前状态=FixedAsset.STATUS_RETIRED)
        if task.category:
            qs = qs.filter(item__asset_category=task.category.asset_category)
        for instance in qs:
            InventoryInstanceItem.objects.get_or_create(task=task, instance=instance)
        return
    from apps.assets.models import AssetStock
    from django.db.models import Q
    qs = AssetStock.objects.select_related('item').exclude(
        item__management_type='instance',
    ).filter(
        Q(在库数量__gt=0) | Q(在用数量__gt=0) | Q(回收库数量__gt=0),
    )
    if task.branch:
        qs = qs.filter(branch=task.branch)
    if task.category:
        qs = qs.filter(item__asset_category=task.category.asset_category)
    for stock in qs:
        InventoryItem.objects.get_or_create(
            task=task, stock=stock,
            defaults={'expected_qty': stock.总量},
        )


def stock_task_checklist_matches_current_scope(task):
    """Return whether a rejected ledger task still describes the live ledger."""
    from apps.assets.models import AssetStock

    stocks_qs = AssetStock.objects.all().exclude(
        item__management_type='instance',
    ).filter(
        Q(在库数量__gt=0) | Q(在用数量__gt=0) | Q(回收库数量__gt=0),
    )
    if task.branch_id:
        stocks_qs = stocks_qs.filter(branch_id=task.branch_id)
    if task.category:
        stocks_qs = stocks_qs.filter(item__asset_category=task.category.asset_category)
    current_scope = {
        stock.pk: stock.总量
        for stock in stocks_qs.order_by('pk')
    }
    existing_scope = dict(task.items.values_list('stock_id', 'expected_qty'))
    return current_scope == existing_scope


class InventoryTaskViewSet(DataScopeMixin, viewsets.ModelViewSet):
    queryset = InventoryTask.objects.select_related(
        'branch', 'category', 'created_by', 'rejected_by',
    ).all()
    serializer_class = InventoryTaskSerializer
    filterset_class = InventoryTaskFilterSet

    @staticmethod
    def _active_branch_inventory_exists(task):
        active = InventoryTask.objects.filter(status__in=INVENTORY_LOCKED_STATUSES).exclude(pk=task.pk)
        if task.branch_id:
            active = active.filter(Q(branch_id=task.branch_id) | Q(branch__isnull=True))
        return active.exists()

    @staticmethod
    def _empty_scope_detail(task):
        kind_desc = (
            '实例盘=分公司实例档案（在库+在用）' if task.is_instance_inventory
            else '台账盘=非实例管理品目台账行'
        )
        return (
            f'开始失败：盘点范围内无可盘对象（{kind_desc}）。'
            f'请核对分公司/类目范围后开始，或确认该范围确无资产'
        )
    permission_classes = [IsAuthenticated, OperationPermission]
    pagination_class = StandardPagination
    scope_branch_field = 'branch'
    required_operations = {
        'list': 'view_inventory',
        'retrieve': 'view_inventory',
        'checks': 'view_inventory',
        'progress': 'view_inventory',
        'report': 'view_inventory',
        'export_report': 'view_inventory',
        'create': 'edit_inventory',
        'update': 'edit_inventory',
        'partial_update': 'edit_inventory',
        'destroy': 'edit_inventory',
        'start': 'edit_inventory',
        'check': 'edit_inventory',
        'check_instance': 'edit_inventory',
        'assignee_correction': ('edit_inventory', 'change_instance_assignee'),
        'submit': 'edit_inventory',
        'approve': 'review_inventory',
        'reject': 'review_inventory',
        'recount': 'edit_inventory',
        'cancel': 'edit_inventory',
        'scan_items': 'edit_inventory',
        'download_template': 'edit_inventory',
        'import_result': 'edit_inventory',
    }

    def get_queryset(self):
        qs = super().get_queryset()
        qs = self.get_scoped_queryset(qs)
        # 移动任务列表需要展示真实进度。把两种清单的计数一次性注入，
        # 避免序列化每条任务时触发 N+1 查询。
        qs = qs.annotate(
            mobile_stock_total=Count('items', distinct=True),
            mobile_stock_checked=Count(
                'items',
                filter=Q(items__result__in=['matched', 'surplus', 'missing']),
                distinct=True,
            ),
            mobile_instance_total=Count('instance_items', distinct=True),
            mobile_instance_checked=Count(
                'instance_items',
                filter=Q(instance_items__result__in=['matched', 'missing']),
                distinct=True,
            ),
        ).annotate(
            mobile_total_count=Case(
                When(kind=InventoryTask.KIND_INSTANCE, then=F('mobile_instance_total')),
                default=F('mobile_stock_total'),
                output_field=IntegerField(),
            ),
            mobile_checked_count=Case(
                When(kind=InventoryTask.KIND_INSTANCE, then=F('mobile_instance_checked')),
                default=F('mobile_stock_checked'),
                output_field=IntegerField(),
            ),
        )
        if self.request.query_params.get('branchId') and not self.request.user.can('view_organizations'):
            raise PermissionDenied('按分公司筛选盘点任务需要查看组织架构权限')
        return qs

    def _require_review_assignment(self, task):
        user = self.request.user
        if not can_approve_inventory(user, task):
            raise PermissionDenied('您没有权限审批该数据范围内的盘点任务')

    def perform_create(self, serializer):
        # 越权校验：盘点目标分公司必须在操作者授权范围内（admin 豁免）
        validate_branches_in_scope(self.request.user, serializer.validated_data.get('branch'))
        serializer.save(created_by=self.request.user, created_by_name=self.request.user.name)

    @staticmethod
    def _require_pending_task(task, operation):
        if task.status != 'pending':
            raise ValidationError({'detail': f'仅待执行的盘点任务可以{operation}'})

    def perform_update(self, serializer):
        with transaction.atomic():
            task = InventoryTask.objects.select_for_update().get(pk=serializer.instance.pk)
            self._require_pending_task(task, '编辑')
            serializer.instance = task
            serializer.save()

    def perform_destroy(self, instance):
        with transaction.atomic():
            task = InventoryTask.objects.select_for_update().get(pk=instance.pk)
            self._require_pending_task(task, '删除')
            task.delete()

    @staticmethod
    def _lock_branch_inventory_barrier(task):
        lock_branch_inventory_rows([task.branch_id] if task.branch_id else None)

    @staticmethod
    def _active_branch_inventory_exists(task):
        active = InventoryTask.objects.filter(status__in=INVENTORY_LOCKED_STATUSES).exclude(pk=task.pk)
        if task.branch_id:
            active = active.filter(Q(branch_id=task.branch_id) | Q(branch__isnull=True))
        return active.exists()

    def _transition(self, pk, target_status, before_save=None, **field_updates):
        """状态机转换：事务内锁定任务行 + 二次状态校验后应用转换，防并发竞态
        （如双 approve 导致库存双扣）。before_save(task) 在锁内、字段写入前调用，
        用于需持锁的副作用（库存调整 / 生成盘点项等）；其内 raise ValidationError
        会回滚事务并返回 400。返回 (task, error_response)，后者非 None 时直接返回。
        """
        from django.db import transaction
        with transaction.atomic():
            task = InventoryTask.objects.select_for_update().get(pk=pk)
            if not task.can_transition(target_status):
                return task, Response(
                    {'detail': f'当前状态「{task.get_status_display()}」无法执行此操作'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            if before_save is not None:
                before_save(task)
            for field, value in field_updates.items():
                setattr(task, field, value)
            task.save()
            return task, None

    # ---- State transition actions ----

    @action(detail=True, methods=['post'])
    @audit_log(action='start', resource_type='InventoryTask', description_template='开始盘点')
    def start(self, request, pk=None):  # noqa: C901
        """开始盘点: pending -> in_progress（空清单拦截：先探测后转换）"""
        task = self.get_object()
        if not task.can_transition('in_progress'):
            return Response(
                {'detail': f'无法从 {task.get_status_display()} 开始盘点'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        # 空清单拦截（inventory-checklist-safety）：开始时刻可盘范围为空即拒，
        # 任务保持 pending 零副作用——防"开始早于领用审批"类时序事故空盘还锁分公司
        if self._scope_count(task) == 0:
            return Response(
                {'detail': self._empty_scope_detail(task)},
                status=status.HTTP_400_BAD_REQUEST,
            )

        def _check_and_prep(t):
            # Migration and inventory start share this branch-level barrier.
            self._lock_branch_inventory_barrier(t)
            if self._active_branch_inventory_exists(t):
                from rest_framework.exceptions import ValidationError
                branch_name = t.branch.name if t.branch_id else '全集团'
                raise ValidationError(
                    {'detail': f'范围「{branch_name}」已有进行中的盘点任务，不可同时盘点'}
                )
            if self._scope_count(t) == 0:
                from rest_framework.exceptions import ValidationError
                raise ValidationError({'detail': self._empty_scope_detail(t)})
            t.started_at = timezone.now()
            # 清单生成收进状态转换同一事务（inventory-checklist-integrity）：
            # 生成失败整体回滚、任务保持 pending，「in_progress 空清单锁死分公司」不可达
            generate_task_checklist(t)

        task, err = self._transition(
            pk, 'in_progress', before_save=_check_and_prep, status='in_progress',
        )
        if err:
            return err
        return Response(InventoryTaskSerializer(task).data)

    @action(detail=True, methods=['post'])
    def check(self, request, pk=None):
        """盘点单项（任务行锁串行；台账盘限开始盘点时生成的清单内，inventory-checklist-integrity）"""
        task = self.get_object()
        if task.is_instance_inventory:
            return Response(
                {'detail': '实例盘任务请使用逐台核对（check-instance）'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if task.status != 'in_progress':
            return Response(
                {'detail': '只有盘点中的任务可以盘点'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        serializer = CheckItemSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        from django.db import transaction
        from apps.assets.models import AssetStock
        with transaction.atomic():
            # 任务行锁：与 submit/approve/cancel 的 _transition 同锁串行，
            # 消除「核对中单据被提交/审批」竞态
            locked_task = InventoryTask.objects.select_for_update().get(pk=task.pk)
            if locked_task.status != 'in_progress':
                from rest_framework.exceptions import ValidationError
                raise ValidationError({'detail': '只有盘点中的任务可以盘点'})
            stock = AssetStock.objects.select_related('item').filter(
                id=serializer.validated_data['stock_id'], branch=locked_task.branch,
            ).first()
            if not stock:
                return Response(
                    {'detail': '台账行不存在或不属于本盘点任务分公司'},
                    status=status.HTTP_404_NOT_FOUND,
                )
            # 应盘范围=开始盘点时的清单快照：清单外台账行不现场建项（对齐实例盘口径）
            item = InventoryItem.objects.filter(
                task=locked_task, stock=stock,
            ).first()
            if item is None:
                return Response(
                    {'detail': '台账行不在本盘点任务清单内（应盘清单于开始盘点时生成）'},
                    status=status.HTTP_404_NOT_FOUND,
                )

            qty = serializer.validated_data['qty']
            remarks = serializer.validated_data.get('remarks', '')

            # Apply repeat rule
            if locked_task.repeat_rule == 'last':
                item.actual_qty = qty
            else:  # accumulate
                item.actual_qty = (item.actual_qty or 0) + qty

            item.check_count += 1
            item.checked_by = request.user
            item.checked_by_name = request.user.name
            item.checked_at = timezone.now()
            item.remarks = remarks

            # Determine result
            if item.actual_qty == item.expected_qty:
                item.result = 'matched'
            elif item.actual_qty > item.expected_qty:
                item.result = 'surplus'
            else:
                item.result = 'missing'
            item.save()

            check_record = InventoryCheck.objects.create(
                task=locked_task, item=item, stock=stock, qty=qty,
                checked_by=request.user, checked_by_name=request.user.name,
            )
        return Response(InventoryCheckSerializer(check_record).data)

    @action(detail=True, methods=['post'], url_path='check-instance')
    def check_instance(self, request, pk=None):
        """实例盘逐台核对：found=true→已找到 / false→未找到（重复核对以最后一次为准；
        任务行锁串行，inventory-checklist-integrity）"""
        task = self.get_object()
        if not task.is_instance_inventory:
            return Response(
                {'detail': '该任务不是实例盘点'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if task.status != 'in_progress':
            return Response(
                {'detail': '只有盘点中的任务可以核对'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        serializer = CheckInstanceSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        from django.db import transaction
        with transaction.atomic():
            locked_task = InventoryTask.objects.select_for_update().get(pk=task.pk)
            if locked_task.status != 'in_progress':
                from rest_framework.exceptions import ValidationError
                raise ValidationError({'detail': '只有盘点中的任务可以核对'})
            entry = (
                locked_task.instance_items
                .select_related('instance__item', 'instance__department')
                .filter(instance_id=serializer.validated_data['instance_id'])
                .first()
            )
            if not entry:
                return Response(
                    {'detail': '实例不在本盘点任务清单内'},
                    status=status.HTTP_404_NOT_FOUND,
                )

            found = serializer.validated_data['found']
            entry.result = 'matched' if found else 'missing'
            entry.check_count += 1
            entry.checked_by = request.user
            entry.checked_by_name = request.user.name
            entry.checked_at = timezone.now()
            remarks = serializer.validated_data.get('remarks', '')
            if remarks:
                entry.remarks = remarks
            if not found and entry.proposed_assignee:
                entry.correction_status = InventoryInstanceItem.CORRECTION_STATUS_NEEDS_REVIEW
                entry.correction_confirmed_by = None
                entry.correction_confirmed_by_name = ''
                entry.correction_confirmed_at = None
            entry.save()
        return Response(InventoryInstanceItemSerializer(entry).data)

    @action(
        detail=True,
        methods=['post'],
        url_path=r'instance-items/(?P<item_pk>[^/.]+)/assignee-correction',
    )
    def assignee_correction(self, request, pk=None, item_pk=None):
        """Save, reconfirm, or clear an approval-pending instance correction."""
        task = self.get_object()
        if not task.is_instance_inventory:
            return Response(
                {'detail': '实例使用人更正仅适用于实例盘点任务'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        serializer = AssigneeCorrectionSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        values = serializer.validated_data
        from apps.assets.models import FixedAsset

        with transaction.atomic():
            locked_task = InventoryTask.objects.select_for_update().get(pk=task.pk)
            if locked_task.status != 'in_progress':
                raise ValidationError({'detail': '仅盘点中的任务可以记录或复核使用人更正'})

            entry = (
                InventoryInstanceItem.objects.select_for_update(of=('self',))
                .select_related('instance__department', 'instance__branch', 'proposed_department')
                .filter(pk=item_pk, task=locked_task)
                .first()
            )
            if entry is None:
                return Response({'detail': '实例不在本盘点任务清单内'}, status=status.HTTP_404_NOT_FOUND)
            if entry.result != 'matched':
                raise ValidationError({'detail': '请先将实例核对为已找到，再记录或复核使用人更正'})

            instance = (
                FixedAsset.objects.select_for_update(of=('self',))
                .select_related('department', 'branch')
                .get(pk=entry.instance_id)
            )
            action_name = values['action']
            if action_name != 'clear':
                if instance.当前状态 != FixedAsset.STATUS_IN_USE:
                    raise ValidationError({'detail': '仅在用实例可以更正使用人'})
                if locked_task.branch_id and instance.branch_id != locked_task.branch_id:
                    raise ValidationError({'detail': '实例不属于本盘点任务分公司'})
            if action_name == 'clear':
                entry.proposed_assignee = ''
                entry.proposed_department = None
                entry.assignee_correction_reason = ''
                entry.assignee_before_snapshot = ''
                entry.department_before_snapshot = ''
                entry.department_id_before_snapshot = ''
                entry.correction_status = InventoryInstanceItem.CORRECTION_STATUS_NONE
                entry.correction_submitted_by = None
                entry.correction_submitted_by_name = ''
                entry.correction_submitted_at = None
                entry.correction_confirmed_by = None
                entry.correction_confirmed_by_name = ''
                entry.correction_confirmed_at = None
            elif action_name == 'save':
                target_department = values.get('department') or instance.department
                if target_department is None:
                    raise ValidationError({'department': ['请选择有效部门']})
                target_assignee = values['assignee'].strip()
                if target_assignee == (instance.使用人 or '').strip() and target_department.pk == instance.department_id:
                    raise ValidationError({'detail': '拟使用人和部门与当前档案相同，无需提交更正'})
                now = timezone.now()
                entry.proposed_assignee = target_assignee
                entry.proposed_department = target_department
                entry.assignee_correction_reason = values.get('reason', '').strip()
                entry.assignee_before_snapshot = instance.使用人 or ''
                entry.department_before_snapshot = instance.department.name if instance.department_id else ''
                entry.department_id_before_snapshot = str(instance.department_id or '')
                entry.correction_status = InventoryInstanceItem.CORRECTION_STATUS_CONFIRMED
                entry.correction_submitted_by = request.user
                entry.correction_submitted_by_name = request.user.name or ''
                entry.correction_submitted_at = now
                entry.correction_confirmed_by = request.user
                entry.correction_confirmed_by_name = request.user.name or ''
                entry.correction_confirmed_at = now
            else:
                if entry.correction_status != InventoryInstanceItem.CORRECTION_STATUS_NEEDS_REVIEW:
                    raise ValidationError({'detail': '当前实例没有等待复核的使用人更正'})
                if not entry.proposed_assignee.strip() or entry.proposed_department_id is None:
                    raise ValidationError({'detail': '拟使用人或部门已失效，请重新填写更正'})
                if entry.proposed_assignee.strip() == (instance.使用人 or '').strip() and entry.proposed_department_id == instance.department_id:
                    raise ValidationError({'detail': '当前档案已与拟更正内容一致，请清除该更正'})
                entry.assignee_before_snapshot = instance.使用人 or ''
                entry.department_before_snapshot = instance.department.name if instance.department_id else ''
                entry.department_id_before_snapshot = str(instance.department_id or '')
                entry.correction_status = InventoryInstanceItem.CORRECTION_STATUS_CONFIRMED
                entry.correction_confirmed_by = request.user
                entry.correction_confirmed_by_name = request.user.name or ''
                entry.correction_confirmed_at = timezone.now()

            entry.save()

        entry = InventoryInstanceItem.objects.select_related(
            'instance__item', 'instance__department', 'proposed_department',
        ).get(pk=entry.pk)
        return Response(InventoryInstanceItemSerializer(entry).data)

    @action(detail=True, methods=['post'])
    @audit_log(action='submit', resource_type='InventoryTask', description_template='提交盘点审核')
    def submit(self, request, pk=None):
        """提交审核: in_progress -> pending_review"""
        task = self.get_object()
        if not task.can_transition('pending_review'):
            return Response(
                {'detail': f'无法从 {task.get_status_display()} 提交审核'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        def _prep(t):
            if t.is_instance_inventory and t.instance_items.filter(
                proposed_assignee__gt='',
            ).exclude(correction_status=InventoryInstanceItem.CORRECTION_STATUS_CONFIRMED).exists():
                raise ValidationError({'detail': '存在待复核的使用人更正，请逐项确认或清除后再提交'})
            # Apply missed rule to unchecked items before submission
            self._apply_missed_rule(t)
            t.submitted_at = timezone.now()

        task, err = self._transition(
            pk, 'pending_review', before_save=_prep, status='pending_review',
        )
        if err:
            return err
        return Response(InventoryTaskSerializer(task).data)

    @action(detail=True, methods=['post'], permission_classes=[IsAuthenticated, OperationPermission])
    @audit_log(action='approve', resource_type='InventoryTask', description_template='审批盘点任务')
    def approve(self, request, pk=None):
        """审核通过: pending_review -> completed（锁任务行 + 二次校验，防并发双扣库存）"""
        task = self.get_object()
        self._require_review_assignment(task)
        if not task.can_transition('completed'):
            return Response(
                {'detail': f'无法从 {task.get_status_display()} 审核通过'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        def _adjust(t):
            self._require_review_assignment(t)
            self._apply_instance_assignee_corrections(t, request.user)
            # 差异自动生成调整单（P3，仅台账盘）：锁内事务逐差异项经唯一写入口修账，
            # 任一行致负数抛错整笔回滚（任务留 pending_review），差异不吞。
            # 实例盘不自动改账（盘亏报告待跟进，人工决定后续）
            if not t.is_instance_inventory:
                generate_variance_adjustments(t, request.user)
            t.completed_at = timezone.now()

        task, err = self._transition(
            pk, 'completed', before_save=_adjust, status='completed',
        )
        if err:
            return err
        return Response(InventoryTaskSerializer(task).data)

    @staticmethod
    def _apply_instance_assignee_corrections(task, approver):
        """Apply confirmed corrections inside the caller's inventory approval transaction."""
        proposed = task.instance_items.filter(proposed_assignee__gt='')
        if not proposed.exists():
            return
        if not approver.can('change_instance_assignee'):
            raise PermissionDenied('审批包含实例使用人更正，需要实例使用人变更权限')
        if proposed.exclude(
            correction_status=InventoryInstanceItem.CORRECTION_STATUS_CONFIRMED,
        ).exists():
            raise ValidationError({'detail': '盘点任务包含尚未复核的实例使用人更正，不能审批通过'})

        entries = list(
            task.instance_items.select_for_update(of=('self',))
            .select_related('proposed_department')
            .filter(correction_status=InventoryInstanceItem.CORRECTION_STATUS_CONFIRMED)
            .order_by('instance_id')
        )
        if not entries:
            return

        from apps.assets.models import FixedAsset
        from apps.assets.services.instances import change_assignee

        instances = list(
            FixedAsset.objects.select_for_update(of=('self',))
            .select_related('department', 'branch')
            .filter(pk__in=[entry.instance_id for entry in entries])
            .order_by('pk')
        )
        instances_by_id = {instance.pk: instance for instance in instances}
        if len(instances_by_id) != len(entries):
            raise ValidationError({'detail': '部分待更正实例已不存在，请核实盘点清单后重试'})

        for entry in entries:
            instance = instances_by_id[entry.instance_id]
            label = instance.内部编号
            if entry.result != 'matched':
                raise ValidationError({'detail': f'{label}: 需先复核为已找到才能应用使用人更正'})
            if instance.当前状态 != FixedAsset.STATUS_IN_USE:
                raise ValidationError({'detail': f'{label}: 当前状态已变化，仅在用实例可更正使用人'})
            if task.branch_id is None or instance.branch_id != task.branch_id:
                raise ValidationError({'detail': f'{label}: 实例已不属于本盘点任务分公司'})
            if (
                (instance.使用人 or '') != entry.assignee_before_snapshot
                or str(instance.department_id or '') != entry.department_id_before_snapshot
            ):
                raise ValidationError({'detail': f'{label}: 使用人或部门已变化，请驳回并重新核实'})
            if entry.proposed_department_id is None:
                raise ValidationError({'detail': f'{label}: 拟更正部门已删除，请驳回后重新选择部门'})

        for entry in entries:
            instance = instances_by_id[entry.instance_id]
            change_assignee(
                instance_id=instance.pk,
                assignee=entry.proposed_assignee,
                department=entry.proposed_department,
                operator=approver,
                reason=entry.assignee_correction_reason,
            )
            entry.correction_status = InventoryInstanceItem.CORRECTION_STATUS_APPLIED
            entry.save(update_fields=['correction_status', 'updated_at'])

    @action(detail=True, methods=['post'], permission_classes=[IsAuthenticated, OperationPermission])
    @audit_log(action='reject', resource_type='InventoryTask', description_template='驳回盘点任务')
    def reject(self, request, pk=None):
        """审核驳回: pending_review -> rejected"""
        task = self.get_object()
        self._require_review_assignment(task)
        if not task.can_transition('rejected'):
            return Response(
                {'detail': f'无法从 {task.get_status_display()} 驳回'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        serializer = RejectSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        def _verify_assignment(t):
            self._require_review_assignment(t)

        task, err = self._transition(
            pk, 'rejected',
            before_save=_verify_assignment,
            rejected_at=timezone.now(),
            rejected_by=request.user,
            rejected_by_name=request.user.name,
            reject_reason=serializer.validated_data['reason'],
            status='rejected',
        )
        if err:
            return err
        return Response(InventoryTaskSerializer(task).data)

    @action(detail=True, methods=['post'])
    def recount(self, request, pk=None):
        """重新盘点（驳回后）: rejected -> in_progress"""
        task = self.get_object()
        if not task.can_transition('in_progress'):
            return Response(
                {'detail': f'无法从 {task.get_status_display()} 重新盘点'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        serializer = RecountSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        reset_scope = serializer.validated_data.get('reset_scope', 'all')

        def _reset(t):
            self._lock_branch_inventory_barrier(t)
            if self._active_branch_inventory_exists(t):
                from rest_framework.exceptions import ValidationError
                branch_name = t.branch.name if t.branch_id else '全集团'
                raise ValidationError(
                    {'detail': f'范围「{branch_name}」已有进行中的盘点任务，不可同时盘点'}
                )
            if self._scope_count(t) == 0:
                from rest_framework.exceptions import ValidationError
                raise ValidationError({'detail': '开始失败：加锁后盘点范围内无可盘对象'})
            if t.is_instance_inventory:
                t.instance_items.filter(
                    proposed_assignee__gt='',
                    correction_status=InventoryInstanceItem.CORRECTION_STATUS_CONFIRMED,
                ).update(
                    correction_status=InventoryInstanceItem.CORRECTION_STATUS_NEEDS_REVIEW,
                    correction_confirmed_by=None,
                    correction_confirmed_by_name='',
                    correction_confirmed_at=None,
                )
                qs = t.instance_items.all() if reset_scope == 'all' else (
                    t.instance_items.filter(result__in=['missing', 'unchecked'])
                )
                qs.update(
                    result='unchecked', check_count=0,
                    checked_by=None, checked_by_name='', checked_at=None,
                )
                return
            if not stock_task_checklist_matches_current_scope(t):
                from rest_framework.exceptions import ValidationError
                raise ValidationError({
                    'detail': '分公司当前台账范围已变化，原盘点清单已过期，请新建盘点任务后开始',
                })
            if reset_scope == 'abnormal_only':
                # Only reset abnormal items (surplus, missing, unchecked)
                t.items.filter(result__in=['surplus', 'missing', 'unchecked']).update(
                    actual_qty=None, result='unchecked',
                    check_count=0, checked_by=None, checked_by_name='', checked_at=None,
                )
            else:
                # Reset all items (original behavior)
                t.items.all().update(
                    actual_qty=None, result='unchecked',
                    check_count=0, checked_by=None, checked_by_name='', checked_at=None,
                )

        task, err = self._transition(
            pk, 'in_progress', before_save=_reset, status='in_progress',
        )
        if err:
            return err
        return Response(InventoryTaskSerializer(task).data)

    @action(detail=True, methods=['post'])
    @audit_log(action='cancel', resource_type='InventoryTask', description_template='作废盘点任务')
    def cancel(self, request, pk=None):
        """作废: pending/in_progress/rejected -> cancelled"""
        task = self.get_object()
        if not task.can_transition('cancelled'):
            return Response(
                {'detail': f'无法从 {task.get_status_display()} 作废'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        task, err = self._transition(pk, 'cancelled', status='cancelled')
        if err:
            return err
        return Response(InventoryTaskSerializer(task).data)

    # ---- Read-only endpoints ----

    def _build_progress_data(self, task, items=None):
        """Build progress stats dict with rates（台账盘/实例盘同口径，实例盘单位为台）."""
        if task.is_instance_inventory:
            if items is None:
                items = task.instance_items.all()
            total = items.count()
            matched = items.filter(result='matched').count()
            missing = items.filter(result='missing').count()
            unchecked = items.filter(result='unchecked').count()
            checked = matched + missing
            return {
                'totalItems': total,
                'checkedItems': checked,
                'matchedCount': matched,
                'surplusCount': 0,
                'missingCount': missing,
                'uncheckedCount': unchecked,
                'matchRate': round(matched / checked * 100, 1) if checked else 0,
                'surplusRate': 0,
                'missingRate': round(missing / checked * 100, 1) if checked else 0,
            }
        if items is None:
            items = task.items.all()
        total = items.count()
        checked = items.filter(result__in=['matched', 'surplus', 'missing']).count()
        matched = items.filter(result='matched').count()
        surplus = items.filter(result='surplus').count()
        missing = items.filter(result='missing').count()
        unchecked = items.filter(result='unchecked').count()
        return {
            'totalItems': total,
            'checkedItems': checked,
            'matchedCount': matched,
            'surplusCount': surplus,
            'missingCount': missing,
            'uncheckedCount': unchecked,
            'matchRate': round(matched / checked * 100, 1) if checked else 0,
            'surplusRate': round(surplus / checked * 100, 1) if checked else 0,
            'missingRate': round(missing / checked * 100, 1) if checked else 0,
        }

    @action(detail=True, methods=['get'])
    def progress(self, request, pk=None):
        """盘点进度"""
        task = self.get_object()
        return Response(self._build_progress_data(task))

    @action(detail=True, methods=['get'], url_path='scan-items')
    def scan_items(self, request, pk=None):
        """Return the instance checklist needed by active scanners, not the full report."""
        task = self.get_object()
        if not task.is_instance_inventory:
            return Response(
                {'detail': '仅实例盘任务支持扫码清单'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        items = task.instance_items.select_related(
            'instance__item', 'instance__department', 'checked_by',
        ).all()
        # Mobile scanners only need the first visible batch or one exact
        # candidate. Keep the no-parameter response for legacy deep links,
        # while allowing current clients to avoid downloading the whole
        # checklist.
        code = request.query_params.get('code') or request.query_params.get('keyword')
        if code:
            items = items.filter(
                Q(**{'instance__内部编号': code})
                | Q(**{'instance__序列号': code})
            )
        # Preserve the legacy array response for old deep links. New mobile
        # callers can opt into bounded loading with page/pageSize.
        if request.query_params.get('page') or request.query_params.get('pageSize'):
            paginator = StandardPagination()
            page = paginator.paginate_queryset(items, request)
            serializer = InventoryInstanceItemSerializer(page, many=True)
            return paginator.get_paginated_response(serializer.data)
        return Response(InventoryInstanceItemSerializer(items, many=True).data)

    @action(detail=True, methods=['get'])
    def report(self, request, pk=None):
        """盘点报告（台账盘含差异调整单汇总；实例盘为实例清单与缺失明细）"""
        task = self.get_object()
        if task.is_instance_inventory:
            items = task.instance_items.select_related(
                'instance__item', 'instance__department', 'checked_by',
            ).all()
            return Response({
                'task': InventoryTaskSerializer(task).data,
                'progress': self._build_progress_data(task, items),
                'items': InventoryInstanceItemSerializer(items, many=True).data,
                'adjustments': {'total': 0, 'surplus': 0, 'missing': 0},
            })
        items = task.items.select_related('stock__item', 'stock__branch').all()
        adjustments = task.adjustments.all()
        data = {
            'task': InventoryTaskSerializer(task).data,
            'progress': self._build_progress_data(task, items),
            'items': InventoryItemSerializer(items, many=True).data,
            'adjustments': {
                'total': adjustments.count(),
                'surplus': adjustments.filter(变动量__gt=0).count(),
                'missing': adjustments.filter(变动量__lt=0).count(),
            },
        }
        return Response(data)

    @action(detail=True, methods=['get'])
    def checks(self, request, pk=None):
        """盘点记录（多人协作，可按盘点人 checkedBy 过滤）"""
        task = self.get_object()
        queryset = task.checks.select_related('stock__item', 'checked_by').all()

        checked_by = request.query_params.get('checkedBy')
        if checked_by:
            import uuid as uuid_lib
            try:
                checked_by = str(uuid_lib.UUID(checked_by))
            except (ValueError, AttributeError, TypeError):
                return Response(
                    {'detail': 'checkedBy 参数格式错误'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            queryset = queryset.filter(checked_by=checked_by)

        # Paginate
        paginator = StandardPagination()
        page = paginator.paginate_queryset(queryset, request)
        if page is not None:
            serializer = InventoryCheckSerializer(page, many=True)
            return paginator.get_paginated_response(serializer.data)

        serializer = InventoryCheckSerializer(queryset, many=True)
        return Response(serializer.data)

    # ---- Excel import/export ----

    @action(detail=True, methods=['get'], url_path='export-report')
    def export_report(self, request, pk=None):
        """导出盘点报告 Excel：基本信息 + 统计 + 调整单清单 + 明细（双 sheet，任意状态可导）"""
        import io
        import openpyxl
        from django.http import HttpResponse

        task = self.get_object()

        def _dt(value):
            return value.strftime('%Y-%m-%d %H:%M') if value else ''

        wb = openpyxl.Workbook()
        ws = wb.active
        ws.title = '盘点报告'

        ws.append(['盘点报告'])
        ws.append([])
        ws.append(['基本信息'])
        base_info = [
            ('任务名称', task.name),
            ('分公司', task.branch.name if task.branch else '全部分公司'),
            ('资产类目', task.category.asset_category if task.category else '全部类目'),
        ]
        if task.is_instance_inventory:
            base_info.append(('盘点部门', task.department.name if task.department else ''))
        else:
            base_info.append(('库别', task.get_stock_bin_display()))
        base_info += [
            ('状态', task.get_status_display()),
            ('创建人', task.created_by.name if task.created_by else task.created_by_name),
            ('创建时间', _dt(task.created_at)),
            ('开始时间', _dt(task.started_at)),
            ('提交时间', _dt(task.submitted_at)),
            ('完成时间', _dt(task.completed_at)),
            ('漏盘规则', task.get_missed_rule_display()),
        ]
        if not task.is_instance_inventory:
            base_info.append(('重复盘点规则', task.get_repeat_rule_display()))
        for label, value in base_info:
            ws.append([label, value])

        ws.append([])
        ws.append(['盘点统计'])
        if task.is_instance_inventory:
            items = task.instance_items.select_related(
                'instance__item', 'instance__department', 'checked_by',
            ).order_by('created_at')
            progress = self._build_progress_data(task, items)
            for label, value in [
                ('应到（台）', progress['totalItems']),
                ('实到（台）', progress['matchedCount']),
                ('缺失（台）', progress['missingCount']),
                ('未核对（台）', progress['uncheckedCount']),
                ('实到率', f"{progress['matchRate']}%"),
            ]:
                ws.append([label, value])
        else:
            items = task.items.select_related(
                'stock__item', 'stock__branch', 'checked_by',
            ).order_by('created_at')
            progress = self._build_progress_data(task, items)
            for label, value in [
                ('应盘品目数', progress['totalItems']),
                ('已盘品目数', progress['checkedItems']),
                ('正常', progress['matchedCount']),
                ('盘盈', progress['surplusCount']),
                ('盘亏', progress['missingCount']),
                ('未盘', progress['uncheckedCount']),
                ('正常率', f"{progress['matchRate']}%"),
                ('盘盈率', f"{progress['surplusRate']}%"),
                ('盘亏率', f"{progress['missingRate']}%"),
            ]:
                ws.append([label, value])

        ws.append([])
        ws.append(['差异调整单'])
        if task.is_instance_inventory:
            ws.append(['无（实例盘不改账）'])
        else:
            adjustments = task.adjustments.select_related('经办人').order_by('created_at')
            if adjustments:
                ws.append(['单据编号', '目标列', '变动量', '事由', '经办人', '创建时间'])
                for adj in adjustments:
                    ws.append([
                        adj.单据编号 or '',
                        adj.目标列,
                        adj.变动量,
                        adj.事由,
                        adj.经办人.name if adj.经办人 else adj.经办人姓名,
                        _dt(adj.created_at),
                    ])
            elif task.status == 'completed':
                ws.append(['无差异调整单'])
            else:
                ws.append(['无（任务未完成）'])

        ws_detail = wb.create_sheet('盘点明细')
        if task.is_instance_inventory:
            RESULT_LABELS = {'matched': '已找到', 'missing': '未找到（待跟进）', 'unchecked': '未核对'}
            ws_detail.append([
                '序号', '内部编号', '资产编号', '资产名称', '序列号',
                '使用人', '部门', '核对结果', '核对人', '核对时间', '备注',
            ])
            for idx, entry in enumerate(items, start=1):
                inst = entry.instance
                ws_detail.append([
                    idx,
                    inst.内部编号,
                    inst.item.asset_code,
                    inst.item.asset_name,
                    inst.序列号 or '（待补录）',
                    inst.使用人,
                    inst.department.name if inst.department else '',
                    RESULT_LABELS.get(entry.result, entry.result),
                    entry.checked_by.name if entry.checked_by else entry.checked_by_name,
                    _dt(entry.checked_at),
                    entry.remarks or '',
                ])
        else:
            ws_detail.append([
                '序号', '资产编号', '资产名称', '资产类目',
                '应盘', '实盘', '差异', '结果', '盘点人', '盘点时间', '备注',
            ])
            for idx, entry in enumerate(items, start=1):
                stock = entry.stock
                actual = entry.actual_qty
                diff = None if actual is None else actual - entry.expected_qty
                ws_detail.append([
                    idx,
                    stock.item.asset_code,
                    stock.item.asset_name,
                    stock.item.asset_category,
                    entry.expected_qty,
                    actual if actual is not None else '',
                    f'+{diff}' if diff is not None and diff > 0 else (str(diff) if diff is not None else ''),
                    entry.get_result_display(),
                    entry.checked_by.name if entry.checked_by else entry.checked_by_name,
                    _dt(entry.checked_at),
                    entry.remarks or '',
                ])

        output = io.BytesIO()
        wb.save(output)
        output.seek(0)

        response = HttpResponse(
            output.getvalue(),
            content_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        )
        filename = f'盘点报告_{task.name}.xlsx'
        response['Content-Disposition'] = f'attachment; filename="{filename}"'
        return response

    @action(detail=True, methods=['get'], url_path='import-template')
    def download_template(self, request, pk=None):
        """下载盘点模板 Excel（台账盘=品目数量行；实例盘=清单快照行）"""
        import io
        import openpyxl
        from django.http import HttpResponse

        task = self.get_object()

        wb = openpyxl.Workbook()
        ws = wb.active
        ws.title = '盘点表'

        if task.is_instance_inventory:
            from openpyxl.comments import Comment
            from openpyxl.worksheet.datavalidation import DataValidation
            # inventory-scope-rework：加「状态」列（在库/在用）；核对结果列随之 I、备注 J
            ws.append(['序号', '内部编号', '序列号', '品目编号', '品目名称', '状态', '使用人', '所属部门', '核对结果', '备注'])
            ws['I1'].comment = Comment(
                '只能填：已找到 / 未找到（手工输入其他值导入会报错）；留空 = 未盘，提交时按漏盘规则处理', '磐盘')
            ws['J1'].comment = Comment('选填；核对异常时填写情况说明', '磐盘')
            entries = list(task.instance_items.select_related(
                'instance__item', 'instance__department',
            ).order_by('created_at'))
            for idx, entry in enumerate(entries, start=1):
                inst = entry.instance
                ws.append([
                    idx,
                    inst.内部编号,
                    inst.序列号 or '',
                    inst.item.asset_code,
                    inst.item.asset_name,
                    inst.当前状态,
                    inst.使用人 or '',
                    inst.department.name if inst.department else '',
                    '',  # 核对结果 - 已找到 / 未找到
                    '',  # 备注 - 用户填写
                ])
            # 核对结果列数据验证下拉（inventory-checklist-safety：UI 层防手误，后端校验兜底粘贴绕过）
            if entries:
                dv = DataValidation(
                    type='list', formula1='"已找到,未找到"', allow_blank=True, showErrorMessage=True,
                )
                dv.error = '只能填：已找到 / 未找到'
                ws.add_data_validation(dv)
                dv.add(f'I2:I{len(entries) + 1}')
        else:
            from openpyxl.comments import Comment
            ws.append(['序号', '资产编号', '资产名称', '资产类目', '账面数量', '实盘数量', '备注'])
            ws['F1'].comment = Comment('填盘点实际数量（整数）；留空 = 未盘，提交时按漏盘规则处理', '磐盘')
            items = task.items.select_related('stock__item').order_by('created_at')
            for idx, item in enumerate(items, start=1):
                stock = item.stock
                ws.append([
                    idx,
                    stock.item.asset_code,
                    stock.item.asset_name,
                    stock.item.asset_category,
                    item.expected_qty,
                    '',  # 实盘数量 - 用户填写
                    '',  # 备注 - 用户填写
                ])

        output = io.BytesIO()
        wb.save(output)
        output.seek(0)

        response = HttpResponse(
            output.getvalue(),
            content_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        )
        filename = f'盘点表_{task.name}.xlsx'
        response['Content-Disposition'] = f'attachment; filename="{filename}"'
        return response

    @action(detail=True, methods=['post'], url_path='import-result',
            parser_classes=[MultiPartParser])
    @transaction.atomic
    def import_result(self, request, pk=None):
        """导入盘点结果 Excel（台账盘=实盘数量；实例盘=核对结果，与点选/扫码同口径）"""
        task = self.get_object()
        if task.status != 'in_progress':
            return Response(
                {'detail': '只有盘点中的任务可以导入'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        file = request.FILES.get('file')
        if not file:
            return Response({'detail': '请上传文件'}, status=status.HTTP_400_BAD_REQUEST)

        from core.upload_validation import (
            validate_excel_upload, validate_row_count, UploadValidationError,
        )
        try:
            validate_excel_upload(file)
        except UploadValidationError as e:
            return Response({'detail': str(e)}, status=status.HTTP_400_BAD_REQUEST)

        try:
            import openpyxl
            wb = openpyxl.load_workbook(file, read_only=True)
            ws = wb.active
        except Exception as e:
            return Response(
                {'detail': f'文件解析失败: {str(e)}'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            validate_row_count(ws)
        except UploadValidationError as e:
            wb.close()
            return Response({'detail': str(e)}, status=status.HTTP_400_BAD_REQUEST)

        header_row = next(ws.iter_rows(min_row=1, max_row=1, values_only=True), [])
        rows = list(ws.iter_rows(min_row=2, values_only=True))
        wb.close()

        imported = 0
        errors = []
        import_savepoint = transaction.savepoint()

        if task.is_instance_inventory:
            # 实例盘：内部编号匹配清单项，核对结果列回写（已找到/未找到）
            # inventory-scope-rework：模板加「状态」列后核对结果=第9列(idx8)、备注=第10列(idx9)；
            # 表头守卫拦旧版文件（无状态列会错位，提示重下模板）
            EXPECTED_HEADERS = ['序号', '内部编号', '序列号', '品目编号', '品目名称', '状态', '使用人', '所属部门', '核对结果', '备注']
            actual_headers = [str(c).strip() if c is not None else '' for c in header_row]
            if actual_headers[:len(EXPECTED_HEADERS)] != EXPECTED_HEADERS:
                return Response(
                    {'detail': '表头与当前模板不符（模板已升级含「状态」列）——请重新下载盘点模板填写后导入'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            RESULT_MAP = {'已找到': 'matched', '未找到': 'missing'}
            for i, row in enumerate(rows, start=2):
                if not row or not row[1]:
                    continue
                inner_code = str(row[1]).strip()
                verdict_raw = row[8] if len(row) > 8 else None
                remarks = str(row[9]).strip() if len(row) > 9 and row[9] else ''

                if verdict_raw is None or not str(verdict_raw).strip():
                    continue  # 未填结果 = 未盘项，交漏盘规则处理

                verdict = RESULT_MAP.get(str(verdict_raw).strip())
                if verdict is None:
                    errors.append(f'第 {i} 行: 核对结果须为「已找到/未找到」，实际 "{verdict_raw}"')
                    continue

                try:
                    entry = task.instance_items.select_related('instance__item').get(
                        instance__内部编号=inner_code,
                    )
                except InventoryInstanceItem.DoesNotExist:
                    errors.append(f'第 {i} 行: 内部编号 "{inner_code}" 不在盘点范围内')
                    continue

                entry.result = verdict
                entry.check_count += 1
                entry.checked_by = request.user
                entry.checked_by_name = request.user.name
                entry.checked_at = timezone.now()
                if remarks:
                    entry.remarks = remarks
                entry.save()
                imported += 1

            if errors:
                transaction.savepoint_rollback(import_savepoint)
                payload = {
                    'detail': '文件存在错误，已驳回，未导入任何盘点结果',
                    'imported': 0,
                    'errors': errors,
                }
                if not task.instance_items.exists():
                    payload['hint'] = '本任务清单为空——开始盘点时范围内无可盘对象；请核对范围或作废重建任务'
                return Response(payload, status=status.HTTP_400_BAD_REQUEST)

            transaction.savepoint_commit(import_savepoint)
            return Response({'imported': imported, 'errors': errors})

        for i, row in enumerate(rows, start=2):
            if not row or not row[1]:
                continue
            asset_code = str(row[1]).strip()
            actual_qty_raw = row[5] if len(row) > 5 else None
            remarks = str(row[6]).strip() if len(row) > 6 and row[6] else ''

            if actual_qty_raw is None:
                continue

            # 实盘数量必须为整数（inventory-checklist-integrity）：整数数值格（5.0）
            # 接受，小数（2.9）与不可解析值明确报错，不再 int(float()) 静默截断
            if isinstance(actual_qty_raw, float) and actual_qty_raw.is_integer():
                actual_qty = int(actual_qty_raw)
            else:
                try:
                    actual_qty = int(str(actual_qty_raw).strip())
                except (ValueError, TypeError):
                    errors.append(f'第 {i} 行: 实盘数量必须为整数 "{actual_qty_raw}"')
                    continue

            # Find the inventory item by asset code
            try:
                item = task.items.select_related('stock__item').get(stock__item__asset_code=asset_code)
            except InventoryItem.DoesNotExist:
                errors.append(f'第 {i} 行: 资产编号 "{asset_code}" 不在盘点范围内')
                continue

            # Apply repeat rule
            if task.repeat_rule == 'last':
                item.actual_qty = actual_qty
            else:  # accumulate
                item.actual_qty = (item.actual_qty or 0) + actual_qty

            item.check_count += 1
            item.checked_by = request.user
            item.checked_by_name = request.user.name
            item.checked_at = timezone.now()
            if remarks:
                item.remarks = remarks

            # Determine result
            if item.actual_qty == item.expected_qty:
                item.result = 'matched'
            elif item.actual_qty > item.expected_qty:
                item.result = 'surplus'
            else:
                item.result = 'missing'
            item.save()

            # Create check record
            InventoryCheck.objects.create(
                task=task, item=item, stock=item.stock, qty=actual_qty,
                checked_by=request.user, checked_by_name=request.user.name,
            )
            imported += 1

        if errors:
            transaction.savepoint_rollback(import_savepoint)
            return Response({
                'detail': '文件存在错误，已驳回，未导入任何盘点结果',
                'imported': 0,
                'errors': errors,
            }, status=status.HTTP_400_BAD_REQUEST)

        transaction.savepoint_commit(import_savepoint)
        return Response({'imported': imported, 'errors': errors})

    # ---- Helpers ----

    def _scope_count(self, task):
        """可盘范围计数（与清单生成同源条件，inventory-checklist-safety 空清单拦截用；
        inventory-scope-rework 后范围=实例盘全档案 / 台账盘非实例品目行）。"""
        if task.is_instance_inventory:
            from apps.assets.models import FixedAsset
            qs = FixedAsset.objects.filter(
                branch=task.branch,
            ).exclude(当前状态=FixedAsset.STATUS_RETIRED)
            if task.category:
                qs = qs.filter(item__asset_category=task.category.asset_category)
            return qs.count()
        from apps.assets.models import AssetStock
        from django.db.models import Q
        qs = AssetStock.objects.exclude(
            item__management_type='instance',
        ).filter(
            Q(在库数量__gt=0) | Q(在用数量__gt=0) | Q(回收库数量__gt=0),
        )
        if task.branch:
            qs = qs.filter(branch=task.branch)
        if task.category:
            qs = qs.filter(item__asset_category=task.category.asset_category)
        return qs.count()

    def _apply_missed_rule(self, task):
        """Apply missed rule to unchecked items before submission."""
        if task.is_instance_inventory:
            # 实例盘：zero→未核对记缺失（进报告待跟进）；keep→保持未核对
            if task.missed_rule == 'zero':
                task.instance_items.filter(result='unchecked').update(result='missing')
            return
        unchecked_items = task.items.filter(result='unchecked')
        if task.missed_rule == 'zero':
            # Zero out: set actual_qty to 0 and result to 'missing'
            unchecked_items.update(actual_qty=0, result='missing')
        # 'keep' rule: leave unchecked items as-is (no change needed)

