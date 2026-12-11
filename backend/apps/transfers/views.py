import io
from datetime import date
from django.db import transaction
from django.db.models import Case, IntegerField, Q, Sum, Value, When
from django.utils import timezone
from rest_framework import viewsets, status
from rest_framework.decorators import action
from rest_framework.exceptions import APIException, MethodNotAllowed, PermissionDenied, ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.parsers import MultiPartParser
from core.pagination import StandardPagination
from core.permissions import DataScopeMixin, validate_branches_in_scope
from apps.permissions.permissions import OperationPermission
from apps.audit.decorators import audit_log
from .models import Transfer, TransferLine, TransferLineInstance
from .serializers import (
    TransferSerializer, TransferActionSerializer, ApproveSerializer,
)
from .services import (generate_document_number, validate_disposal_fields,
                       validate_line_items_instances, lock_line_item_instances,
                       lock_categories, lock_line_item_categories)
from .authorization import (
    TRANSFER_PERMISSION_CODES,
    is_transfer_approver,
    transfer_permission_code,
)
from .filters import TransferFilterSet

# Active inventory statuses that lock a branch's transfers（口径与盘点/导入侧共享）
from apps.inventories.models import INVENTORY_LOCKED_STATUSES as _INVENTORY_LOCKED_STATUSES


def _build_lines(transfer, items):
    """按提交顺序赋行号批量建明细行（行号唯一约束守护），并落行-实例关联。"""
    entries = [(idx, item, item.pop('instances', [])) for idx, item in enumerate(items, start=1)]
    lines = TransferLine.objects.bulk_create([
        TransferLine(transfer=transfer, 行号=idx, **item)
        for idx, item, _ in entries
    ])
    TransferLineInstance.objects.bulk_create([
        TransferLineInstance(line=line, instance=inst)
        for line, (_, _, insts) in zip(lines, entries)
        for inst in insts
    ])


def _notify_created(transfer):
    """明细行齐备后显式触发创建通知（post_save 时行尚未建，信号侧会静默跳过）。"""
    from apps.notifications.signals import notify_transfer_created
    notify_transfer_created(transfer)


class TransferViewSet(DataScopeMixin, viewsets.ModelViewSet):
    queryset = Transfer.objects.select_related(
        'from_branch', 'to_branch',
    ).prefetch_related('lines__item', 'lines__department').all()
    serializer_class = TransferSerializer
    filterset_class = TransferFilterSet
    permission_classes = [IsAuthenticated, OperationPermission]
    pagination_class = StandardPagination
    # 调拨按「调出 / 调入」双向分公司过滤
    scope_transfer_fields = ('from_branch', 'to_branch')
    # 单据创建按类型授权；审批权限在读取单据后按其 action_type 动态校验。
    required_operations = {
        'purchase': ('edit_purchase', 'view_purchase', 'view_categories'),
        'assign': ('edit_assignment', 'view_assignment', 'view_asset_ledger'),
        # Return documents remain readable to internal history/reporting code,
        # but their user-facing write route is retired.
        'return_asset': None,
        'transfer': ('edit_transfer', 'view_transfer', 'view_asset_ledger'),
        'recovery': ('edit_recovery', 'view_recovery', 'view_asset_ledger'),
        'inbound_reject': None,
    }

    # 导入模板表头（模板下载与导入表头守卫共用的唯一来源）
    TYPE_TEMPLATES = {
        'purchase': {
            'headers': ['采购日期', '分公司', '资产编号', '规格型号',
                        '供应商', '采购数量', '单价', '需求部门', '备注'],
            'sheet': '采购入库',
            'filename': 'purchase_template.xlsx',
        },
        'assign': {
            'headers': ['分公司', '日期', '资产编号', '内部编号', '领用数量', '使用人', '领用部门', '备注'],
            'sheet': '领用出库',
            'filename': 'assign_template.xlsx',
        },
        'transfer': {
            'headers': ['调拨日期', '调出分公司', '调出部门', '调入分公司', '调入部门',
                        '资产编号', '资产名称', '规格型号', '调拨数量', '调拨原因',
                        '调入负责人', '备注'],
            'sheet': '调拨',
            'filename': 'transfer_template.xlsx',
        },

    }

    IMPORT_ACTION_TYPES = {
        'purchase': Transfer.ACTION_PURCHASE,
        'assign': Transfer.ACTION_ASSIGN,
        'transfer': Transfer.ACTION_TRANSFER,
    }

    EXPORT_ACTION_TYPES = {
        'purchase': Transfer.ACTION_PURCHASE,
        'assign': Transfer.ACTION_ASSIGN,
        'transfer': Transfer.ACTION_TRANSFER,
        'recovery': Transfer.ACTION_RECOVERY,
    }

    def get_required_operations(self, request):
        """Resolve lifecycle/import authorization from the document type."""
        action = self.action
        if action in ('recovery_ledger', 'recovery_ledger_export'):
            return 'view_recovery_ledger'

        if action == 'export_excel':
            export_type = request.query_params.get('type', 'transfer')
            if export_type == Transfer.ACTION_RETURN:
                return '__invalid_transfer_action__'
            action_type = self.EXPORT_ACTION_TYPES.get(export_type)
            if action_type is None:
                raise ValidationError({'type': 'Unsupported transfer export type'})
            return transfer_permission_code(action_type, 'view') or '__invalid_transfer_action__'

        if action == 'create':
            action_type = request.data.get('action_type')
            code = transfer_permission_code(action_type, 'create')
            view_code = transfer_permission_code(action_type, 'view')
            prerequisites = {
                Transfer.ACTION_PURCHASE: ('view_categories',),
                Transfer.ACTION_ASSIGN: ('view_asset_ledger',),
                Transfer.ACTION_TRANSFER: ('view_asset_ledger',),
                Transfer.ACTION_RECOVERY: ('view_asset_ledger',),
            }.get(action_type, ())
            return (code, view_code, *prerequisites) if code and view_code else '__invalid_transfer_action__'

        lifecycle_operations = {
            'update': 'edit',
            'partial_update': 'edit',
            'destroy': 'delete',
            'submit': 'submit',
            'resubmit': 'submit',
            'withdraw': 'withdraw',
        }
        operation = lifecycle_operations.get(action)
        if operation:
            action_type = Transfer.objects.filter(
                pk=self.kwargs.get('pk'),
            ).values_list('action_type', flat=True).first()
            if action_type is None:
                return None
            code = transfer_permission_code(action_type, operation)
            view_code = transfer_permission_code(action_type, 'view')
            if operation == 'delete':
                return (code, view_code) if code and view_code else '__invalid_transfer_action__'
            if operation in ('edit', 'submit', 'withdraw'):
                prerequisites = {
                    Transfer.ACTION_PURCHASE: ('view_categories',),
                    Transfer.ACTION_ASSIGN: ('view_asset_ledger',),
                    Transfer.ACTION_TRANSFER: ('view_asset_ledger',),
                    Transfer.ACTION_RECOVERY: ('view_asset_ledger',),
                }.get(action_type, ())
                return (code, view_code, *prerequisites) if code and view_code else '__invalid_transfer_action__'
            return (code, view_code) if code and view_code else '__invalid_transfer_action__'

        if action in ('import_excel', 'download_template'):
            action_type = self.IMPORT_ACTION_TYPES.get(request.query_params.get('type', 'transfer'))
            if action_type is None:
                return '__invalid_transfer_action__'
            code = transfer_permission_code(action_type, 'import')
            view_code = transfer_permission_code(action_type, 'view')
            prerequisites = {
                Transfer.ACTION_PURCHASE: ('view_categories',),
                Transfer.ACTION_ASSIGN: ('view_asset_ledger',),
                Transfer.ACTION_TRANSFER: ('view_asset_ledger',),
            }.get(action_type, ())
            return (code, view_code, *prerequisites) if code and view_code else '__invalid_transfer_action__'

        return (self.required_operations or {}).get(action)

    def create(self, request, *args, **kwargs):
        """Documents must be created through their type-specific validated actions."""
        raise MethodNotAllowed('POST', detail='请使用对应单据类型的创建接口')

    def get_required_operations_any(self, request):
        if self.action != 'instance_occupancy':
            return None
        action_type = request.query_params.get('type')
        return tuple(
            code for code in (
                transfer_permission_code(action_type, 'create'),
                transfer_permission_code(action_type, 'edit'),
            ) if code
        )

    def get_queryset(self):
        base = super().get_queryset()
        user = self.request.user
        from apps.permissions.scope import resolve_user_scope

        scope = resolve_user_scope(user)
        if scope.all:
            in_scope = Q()
        elif scope.branches:
            in_scope = (
                Q(from_branch_id__in=scope.branches)
                | Q(to_branch_id__in=scope.branches)
            )
        else:
            in_scope = None

        visible = Q(pk__in=[])
        is_recovery_ledger = self.action in (
            'recovery_ledger', 'recovery_ledger_export',
        )

        for action_type, codes in TRANSFER_PERMISSION_CODES.items():
            view_code = codes['view']
            if not view_code:
                continue
            if action_type == Transfer.ACTION_RECOVERY and is_recovery_ledger:
                view_code = 'view_recovery_ledger'
            if user.can(view_code) and in_scope is not None:
                visible |= Q(action_type=action_type) & in_scope

        if self.request.query_params.get('mine', '').strip().lower() == 'true':
            visible &= Q(created_by=user)
        # Drafts are private to their creator, including for system admins.
        visible &= (~Q(审批状态='草稿') | Q(created_by=user))
        # 列表统一排序（branch-order-and-multi-filter）：待审批→草稿→其余 + 日期倒序，
        # 跨分页一致；状态为等值比较无中文 collation 依赖，分公司名不作排序键
        return base.filter(visible).distinct().annotate(
            _status_rank=Case(
                When(审批状态='待审批', then=Value(0)),
                When(审批状态='草稿', then=Value(1)),
                default=Value(2),
                output_field=IntegerField(),
            ),
        ).order_by('_status_rank', '-调拨日期', '-created_at')

    def _check_inventory_lock(self, branch_name=None, branch_id=None):
        """Raise ValidationError if branch has active inventory tasks."""
        from apps.inventories.models import InventoryTask
        from apps.organizations.models import Branch
        branch = None
        if branch_id:
            try:
                branch = Branch.objects.get(id=branch_id)
            except Branch.DoesNotExist:
                return
        elif branch_name:
            try:
                branch = Branch.objects.get(name=branch_name)
            except Branch.DoesNotExist:
                return
        if not branch:
            return
        if InventoryTask.objects.filter(
            branch=branch,
            status__in=_INVENTORY_LOCKED_STATUSES,
        ).exists():
            raise ValidationError({
                'detail': f'分公司「{branch.name}」正在进行盘点，暂时无法进行此操作',
                'code': 'INVENTORY_LOCKED',
            })

    def _assert_transfer_operable(self, user, transfer):
        """调拨单调入方只读（修订 3.1）：transfer 类型的写操作要求操作者范围含调出分公司。"""
        if transfer.action_type != Transfer.ACTION_TRANSFER:
            return
        try:
            validate_branches_in_scope(user, transfer.from_branch)
        except ValidationError:
            raise ValidationError({'detail': '调入方分公司对此调拨单只读，仅调出方分公司可操作'})

    @staticmethod
    def _assert_current_scope(user, transfer):
        """All lifecycle writes use the current, not historical, data scope."""
        if transfer.action_type == Transfer.ACTION_TRANSFER:
            validate_branches_in_scope(user, transfer.from_branch)
        else:
            validate_branches_in_scope(user, transfer.from_branch, transfer.to_branch)

    def _assert_owner_or_admin(self, user, transfer):
        """Creators alone may operate drafts; admins retain rejected-document access."""
        if transfer.审批状态 == '草稿':
            if transfer.created_by_id != user.id:
                raise ValidationError({'detail': '草稿仅创建人可操作'})
            return
        if user.role == 'admin' or transfer.created_by_id == user.id:
            return
        raise ValidationError({'detail': '仅创建人可操作此单据（管理员除外）'})

    @staticmethod
    def _assert_instance_details_access(user, lines):
        if any(line.item.management_type == 'instance' for line in lines) and not user.can('view_instances'):
            raise PermissionDenied('处理含实例管理品目的单据需要查看实例档案权限')

    def _resolve_branches(self, data):
        """外键优先、文字名称兜底解析分公司；解析失败即报错（导入路径依赖）。"""
        from apps.organizations.models import Branch
        from_branch = data.pop('from_branch', None)
        to_branch = data.pop('to_branch', None)
        if not from_branch and data.get('调出分公司'):
            from_branch = Branch.objects.filter(name=data['调出分公司']).first()
            if from_branch is None:
                raise ValidationError({'detail': f'调出分公司「{data["调出分公司"]}」不存在'})
        if not to_branch and data.get('调入分公司'):
            to_branch = Branch.objects.filter(name=data['调入分公司']).first()
            if to_branch is None:
                raise ValidationError({'detail': f'调入分公司「{data["调入分公司"]}」不存在'})
        # 回填分公司名称：表单只传外键 id 时保证筛选/展示一致
        if from_branch and not data.get('调出分公司'):
            data['调出分公司'] = from_branch.name
        if to_branch and not data.get('调入分公司'):
            data['调入分公司'] = to_branch.name
        return from_branch, to_branch

    def _create_action(self, request, action_type):
        """Shared helper for the 4 action routes：单头 + items 明细行。"""

        # 行内即时回收已下线（修订 5.1）：回收统一走单据审批流，明拒不静默降级
        if request.data.get('immediate'):
            return Response(
                {'detail': '行内即时回收已下线：请创建回收单走审批流（数据修正走台账调整单）'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        serializer = TransferActionSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        items = data.pop('items')
        if action_type == Transfer.ACTION_ASSIGN:
            # 领用部门和设备备注属于明细；单头备注留给审批历史信息。
            data.pop('调出部门', None)
            data.pop('用途', None)
            data.pop('备注', None)
        if not data.get('创建人'):
            data['创建人'] = request.user.name or request.user.phone
        if not data.get('经办人'):
            data['经办人'] = data['创建人']
        if action_type == Transfer.ACTION_RECOVERY:
            validate_disposal_fields(
                data.get('回收去向') or Transfer.RESTOCK,
                data.get('处置方式') or '',
                data.get('处置金额'),
            )

        if not request.data.get('draft'):
            submit_code = transfer_permission_code(action_type, 'submit')
            if not submit_code or not request.user.can(submit_code):
                raise PermissionDenied('您没有提交该类型单据的权限')

        # 草稿：保存为「草稿」状态，不进入审批流
        if request.data.get('draft'):
            data['审批状态'] = '草稿'

        from_branch, to_branch = self._resolve_branches(data)

        # 写操作越权校验（admin 豁免）：调拨只校验调出方（修订 3.1 跨范围调拨单边发起，
        # 调入方不要求授权、对单据只读）；其余类型维持双边校验
        if action_type == Transfer.ACTION_TRANSFER:
            validate_branches_in_scope(request.user, from_branch)
        else:
            validate_branches_in_scope(request.user, from_branch, to_branch)

        # Check inventory lock on both source and target branches
        self._check_inventory_lock(branch_id=from_branch.id if from_branch else None)
        self._check_inventory_lock(branch_id=to_branch.id if to_branch else None)

        from django.db import transaction
        with transaction.atomic():
            from apps.inventories.models import branch_inventory_locked, lock_branch_inventory_rows
            branch_ids = {
                branch.pk for branch in (from_branch, to_branch) if branch is not None
            }
            locked_branches = lock_branch_inventory_rows(branch_ids)
            if {branch.pk for branch in locked_branches} != branch_ids:
                raise ValidationError({'detail': '分公司已变化，请刷新后重试'})
            for branch in locked_branches:
                if branch_inventory_locked(branch):
                    raise ValidationError({
                        'detail': f'分公司「{branch.name}」正在进行盘点，暂时无法进行此操作',
                        'code': 'INVENTORY_LOCKED',
                    })
            lock_line_item_categories(items)
            if action_type in (
                Transfer.ACTION_ASSIGN,
                Transfer.ACTION_TRANSFER, Transfer.ACTION_RECOVERY,
            ) and any(entry['item'].management_type == 'instance' for entry in items):
                if not request.user.can('view_instances'):
                    raise PermissionDenied('创建含实例管理物品的单据需要查看实例档案权限')
            # A shared instance-row reservation lock serializes new drafts with handoffs.
            lock_line_item_instances(items)
            validate_line_items_instances(
                action_type, from_branch, to_branch,
                data.get('领用来源') or Transfer.ASSIGN_SOURCE_STOCK, items,
                recovery_dest=data.get('回收去向') or Transfer.RESTOCK,
                exclude_transfer_id=None,
            )
            # 分公司语义化建单：from/to 落位由类型决定（映射唯一收口在模型 build）
            if action_type == Transfer.ACTION_TRANSFER:
                branch_kwargs = {'调出分公司': from_branch, '调入分公司': to_branch}
            elif action_type == Transfer.ACTION_PURCHASE:
                branch_kwargs = {'所属分公司': to_branch}
            else:
                branch_kwargs = {'所属分公司': from_branch}
            data['单据编号'] = generate_document_number(action_type, data['调拨日期'])
            transfer = Transfer.build(action_type, data, **branch_kwargs)
            transfer.created_by = request.user
            transfer.save()
            _build_lines(transfer, items)
        _notify_created(transfer)
        return Response(
            TransferSerializer(transfer, context=self.get_serializer_context()).data,
            status=status.HTTP_201_CREATED,
        )

    @action(detail=False, methods=['post'])
    @audit_log(action='purchase', resource_type='Transfer', description_template='采购入库')
    def purchase(self, request):
        """采购入库"""
        return self._create_action(request, Transfer.ACTION_PURCHASE)

    @action(detail=False, methods=['post'])
    @audit_log(action='assign', resource_type='Transfer', description_template='资产领用')
    def assign(self, request):
        """资产领用"""
        return self._create_action(request, Transfer.ACTION_ASSIGN)


    @action(detail=False, methods=['post'], url_path='return', permission_classes=[IsAuthenticated])
    def return_asset(self, request):
        """Keep the retired endpoint explicit for clients with saved URLs."""
        return Response(
            {'detail': '归还功能已停用'},
            status=status.HTTP_410_GONE,
        )


    @action(detail=False, methods=['post'])
    @audit_log(action='transfer', resource_type='Transfer', description_template='资产调拨')
    def transfer(self, request):
        """资产调拨"""
        return self._create_action(request, Transfer.ACTION_TRANSFER)

    @action(detail=False, methods=['post'])
    @audit_log(action='recovery', resource_type='Transfer', description_template='资产回收')
    def recovery(self, request):
        """资产回收"""
        return self._create_action(request, Transfer.ACTION_RECOVERY)

    def _apply_ledger(self, transfer):
        """台账联动 + 实例状态迁移（唯一写入口 services/ledger.py 按明细行同事务执行）。

        回收不再物理删除实例：直接处置 → 实例退役，档案永久保留（设计书 5.3）。
        """
        from apps.assets.services import ledger

        ledger.apply_document(transfer)

    @action(detail=True, methods=['post'], permission_classes=[IsAuthenticated, OperationPermission])
    @audit_log(action='approve', resource_type='Transfer', description_template='审批流转单')
    def approve(self, request, pk=None):
        """审批调拨单（事务内加锁，保证审批与资产同步原子、并发幂等）"""
        from django.db import transaction

        transfer = self.get_object()
        self._assert_approval_access(request.user, transfer)
        self._assert_transfer_operable(request.user, transfer)
        serializer = ApproveSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        if transfer.审批状态 != '待审批':
            return Response(
                {'detail': '该记录已审批'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        approved = serializer.validated_data['approved']
        reason = serializer.validated_data.get('reason', '')

        with transaction.atomic():
            from apps.inventories.models import lock_branch_inventory_rows
            branch_ids = {
                branch_id for branch_id in (transfer.from_branch_id, transfer.to_branch_id)
                if branch_id
            }
            lock_branch_inventory_rows(branch_ids)
            # 加锁重取，防止并发重复审批导致台账被多次联动
            locked = Transfer.objects.select_for_update().get(pk=transfer.pk)
            self._assert_approval_access(request.user, locked)
            if locked.审批状态 != '待审批':
                return Response(
                    {'detail': '该记录已审批'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            if approved:
                # 盘点锁复查（approve-inventory-lock-recheck）：与创建闸对称——
                # 联单任一侧分公司盘点锁定期间禁改台账（None 分支自然跳过）
                self._check_inventory_lock(branch_id=locked.from_branch_id)
                self._check_inventory_lock(branch_id=locked.to_branch_id)
                # 五单对称联动：充足性校验与数量变动均在唯一写入口内完成（按明细行迭代），
                # 不足时抛 ValidationError（LEDGER_INSUFFICIENT）→ 400 并整体回滚
                locked.审批状态 = (
                    '已入库' if locked.action_type == Transfer.ACTION_PURCHASE else '已通过'
                )
                self._apply_ledger(locked)
            else:
                locked.审批状态 = '已驳回'

            locked.审批人 = request.user.name or request.user.phone
            locked.审批时间 = timezone.now()
            if reason:
                locked.备注 = (locked.备注 + '\n' + reason).strip()
            locked.save(update_fields=[
                '审批状态', '审批人', '审批时间', '备注', 'updated_at',
            ])
        return Response(TransferSerializer(locked, context=self.get_serializer_context()).data)

    @staticmethod
    def _assert_approval_access(user, transfer):
        code = transfer_permission_code(transfer.action_type, 'approve')
        if not code or not user.can(code) or not is_transfer_approver(user, transfer):
            raise PermissionDenied('您没有该类型单据的审批权限，或单据不在您的岗位与数据范围内')

    @action(detail=True, methods=['post'], url_path='inbound-reject',
            permission_classes=[IsAuthenticated, OperationPermission])
    @audit_log(action='inbound_reject', resource_type='Transfer', description_template='调入方驳回调拨单')
    def inbound_reject(self, request, pk=None):
        """调入方驳回通道（transfer-inbound-reject）：待审批调拨单零台账影响地转已驳回。

        反向断言：范围须含调入分公司（调出方走既有 approve）；原因必填；
        行锁+状态复查与审批并发安全；驳回后创建人可改单重提（既有 resubmit 链路）。
        """
        from django.db import transaction

        transfer = self.get_object()
        if transfer.action_type != Transfer.ACTION_TRANSFER:
            return Response({'detail': '仅调拨单支持调入方驳回'}, status=status.HTTP_400_BAD_REQUEST)
        if not request.user.can('edit_transfer') or not request.user.can('view_transfer'):
            raise PermissionDenied('您没有调入方拒收该调拨单的权限')
        validate_branches_in_scope(request.user, transfer.to_branch)
        reason = (request.data.get('reason') or '').strip()
        if not reason:
            return Response({'detail': '请填写驳回原因'}, status=status.HTTP_400_BAD_REQUEST)
        if len(reason) > 200:
            return Response({'detail': '驳回原因过长（≤200 字）'}, status=status.HTTP_400_BAD_REQUEST)
        if transfer.审批状态 != '待审批':
            return Response({'detail': '仅待审批的调拨单可驳回'}, status=status.HTTP_400_BAD_REQUEST)

        with transaction.atomic():
            # 加锁重取复查，与 approve 并发安全（后到者 400）
            locked = Transfer.objects.select_for_update().get(pk=transfer.pk)
            if locked.审批状态 != '待审批':
                return Response({'detail': '该记录已处理'}, status=status.HTTP_400_BAD_REQUEST)
            locked.审批状态 = '已驳回'
            locked.审批人 = request.user.name or request.user.phone
            locked.审批时间 = timezone.now()
            locked.调入方驳回原因 = reason
            locked.备注 = (locked.备注 + '\n' + f'【调入方驳回】{reason}').strip()
            locked.save(update_fields=[
                '审批状态', '审批人', '审批时间', '调入方驳回原因', '备注', 'updated_at',
            ])
        return Response(TransferSerializer(locked, context=self.get_serializer_context()).data)

    @action(detail=True, methods=['post'], permission_classes=[IsAuthenticated, OperationPermission])
    @audit_log(action='submit', resource_type='Transfer', description_template='提交采购草稿')
    def submit(self, request, pk=None):
        """提交草稿：将「草稿」转为「待审批」进入审批流。"""
        from django.db import transaction

        transfer = self.get_object()
        self._assert_transfer_operable(request.user, transfer)
        self._assert_current_scope(request.user, transfer)
        self._assert_owner_or_admin(request.user, transfer)
        if transfer.审批状态 != '草稿':
            return Response({'detail': '仅草稿可提交'}, status=status.HTTP_400_BAD_REQUEST)
        category_ids = set(transfer.lines.values_list('item_id', flat=True))
        with transaction.atomic():
            categories = lock_categories(category_ids)
            locked = Transfer.objects.select_for_update().get(pk=transfer.pk)
            self._assert_transfer_operable(request.user, locked)
            self._assert_current_scope(request.user, locked)
            self._assert_owner_or_admin(request.user, locked)
            if locked.审批状态 != '草稿':
                return Response({'detail': '仅草稿可提交'}, status=status.HTTP_400_BAD_REQUEST)
            lines = list(locked.lines.select_related('item', 'department').prefetch_related('instances'))
            self._assert_instance_details_access(request.user, lines)
            current_category_ids = {line.item_id for line in lines}
            if current_category_ids != category_ids or not current_category_ids.issubset(categories):
                raise ValidationError({'detail': '单据明细已变化，请刷新后重试'})
            items = [{
                'item': categories[line.item_id],
                '数量': line.数量,
                '使用人': line.使用人,
                'department': line.department,
                '供应商': line.供应商,
                'instances': list(line.instances.all()),
            } for line in lines]
            lock_line_item_instances(items)
            validate_line_items_instances(
                locked.action_type, locked.from_branch, locked.to_branch,
                locked.领用来源, items, recovery_dest=locked.回收去向,
                exclude_transfer_id=locked.pk,
            )
            locked.审批状态 = '待审批'
            locked.save(update_fields=['审批状态', 'updated_at'])
        _notify_created(locked)
        return Response(TransferSerializer(locked, context=self.get_serializer_context()).data)

    @action(detail=True, methods=['post'], permission_classes=[IsAuthenticated, OperationPermission])
    @audit_log(action='resubmit', resource_type='Transfer', description_template='重新提交流转')
    def resubmit(self, request, pk=None):
        """重新提交：将「已驳回」转为「待审批」重新进入审批流。"""
        from django.db import transaction

        transfer = self.get_object()
        self._assert_transfer_operable(request.user, transfer)
        self._assert_current_scope(request.user, transfer)
        self._assert_owner_or_admin(request.user, transfer)
        if transfer.审批状态 != '已驳回':
            return Response({'detail': '仅已驳回的记录可重新提交'}, status=status.HTTP_400_BAD_REQUEST)
        category_ids = set(transfer.lines.values_list('item_id', flat=True))
        with transaction.atomic():
            categories = lock_categories(category_ids)
            locked = Transfer.objects.select_for_update().get(pk=transfer.pk)
            self._assert_transfer_operable(request.user, locked)
            self._assert_current_scope(request.user, locked)
            self._assert_owner_or_admin(request.user, locked)
            if locked.审批状态 != '已驳回':
                return Response(
                    {'detail': '仅已驳回的记录可重新提交'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            lines = list(locked.lines.select_related('item', 'department').prefetch_related('instances'))
            self._assert_instance_details_access(request.user, lines)
            current_category_ids = {line.item_id for line in lines}
            if current_category_ids != category_ids or not current_category_ids.issubset(categories):
                raise ValidationError({'detail': '单据明细已变化，请刷新后重试'})
            items = [{
                'item': categories[line.item_id],
                '数量': line.数量,
                '使用人': line.使用人,
                'department': line.department,
                '供应商': line.供应商,
                'instances': list(line.instances.all()),
            } for line in lines]
            lock_line_item_instances(items)
            validate_line_items_instances(
                locked.action_type,
                locked.from_branch,
                locked.to_branch,
                locked.领用来源,
                items,
                recovery_dest=locked.回收去向,
                exclude_transfer_id=locked.pk,
            )
            locked.审批状态 = '待审批'
            locked.save(update_fields=['审批状态', 'updated_at'])
        _notify_created(locked)
        return Response(TransferSerializer(locked, context=self.get_serializer_context()).data)

    @action(detail=True, methods=['post'], permission_classes=[IsAuthenticated, OperationPermission])
    @audit_log(action='withdraw', resource_type='Transfer', description_template='撤回流转单至草稿')
    def withdraw(self, request, pk=None):
        """创建人将任一类型的「待审批」流转单拉回「草稿」。"""
        from django.db import transaction

        transfer = self.get_object()
        self._assert_transfer_operable(request.user, transfer)
        self._assert_current_scope(request.user, transfer)
        if transfer.审批状态 != '待审批':
            return Response({'detail': '仅待审批单据可撤回'}, status=status.HTTP_400_BAD_REQUEST)
        if transfer.created_by_id != request.user.id:
            return Response({'detail': '仅创建人可撤回自己的单据'}, status=status.HTTP_400_BAD_REQUEST)

        with transaction.atomic():
            # 与审批动作使用相同的行锁，确保并发时只完成一个状态转换。
            locked = Transfer.objects.select_for_update().get(pk=transfer.pk)
            self._assert_current_scope(request.user, locked)
            if locked.审批状态 != '待审批':
                return Response({'detail': '该单据已处理，当前状态不可撤回'}, status=status.HTTP_400_BAD_REQUEST)
            if locked.created_by_id != request.user.id:
                return Response({'detail': '仅创建人可撤回自己的单据'}, status=status.HTTP_400_BAD_REQUEST)
            locked.审批状态 = '草稿'
            locked.save(update_fields=['审批状态', 'updated_at'])
        return Response(TransferSerializer(locked, context=self.get_serializer_context()).data)

    @audit_log(action='delete', resource_type='Transfer', description_template='删除流转草稿')
    def destroy(self, request, *args, **kwargs):
        from django.db import transaction

        transfer = self.get_object()
        self._assert_current_scope(request.user, transfer)
        self._assert_owner_or_admin(request.user, transfer)
        if transfer.审批状态 != '草稿':
            return Response(
                {'detail': '仅草稿可删除'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        self._assert_transfer_operable(request.user, transfer)

        with transaction.atomic():
            locked = Transfer.objects.select_for_update().get(pk=transfer.pk)
            self._assert_current_scope(request.user, locked)
            self._assert_owner_or_admin(request.user, locked)
            if locked.审批状态 != '草稿':
                return Response(
                    {'detail': '仅草稿可删除'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            self._assert_transfer_operable(request.user, locked)
            if locked.action_type == Transfer.ACTION_TRANSFER:
                validate_branches_in_scope(request.user, locked.from_branch)
            else:
                validate_branches_in_scope(
                    request.user, locked.from_branch, locked.to_branch,
                )
            locked.delete()

        return Response(status=status.HTTP_204_NO_CONTENT)

    def update(self, request, *args, **kwargs):
        """已驳回/草稿单据编辑：单头字段更新 + items 整体替换（原子、行号重排）。

        只应用请求里实际携带的字段——序列化器的字段默认值不得在 PATCH 时清空既有值。
        """
        from django.db import transaction

        kwargs.pop('partial', False)
        instance = self.get_object()
        self._assert_owner_or_admin(request.user, instance)
        if instance.审批状态 not in ('已驳回', '草稿'):
            return Response({'detail': '仅已驳回或草稿的记录可编辑'}, status=status.HTTP_400_BAD_REQUEST)

        serializer = TransferActionSerializer(data=request.data, partial=True, for_update=True)
        serializer.is_valid(raise_exception=True)
        provided = set(request.data.keys())
        data = {k: v for k, v in serializer.validated_data.items() if k in provided}
        items = data.pop('items', None)
        existing_category_ids = set(instance.lines.values_list('item_id', flat=True))
        requested_category_ids = {entry['item'].pk for entry in (items or [])}
        if instance.action_type == Transfer.ACTION_ASSIGN:
            # 历史/审批单头备注保持原值，领用部门和设备备注只从明细读写。
            data.pop('调出部门', None)
            data.pop('用途', None)
            data.pop('备注', None)

        from_branch = data.pop('from_branch', None)
        to_branch = data.pop('to_branch', None)
        if not from_branch and data.get('调出分公司'):
            from apps.organizations.models import Branch
            from_branch = Branch.objects.filter(name=data['调出分公司']).first()
            if from_branch is None:
                return Response(
                    {'detail': f'调出分公司「{data["调出分公司"]}」不存在'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
        if not to_branch and data.get('调入分公司'):
            from apps.organizations.models import Branch
            to_branch = Branch.objects.filter(name=data['调入分公司']).first()
            if to_branch is None:
                return Response(
                    {'detail': f'调入分公司「{data["调入分公司"]}」不存在'},
                    status=status.HTTP_400_BAD_REQUEST,
                )

        # 越权校验：编辑后的分公司必须在操作者授权范围内（调拨只校验调出方，同创建口径）
        self._assert_current_scope(request.user, instance)

        if instance.action_type == Transfer.ACTION_RECOVERY:
            validate_disposal_fields(
                data.get('回收去向', instance.回收去向),
                data.get('处置方式', instance.处置方式),
                data.get('处置金额', instance.处置金额),
            )

        with transaction.atomic():
            categories = lock_categories(existing_category_ids | requested_category_ids)
            if items is not None:
                for entry in items:
                    entry['item'] = categories[entry['item'].pk]
            locked = Transfer.objects.select_for_update().get(pk=instance.pk)
            self._assert_owner_or_admin(request.user, locked)
            if locked.审批状态 not in ('已驳回', '草稿'):
                return Response(
                    {'detail': '仅已驳回或草稿的记录可编辑'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            current_category_ids = set(locked.lines.values_list('item_id', flat=True))
            if current_category_ids != existing_category_ids or not current_category_ids.issubset(categories):
                raise ValidationError({'detail': '单据明细已变化，请刷新后重试'})

            if items is not None:
                existing_instance_lines = locked.lines.filter(
                    item__management_type='instance',
                ).exists()
                requested_instance_lines = any(
                    entry['item'].management_type == 'instance' for entry in items
                )
                if (existing_instance_lines or requested_instance_lines) and not request.user.can('view_instances'):
                    raise PermissionDenied('编辑含实例管理品目的单据需要查看实例档案权限')

            effective_from = from_branch or locked.from_branch
            effective_to = to_branch or locked.to_branch
            self._assert_current_scope(request.user, locked)
            if locked.action_type == Transfer.ACTION_TRANSFER:
                validate_branches_in_scope(request.user, effective_from)
            else:
                validate_branches_in_scope(request.user, effective_from, effective_to)
            if locked.action_type == Transfer.ACTION_RECOVERY:
                validate_disposal_fields(
                    data.get('回收去向', locked.回收去向),
                    data.get('处置方式', locked.处置方式),
                    data.get('处置金额', locked.处置金额),
                )
            if items is not None:
                lock_line_item_instances(items)
                validate_line_items_instances(
                    locked.action_type,
                    effective_from,
                    effective_to,
                    data.get('领用来源') or locked.领用来源,
                    items,
                    recovery_dest=data.get('回收去向') or locked.回收去向,
                    exclude_transfer_id=locked.pk,
                )
            for field, value in data.items():
                setattr(locked, field, value)
            # 分公司变更经语义化收口（模型内映射，禁直赋 from/to）
            if from_branch is not None or to_branch is not None:
                if locked.action_type == Transfer.ACTION_TRANSFER:
                    locked.set_branches(
                        调出分公司=from_branch or locked.from_branch,
                        调入分公司=to_branch or locked.to_branch,
                    )
                elif locked.action_type == Transfer.ACTION_PURCHASE:
                    locked.set_branches(所属分公司=to_branch or locked.to_branch)
                else:
                    locked.set_branches(所属分公司=from_branch or locked.from_branch)
            locked.save()
            if items is not None:
                locked.lines.all().delete()
                _build_lines(locked, items)
        return Response(TransferSerializer(locked, context=self.get_serializer_context()).data)

    def perform_update(self, serializer):
        raise AssertionError('update 已整体重写，不应走到默认 perform_update')

    def perform_destroy(self, instance):
        """Prevent callers from bypassing the draft-only checks in destroy()."""
        from rest_framework.exceptions import MethodNotAllowed
        raise MethodNotAllowed('DELETE')

    ACTION_TYPE_MAP = {
        '采购入库': Transfer.ACTION_PURCHASE,
        '领用': Transfer.ACTION_ASSIGN,
        '领用出库': Transfer.ACTION_ASSIGN,
        '调拨': Transfer.ACTION_TRANSFER,
        '回收': Transfer.ACTION_RECOVERY,
    }

    @action(detail=False, methods=['get'], url_path='instance-occupancy')
    def instance_occupancy(self, request):
        """未生效单据实例占用映射（instance-picker-completeness：点选器候选标注用）。
        参数 branch（分公司名）与 asset_code（品目编号）收敛查询面；
        读取面收敛到授权范围（instance-occupancy-scoping）：越界 400，未知分公司名 []。"""
        from .services import _pending_occupation_map
        from apps.assets.models import FixedAsset
        from apps.organizations.models import Branch
        from core.permissions import validate_branches_in_scope
        if not request.user.can('view_instances'):
            raise PermissionDenied('读取实例占用信息需要查看实例档案权限')
        branch_name = request.query_params.get('branch') or ''
        asset_code = request.query_params.get('asset_code') or ''
        branch = Branch.objects.filter(name=branch_name).first() if branch_name else None
        if branch is not None:
            validate_branches_in_scope(request.user, branch.id)
        insts = FixedAsset.objects.filter(
            item__asset_code=asset_code, branch=branch,
        ) if branch is not None else FixedAsset.objects.none()
        occupancy = _pending_occupation_map(list(insts.values_list('id', flat=True)))
        id_map = {i.pk: i.内部编号 for i in insts}
        return Response([
            {'instanceId': str(pk), 'instanceCode': id_map.get(pk, ''), 'docNo': doc_no, 'docStatus': status}
            for pk, (doc_no, status) in occupancy.items()
        ])

    @action(detail=False, methods=['get'], url_path='template')
    def download_template(self, request):
        """下载空白导入模板，按 type 参数区分。"""
        import openpyxl
        from django.http import HttpResponse

        template_type = request.query_params.get('type', 'transfer')
        if template_type == 'recovery':
            return Response(
                {'detail': '回收导入模板已下线：回收请走页面新建'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        tpl = self.TYPE_TEMPLATES.get(template_type, self.TYPE_TEMPLATES['transfer'])

        wb = openpyxl.Workbook()
        ws = wb.active
        ws.title = tpl['sheet']
        ws.append(tpl['headers'])

        output = io.BytesIO()
        wb.save(output)
        output.seek(0)

        response = HttpResponse(
            output.getvalue(),
            content_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        )
        response['Content-Disposition'] = f'attachment; filename="{tpl["filename"]}"'
        return response

    @action(detail=False, methods=['get'], url_path='export')
    def export_excel(self, request):
        """导出流转记录 Excel：按明细行展开输出（单头信息随行重复），模板列不变。"""
        import openpyxl
        from django.http import HttpResponse
        from django.db.models import Count
        from apps.assets.models import AssetStock

        template_type = request.query_params.get('type', 'transfer')
        action_type = self.EXPORT_ACTION_TYPES.get(template_type)
        if action_type is None:
            raise ValidationError({'type': 'Unsupported transfer export type'})
        queryset = self.filter_queryset(self.get_queryset()).filter(action_type=action_type)

        wb = openpyxl.Workbook()
        ws = wb.active

        def _spec(line):
            return line.本批规格 or line.item.specification

        if template_type == 'purchase':
            ws.title = '采购入库'
            headers = ['采购日期', '分公司', '资产编号', '物品名称', '规格型号',
                       '供应商', '采购数量', '单价', '总金额', '需求部门', '经办人', '备注']
            ws.append(headers)
            for t in queryset:
                for line in t.lines.all():
                    ws.append([
                        str(t.调拨日期) if t.调拨日期 else '',
                        t.调出分公司, line.item.asset_code, line.item.asset_name, _spec(line),
                        t.供应商, line.数量, line.单价 or '', line.金额 or '',
                        t.需求部门, t.经办人, t.备注,
                    ])

        elif template_type == 'assign':
            ws.title = '领用出库'
            headers = ['分公司', '日期', '资产编号', '物品名称', '领用数量', '使用人', '领用部门',
                       '部门累计领用', '当前库存', '是否核对', '经办人', '备注']
            ws.append(headers)

            dept_count_map = {
                (branch_name, department_id): count
                for branch_name, department_id, count in TransferLine.objects.filter(
                    transfer__action_type=Transfer.ACTION_ASSIGN,
                    transfer__审批状态__in=['已通过', '已入库'],
                ).values('transfer__调出分公司', 'department_id').annotate(
                    cnt=Count('transfer_id', distinct=True),
                ).values_list('transfer__调出分公司', 'department_id', 'cnt')
            }
            stocks = AssetStock.objects.select_related('branch', 'item')
            stock_map = {(s.branch.name, s.item.asset_code): s.在库数量 for s in stocks}

            for t in queryset:
                for line in t.lines.all():
                    dept_name = line.department.name if line.department_id else ''
                    dept_total = dept_count_map.get((t.调出分公司, line.department_id), 0)
                    current_stock = stock_map.get((t.调出分公司, line.item.asset_code), 0)
                    ws.append([
                        t.调出分公司,
                        str(t.调拨日期) if t.调拨日期 else '',
                        line.item.asset_code, line.item.asset_name, line.数量,
                        line.使用人, dept_name,
                        dept_total, current_stock, '待核对', t.经办人 or t.创建人, line.备注,
                    ])

        elif template_type == 'recovery':
            ws.title = '回收'
            headers = ['序号', '分公司', '资产编号', '资产类目', '物品分类', '资产名称',
                       '回收日期', '数量', '单位', '规格',
                       '所属部门', '当前处理状态', '存放位置', '经办人', '备注']
            ws.append(headers)
            idx = 0
            for t in queryset:
                for line in t.lines.all():
                    idx += 1
                    ws.append([
                        idx, t.调出分公司, line.item.asset_code,
                        line.item.asset_category, line.item.item_category,
                        line.item.asset_name,
                        str(t.调拨日期) if t.调拨日期 else '',
                        line.数量, line.item.unit, _spec(line),
                        t.调出部门, t.审批状态, line.存放位置,
                        t.经办人 or t.创建人, t.备注,
                    ])

        else:
            ws.title = '调拨'
            headers = ['调拨日期', '调出分公司', '调出部门', '调入分公司', '调入部门',
                       '资产编号', '资产名称', '规格型号', '调拨数量', '调拨原因',
                       '调入负责人', '经办人', '备注']
            ws.append(headers)
            for t in queryset:
                for line in t.lines.all():
                    ws.append([
                        str(t.调拨日期) if t.调拨日期 else '',
                        t.调出分公司, t.调出部门, t.调入分公司, t.调入部门,
                        line.item.asset_code, line.item.asset_name, _spec(line), line.数量,
                        t.调拨原因, t.调入负责人, t.经办人 or t.创建人, t.备注,
                    ])

        output = io.BytesIO()
        wb.save(output)
        output.seek(0)

        response = HttpResponse(
            output.getvalue(),
            content_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        )
        response['Content-Disposition'] = (
            f'attachment; filename="{template_type}'
            f'_{timezone.now().strftime("%Y%m%d")}.xlsx"'
        )
        return response

    # ---- 固定物资回收台账（处置明细流水；单据派生只读，不新增存储，铁律 1）----

    DISPOSAL_LEDGER_HEADERS = [
        '日期', '单据编号', '分公司', '品目编号', '品目名称', '规格',
        '数量', '内部编号', '处置方式', '处置金额', '经办人', '备注',
    ]

    def _disposal_rows(self, queryset):
        """直接处置生效单据 → 物资明细行（实例品目逐台一行，数量品目按行一条）。"""
        from apps.transfers.models import TransferLineInstance
        rows = []
        docs = queryset.filter(
            action_type=Transfer.ACTION_RECOVERY,
            回收去向=Transfer.DISPOSE,
            审批状态__in=['已通过', '已入库'],
        ).prefetch_related(
            'lines__item', 'lines__instance_links__instance',
        ).order_by('-调拨日期', '-created_at')
        for t in docs:
            base = {
                '日期': str(t.调拨日期 or ''),
                '单据编号': t.单据编号,
                '分公司': t.调出分公司,
                '处置方式': t.处置方式,
                '处置金额': t.处置金额,
                '经办人': t.经办人 or t.创建人,
                '备注': t.备注,
            }
            for line in t.lines.all():
                spec = line.本批规格 or line.item.specification
                common = {
                    **base,
                    '品目编号': line.item.asset_code,
                    '品目名称': line.item.asset_name,
                    '规格': spec,
                }
                links = list(line.instance_links.select_related('instance'))
                if line.item.management_type == 'instance':
                    for link in links:
                        rows.append({
                            **common,
                            '数量': 1,
                            '内部编号': link.instance.内部编号,
                            '实例ID': str(link.instance_id),
                            '单据ID': str(t.pk),
                        })
                elif line.item.management_type == 'quantity':
                    rows.append({
                        **common, '数量': line.数量, '内部编号': '',
                        '实例ID': '', '单据ID': str(t.pk),
                    })
        return rows

    def _recovery_ledger_queryset(self, request):
        queryset = self.get_queryset().filter(
            action_type=Transfer.ACTION_RECOVERY,
            回收去向=Transfer.DISPOSE,
            审批状态__in=['已通过', '已入库'],
            lines__item__management_type__in=['instance', 'quantity'],
        )
        branches = [
            value.strip() for value in request.query_params.get('fromBranch', '').split(',')
            if value.strip()
        ]
        if branches:
            queryset = queryset.filter(调出分公司__in=branches)
        date_from = request.query_params.get('dateFrom')
        date_to = request.query_params.get('dateTo')
        if date_from:
            queryset = queryset.filter(调拨日期__gte=date_from)
        if date_to:
            queryset = queryset.filter(调拨日期__lte=date_to)
        return queryset.distinct()

    @staticmethod
    def _filter_recovery_ledger_rows(rows, request):
        keyword = (
            request.query_params.get('keyword')
            or request.query_params.get('assetCode')
            or ''
        ).strip().casefold()
        if not keyword:
            return rows
        fields = ('品目编号', '品目名称', '规格', '单据编号')
        return [
            row for row in rows
            if any(keyword in str(row.get(field) or '').casefold() for field in fields)
        ]

    @action(detail=False, methods=['get'], url_path='recovery-ledger')
    def recovery_ledger(self, request):
        """回收台账：直接处置的物资明细流水（管理层查账；筛选分公司/品目/日期）。"""
        queryset = self._recovery_ledger_queryset(request)
        all_rows = self._disposal_rows(queryset)
        rows = self._filter_recovery_ledger_rows(all_rows, request)
        page_size = min(int(request.query_params.get('pageSize', 20) or 20), 100)
        page = int(request.query_params.get('page', 1) or 1)
        start = (page - 1) * page_size
        matching_doc_ids = {row['单据ID'] for row in rows}
        income_queryset = queryset.filter(处置方式='出售')
        if request.query_params.get('keyword') or request.query_params.get('assetCode'):
            income_queryset = income_queryset.filter(pk__in=matching_doc_ids)
        disposal_income = income_queryset.aggregate(
            v=Sum('处置金额'))['v'] or 0
        return Response({
            'count': len(rows),
            'results': rows[start:start + page_size],
            'disposal_income': disposal_income,
        })

    @action(detail=False, methods=['get'], url_path='recovery-ledger/export')
    def recovery_ledger_export(self, request):
        """回收台账导出：列与界面表头一致（遵循筛选）。"""
        import openpyxl
        from django.http import HttpResponse

        queryset = self._recovery_ledger_queryset(request)
        rows = self._filter_recovery_ledger_rows(
            self._disposal_rows(queryset), request,
        )

        wb = openpyxl.Workbook()
        ws = wb.active
        ws.title = '固定物资回收台账'
        ws.append(self.DISPOSAL_LEDGER_HEADERS)
        for row in rows:
            ws.append([row[h] for h in self.DISPOSAL_LEDGER_HEADERS])
        matching_doc_ids = {row['单据ID'] for row in rows}
        income_queryset = queryset.filter(处置方式='出售')
        if request.query_params.get('keyword') or request.query_params.get('assetCode'):
            income_queryset = income_queryset.filter(pk__in=matching_doc_ids)
        disposal_income = income_queryset.aggregate(
            v=Sum('处置金额'))['v'] or 0
        ws.append([])
        ws.append(['处置收入合计（出售）'] + [''] * (len(self.DISPOSAL_LEDGER_HEADERS) - 4)
                  + [float(disposal_income), '', ''])

        output = io.BytesIO()
        wb.save(output)
        output.seek(0)
        response = HttpResponse(
            output.getvalue(),
            content_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        )
        response['Content-Disposition'] = (
            f'attachment; filename="fixed_material_recovery_ledger'
            f'_{timezone.now().strftime("%Y%m%d")}.xlsx"'
        )
        return response

    @action(detail=False, methods=['post'], parser_classes=[MultiPartParser], url_path='import')
    @transaction.atomic
    def import_excel(self, request):
        """批量导入：任一行错误则整份驳回，不创建任何单据。"""
        template_type = request.query_params.get('type', 'transfer')
        if template_type != 'recovery':
            action_type = self.IMPORT_ACTION_TYPES.get(template_type)
            submit_code = transfer_permission_code(action_type, 'submit')
            if not submit_code or not request.user.can(submit_code):
                raise PermissionDenied('批量导入会提交单据，您没有提交该类型单据的权限')

        import openpyxl
        from datetime import datetime as dt
        from django.db import transaction
        from apps.categories.models import Category
        from apps.assets.models import FixedAsset
        from apps.organizations.models import Branch, Department
        from apps.organizations.utils import get_branch_name_set, branch_validation_error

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

        # 回收批量导入已下线（recovery-stock-source-and-cleanup：实例品需页面点选、
        # 数量品无重新入库概念，Excel 无合法内容）；回收统一走页面操作
        if template_type == 'recovery':
            return Response(
                {'detail': '回收批量导入已下线：回收请走页面新建（新模型下回收为页面操作）'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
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

        all_rows = list(ws.iter_rows(values_only=True))
        header_cells = [str(c).strip() for c in (all_rows[0] if all_rows else []) if c is not None and str(c).strip()]
        expected_headers = self.TYPE_TEMPLATES.get(template_type, {}).get('headers', [])
        accepted_header_sets = [set(expected_headers)]
        if template_type == 'assign':
            # 旧版数量品模板仍可使用；新旧模板里的用途列都只兼容、不再读取。
            legacy_headers = set(expected_headers) - {'内部编号'}
            accepted_header_sets.append(legacy_headers)
            accepted_header_sets.append(set(expected_headers) | {'用途'})
            accepted_header_sets.append(legacy_headers | {'用途'})
        if set(header_cells) not in accepted_header_sets:
            missing = [h for h in expected_headers if h not in header_cells]
            extra = [h for h in header_cells if h not in expected_headers]
            wb.close()
            return Response(
                {'detail': '模板已更新，请重新下载最新模板后再填写上传'
                           f'（缺失列：{missing or "无"}；多余列：{extra or "无"}）'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        # 文件指纹防重传（原子占位，transfer-import-strictness）：同上传者同文件
        # 24h 内重传即拒。get_or_create 先占位——DB 唯一约束保证并发请求恰一个拿到
        # 创建权，消除「先查后写」的竞态窗口；窗外旧指纹刷新时间戳开新窗。
        # 占位不回收：修正错误必改内容=新指纹（与提示文案一致）。
        import hashlib
        from datetime import timedelta
        from .models import ImportFingerprint
        file_bytes = file.read()
        file.seek(0)
        fp = hashlib.sha1(file_bytes).hexdigest()
        finger, _created = ImportFingerprint.objects.get_or_create(
            user=request.user, sha1=fp,
        )
        if not _created:
            window_start = timezone.now() - timedelta(hours=24)
            if finger.created_at >= window_start:
                return Response(
                    {'detail': '该文件 24 小时内已导入过，请勿重复上传；如确需重导请修改文件内容'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            ImportFingerprint.objects.filter(pk=finger.pk).update(created_at=timezone.now())

        rows = all_rows[1:]
        imported = 0
        imported_lines = 0
        errors = []
        doc_groups = {}
        seen_instance_codes = {}
        creator = request.user.name or request.user.phone
        valid_branches = get_branch_name_set()
        branch_cache = {b.name: b for b in Branch.objects.all()}
        item_cache = {c.asset_code: c for c in Category.objects.all()}
        dept_cache = {}
        import_savepoint = transaction.savepoint()

        def _resolve_dept(branch_name, dept_name):
            """领用部门按部门名解析行级外键（部门字典全集团扁平）；缓存避免逐行查询。"""
            if dept_name not in dept_cache:
                dept_cache[dept_name] = Department.objects.filter(name=dept_name).first()
            return dept_cache[dept_name]

        def _parse_date(val):
            if hasattr(val, 'strftime'):
                return val
            s = str(val).strip() if val else ''
            if not s:
                raise ValueError('日期为空')
            return dt.strptime(s[:10], '%Y-%m-%d').date()  # 截 datetime 尾巴

        raw_header = list(all_rows[0]) if all_rows else []
        col_map = {}
        for idx, name in enumerate(raw_header):
            key = str(name).strip() if name is not None else ''
            if key and key not in col_map:
                col_map[key] = idx

        def _cell(row, col_name):
            idx = col_map.get(col_name)
            if idx is None or idx >= len(row) or row[idx] is None:
                return ''
            return str(row[idx]).strip()

        def _num(row, col_name):
            idx = col_map.get(col_name)
            if idx is None or idx >= len(row) or row[idx] is None:
                return None
            return row[idx]

        for i, row in enumerate(rows, start=2):
            try:
                # 分公司存在性校验（按类型取相关列）
                if template_type == 'purchase':
                    _branch_err = branch_validation_error(_cell(row, '分公司'), '入库分公司', valid_branches)
                elif template_type == 'assign':
                    _branch_err = branch_validation_error(_cell(row, '分公司'), '调出分公司', valid_branches)
                elif template_type == 'recovery':
                    _branch_err = branch_validation_error(_cell(row, '分公司'), '调出分公司', valid_branches)
                else:  # transfer
                    _branch_err = branch_validation_error(_cell(row, '调出分公司'), '调出分公司', valid_branches) \
                        or branch_validation_error(_cell(row, '调入分公司'), '调入分公司', valid_branches)
                if _branch_err:
                    errors.append(f'第 {i} 行: {_branch_err}')
                    continue

                # 编号户籍校验：导入行必须携带字典内资产编号
                _code = _cell(row, '资产编号')
                if not _code:
                    errors.append(f'第 {i} 行: 资产编号为空')
                    continue
                item = item_cache.get(_code)
                if item is None:
                    errors.append(f'第 {i} 行: 资产编号 {_code} 未在品目字典登记')
                    continue

                def _qty(row, col_name):
                    """数量严格解析（transfer-import-strictness）：空/非数值/非整数
                    小数/非正数 → None（调用处进 errors）——不再默认 1、不再截断。"""
                    raw = _num(row, col_name)
                    if raw is None or raw == '':
                        return None
                    if isinstance(raw, float) and raw.is_integer():
                        q = int(raw)
                    else:
                        try:
                            q = int(str(raw).strip())
                        except (TypeError, ValueError):
                            return None
                    return q if q > 0 else None

                with transaction.atomic():
                    # 采购 9 列：日期|分公司|资产编号|规格型号|供应商|数量|单价|需求部门|备注
                    # 名称经字典联查、金额=数量×单价自动、经办人=导入操作人
                    if template_type == 'purchase':
                        branch_name = _cell(row, '分公司')
                        header = {
                            '调拨日期': _parse_date(_num(row, '采购日期')),
                            '调入分公司': branch_name,
                            '供应商': '',  # 单头退役（第 33 案后）：供应商由明细行承载
                            '需求部门': _cell(row, '需求部门'),
                            '经办人': creator,
                            '备注': _cell(row, '备注'),
                        }
                        qty = _qty(row, '采购数量')
                        if qty is None:
                            errors.append(f'第 {i} 行: 采购数量必须为正整数（不支持小数与空值）')
                            continue
                        price = _num(row, '单价')
                        line_kwargs = {
                            'item': item,
                            '数量': qty,
                            '本批规格': _cell(row, '规格型号'),
                            '供应商': _cell(row, '供应商'),  # 行级：一单多供应商
                            '单价': price,
                            '金额': (round(float(price) * qty, 2) if price is not None else None),
                        }
                        action = Transfer.ACTION_PURCHASE

                    # 领用列：分公司|日期|资产编号|内部编号|数量|使用人|领用部门|备注
                    elif template_type == 'assign':
                        branch_name = _cell(row, '分公司')
                        header = {
                            '调拨日期': _parse_date(_num(row, '日期')),
                            '调出分公司': branch_name,
                        }
                        # 部门和备注属于导入源行对应的领用明细。
                        user_name = _cell(row, '使用人')
                        if not user_name:
                            errors.append(f'第 {i} 行: 使用人不能为空')
                            continue
                        dept_name = _cell(row, '领用部门')
                        if not dept_name:
                            errors.append(f'第 {i} 行: 分公司「{branch_name}」的领用部门不能为空')
                            continue
                        dept = _resolve_dept(branch_name, dept_name)
                        if dept is None:
                            errors.append(
                                f'第 {i} 行: 分公司「{branch_name}」的领用部门「{dept_name}」不存在于部门字典'
                            )
                            continue
                        qty = _qty(row, '领用数量')
                        if qty is None:
                            if item.management_type == 'instance':
                                errors.append(f'第 {i} 行: 实例管理品目每行数量必须为 1')
                            else:
                                errors.append(f'第 {i} 行: 领用数量必须为正整数（不支持小数与空值）')
                            continue
                        line_kwargs = {
                            'item': item,
                            '数量': qty,
                            '使用人': user_name,
                            'department': dept,
                            '备注': _cell(row, '备注'),
                        }
                        action = Transfer.ACTION_ASSIGN

                    else:  # transfer
                        header = {
                            '调拨日期': _parse_date(_num(row, '调拨日期')),
                            '调出分公司': _cell(row, '调出分公司'),
                            '调出部门': _cell(row, '调出部门'),
                            '调入分公司': _cell(row, '调入分公司'),
                            '调入部门': _cell(row, '调入部门'),
                            '调拨原因': _cell(row, '调拨原因'),
                            '调入负责人': _cell(row, '调入负责人'),
                            '经办人': creator,
                            '备注': _cell(row, '备注'),
                        }
                        qty = _qty(row, '调拨数量')
                        if qty is None:
                            errors.append(f'第 {i} 行: 调拨数量必须为正整数（不支持小数与空值）')
                            continue
                        line_kwargs = {'item': item, '数量': qty, '本批规格': _cell(row, '规格型号')}
                        action = Transfer.ACTION_TRANSFER

                    # 范围校验（与表单路径同源）：调拨只校验调出方（修订 3.1），其余双边
                    if action == Transfer.ACTION_TRANSFER:
                        branch_args = (branch_cache.get(header.get('调出分公司', '')),)
                    else:
                        branch_args = (
                            branch_cache.get(header.get('调出分公司', '')),
                            branch_cache.get(header.get('调入分公司', '')) if header.get('调入分公司') else None,
                        )
                    try:
                        validate_branches_in_scope(request.user, *branch_args)
                    except ValidationError:
                        errors.append(f'第 {i} 行: 调出/调入分公司不在你的授权范围')
                        continue
                    # Re-read under the shared item lock so migration cannot
                    # leave this import validated against a stale item type.
                    lock_line_item_categories([line_kwargs])
                    item = line_kwargs['item']
                    if action == Transfer.ACTION_ASSIGN:
                        internal_code = _cell(row, '内部编号')
                        if item.management_type == 'instance':
                            if not request.user.can('view_instances'):
                                raise PermissionDenied('创建含实例管理品目的单据需要查看实例档案权限')
                            if internal_code:
                                first_row = seen_instance_codes.get(internal_code)
                                if first_row is not None:
                                    errors.append(
                                        f'第 {i} 行: 编号 {internal_code} 与第 {first_row} 行重复引用'
                                    )
                                    continue
                                seen_instance_codes[internal_code] = i
                            if qty != 1:
                                errors.append(f'第 {i} 行: 实例管理品目每行数量必须为 1')
                                continue
                            if internal_code:
                                branch = branch_cache.get(branch_name)
                                instance = FixedAsset.objects.filter(
                                    branch=branch,
                                    内部编号=internal_code,
                                ).first()
                                if instance is None:
                                    errors.append(
                                        f'第 {i} 行: 编号 {internal_code} 在 {branch_name} 不存在'
                                    )
                                    continue
                                line_kwargs['instances'] = [instance]
                        elif internal_code:
                            errors.append(f'第 {i} 行: 非实例管理品目不能填写内部编号')
                            continue

                    lock_line_item_instances([line_kwargs])
                    instances = line_kwargs.get('instances') or []
                    if instances and action == Transfer.ACTION_ASSIGN:
                        instance = instances[0]
                        branch = branch_cache.get(branch_name)
                        if instance.内部编号 != internal_code or instance.branch_id != branch.pk:
                            errors.append(
                                f'第 {i} 行: 编号 {internal_code} 在 {branch_name} 不存在'
                            )
                            continue
                        if instance.item_id != item.pk:
                            errors.append(f'第 {i} 行: 编号 {internal_code} 品目不符')
                            continue

                    validate_line_items_instances(
                        action,
                        branch_cache.get(header.get('调出分公司', '')),
                        branch_cache.get(header.get('调入分公司', '')) if header.get('调入分公司') else None,
                        Transfer.ASSIGN_SOURCE_STOCK,
                        [line_kwargs],
                        recovery_dest=Transfer.RESTOCK,
                        exclude_transfer_id=None,
                    )

                    # ── 建单（采购/领用：单头键相同的行合并一张多明细单；调拨/回收：一行一单） ──
                    if action in (Transfer.ACTION_PURCHASE, Transfer.ACTION_ASSIGN):
                        # 分组键不含备注（行间备注差异不拆单，备注取组内首行）
                        if action == Transfer.ACTION_PURCHASE:
                            # 供应商行级承载（单头退役）：同日期+公司+部门合单，行各带供应商
                            group_key = (
                                header['调拨日期'], header.get('调入分公司', ''),
                                header.get('需求部门', ''),
                            )
                        else:
                            group_key = (
                                header['调拨日期'], header.get('调出分公司', ''),
                            )
                        bucket = doc_groups.setdefault(group_key, {'action': action, 'header': header, 'lines': []})
                        bucket['lines'].append(line_kwargs)
                        imported_lines += 1
                        continue  # 组建单延后到循环外（同组行级错误已 continue 不入组，天然隔离）

                    # 分公司语义化建单（导入路径）：单公司类型经 所属分公司，调拨经双参
                    _from_b = branch_cache.get(header.get('调出分公司', ''))
                    _to_b = branch_cache.get(header.get('调入分公司', '')) if header.get('调入分公司') else None
                    if action == Transfer.ACTION_TRANSFER:
                        _branch_kwargs = {'调出分公司': _from_b, '调入分公司': _to_b}
                    elif action == Transfer.ACTION_PURCHASE:
                        _branch_kwargs = {'所属分公司': _to_b}  # 采购=入库方
                    else:
                        _branch_kwargs = {'所属分公司': _from_b}
                    header['审批状态'] = '待审批'
                    header['创建人'] = creator
                    header['单据编号'] = generate_document_number(action, header['调拨日期'])
                    transfer = Transfer.build(action, header, **_branch_kwargs)
                    transfer.created_by = request.user
                    transfer.save()
                    TransferLine.objects.create(transfer=transfer, 行号=1, **line_kwargs)
                _notify_created(transfer)
                imported += 1
            except ValidationError as e:
                detail = e.detail
                msg = detail.get('detail') if isinstance(detail, dict) else detail
                errors.append(f'第 {i} 行: {msg}')
            except PermissionDenied:
                raise
            except Exception as e:
                errors.append(f'第 {i} 行: {str(e)}')

        if errors:
            transaction.savepoint_rollback(import_savepoint)
            wb.close()
            return Response(
                {
                    'detail': '文件存在错误，已驳回，未导入任何单据',
                    'imported': 0,
                    'imported_lines': 0,
                    'errors': errors,
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        # 采购/领用分组建单：一组 = 一张多明细行单（单头键内行全合法才入组）
        for bucket in doc_groups.values():
            action = bucket['action']
            header = dict(bucket['header'])
            with transaction.atomic():
                lock_line_item_categories(bucket['lines'])
                lock_line_item_instances(bucket['lines'])
                _from_b = branch_cache.get(header.get('调出分公司', ''))
                _to_b = branch_cache.get(header.get('调入分公司', '')) if header.get('调入分公司') else None
                for line in bucket['lines']:
                    validate_line_items_instances(
                        action, _from_b, _to_b,
                        Transfer.ASSIGN_SOURCE_STOCK, [line],
                        recovery_dest=Transfer.RESTOCK,
                        exclude_transfer_id=None,
                    )
                if action == Transfer.ACTION_PURCHASE:
                    _branch_kwargs = {'所属分公司': _to_b}
                else:
                    _branch_kwargs = {'所属分公司': _from_b}
                header['审批状态'] = '待审批'
                header['创建人'] = creator
                header['单据编号'] = generate_document_number(action, header['调拨日期'])
                transfer = Transfer.build(action, header, **_branch_kwargs)
                transfer.created_by = request.user
                transfer.save()
                _build_lines(transfer, bucket['lines'])
            _notify_created(transfer)
            imported += 1

        transaction.savepoint_commit(import_savepoint)
        wb.close()
        return Response({'imported': imported, 'imported_lines': imported_lines, 'errors': errors})
