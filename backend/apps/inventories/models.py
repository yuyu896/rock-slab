from django.db import models
from django.db.models import Q
from core.models import UUIDModel, TimestampedModel


class InventoryTask(UUIDModel, TimestampedModel):
    """盘点任务"""
    STATUS_CHOICES = [
        ('pending', '待盘点'),
        ('in_progress', '盘点中'),
        ('pending_review', '待审核'),
        ('completed', '已完成'),
        ('rejected', '已驳回'),
        ('cancelled', '已作废'),
    ]
    MISSED_RULE_CHOICES = [
        ('keep', '保持不变'),
        ('zero', '清零处理'),
    ]
    REPEAT_RULE_CHOICES = [
        ('last', '以最后一次为准'),
        ('accumulate', '累计数量'),
    ]

    name = models.CharField('任务名称', max_length=200)
    branch = models.ForeignKey(
        'organizations.Branch', on_delete=models.SET_NULL,
        null=True, blank=True, related_name='inventory_tasks',
        verbose_name='盘点分公司',
    )
    category = models.ForeignKey(
        'categories.Category', on_delete=models.SET_NULL,
        null=True, blank=True, related_name='inventory_tasks',
        verbose_name='资产类目',
    )
    # 台账盘目标库别（department 为空的台账盘任务生效；实例盘固定盘在用实例）
    BIN_STOCK = 'stock'
    BIN_RECYCLE = 'recycle'
    STOCK_BIN_CHOICES = [
        (BIN_STOCK, '在库'),
        (BIN_RECYCLE, '回收库'),
    ]
    stock_bin = models.CharField(
        '库别', max_length=20, choices=STOCK_BIN_CHOICES, default=BIN_STOCK,
    )
    # 盘点方式显式化：stock=台账盘点 / instance=实例盘点（全分公司在用实例，逐台核对，差异不自动改账）
    KIND_STOCK = 'stock'
    KIND_INSTANCE = 'instance'
    KIND_CHOICES = [
        (KIND_STOCK, '台账盘点'),
        (KIND_INSTANCE, '实例盘点'),
    ]
    kind = models.CharField(
        '盘点方式', max_length=20, choices=KIND_CHOICES, default=KIND_STOCK,
    )
    # 部门维度已退役（存量实例盘任务的档案字段，仅展示，不参与任何逻辑）
    department = models.ForeignKey(
        'organizations.Department', on_delete=models.SET_NULL,
        null=True, blank=True, related_name='inventory_tasks',
        verbose_name='盘点部门（实例盘）',
    )
    status = models.CharField(
        '状态', max_length=20,
        choices=STATUS_CHOICES, default='pending',
    )
    missed_rule = models.CharField(
        '漏盘规则', max_length=20,
        choices=MISSED_RULE_CHOICES, default='keep',
    )
    repeat_rule = models.CharField(
        '重复盘点规则', max_length=20,
        choices=REPEAT_RULE_CHOICES, default='last',
    )
    created_by = models.ForeignKey(
        'users.User', on_delete=models.SET_NULL,
        null=True, blank=True, related_name='created_inventory_tasks',
        verbose_name='创建人',
    )
    created_by_name = models.CharField('创建人姓名快照', max_length=100, blank=True, default='')
    started_at = models.DateTimeField('开始时间', null=True, blank=True)
    submitted_at = models.DateTimeField('提交时间', null=True, blank=True)
    completed_at = models.DateTimeField('完成时间', null=True, blank=True)
    rejected_at = models.DateTimeField('驳回时间', null=True, blank=True)
    rejected_by = models.ForeignKey(
        'users.User', on_delete=models.SET_NULL,
        null=True, blank=True, related_name='rejected_inventory_tasks',
        verbose_name='驳回人',
    )
    rejected_by_name = models.CharField('驳回人姓名快照', max_length=100, blank=True, default='')
    reject_reason = models.TextField('驳回原因', blank=True, default='')

    # State machine: valid transitions
    TRANSITIONS = {
        'pending': ['in_progress', 'cancelled'],
        'in_progress': ['pending_review', 'cancelled'],
        'pending_review': ['completed', 'rejected'],
        'rejected': ['in_progress', 'cancelled'],
        'completed': [],
        'cancelled': [],
    }

    class Meta:
        db_table = 'inventories_task'
        ordering = ['-created_at']
        verbose_name = '盘点任务'
        verbose_name_plural = '盘点任务'
        indexes = [
            models.Index(fields=['branch', 'status'], name='inventories_task_branch_status'),
        ]

    def __str__(self):
        return self.name

    def can_transition(self, new_status):
        return new_status in self.TRANSITIONS.get(self.status, [])

    @property
    def is_instance_inventory(self):
        """kind=instance 即实例盘（逐台核对全分公司在用实例，差异不自动改账）。"""
        return self.kind == self.KIND_INSTANCE


class InventoryItem(UUIDModel, TimestampedModel):
    """盘点项"""
    RESULT_CHOICES = [
        ('matched', '正常'),
        ('surplus', '盘盈'),
        ('missing', '盘亏'),
        ('unchecked', '未盘点'),
    ]

    task = models.ForeignKey(
        InventoryTask, on_delete=models.CASCADE,
        related_name='items', verbose_name='盘点任务',
    )
    stock = models.ForeignKey(
        'assets.AssetStock', on_delete=models.CASCADE,
        related_name='inventory_items', verbose_name='台账行',
    )
    expected_qty = models.IntegerField('应盘数量', default=0)
    actual_qty = models.IntegerField('实盘数量', null=True, blank=True)
    result = models.CharField(
        '盘点结果', max_length=20,
        choices=RESULT_CHOICES, default='unchecked',
    )
    check_count = models.IntegerField('盘点次数', default=0)
    checked_by = models.ForeignKey(
        'users.User', on_delete=models.SET_NULL,
        null=True, blank=True, related_name='checked_items',
        verbose_name='盘点人',
    )
    checked_by_name = models.CharField('盘点人姓名快照', max_length=100, blank=True, default='')
    checked_at = models.DateTimeField('盘点时间', null=True, blank=True)
    remarks = models.TextField('备注', blank=True, default='')

    class Meta:
        db_table = 'inventories_item'
        ordering = ['created_at']
        verbose_name = '盘点项'
        verbose_name_plural = '盘点项'
        constraints = [
            models.UniqueConstraint(fields=['task', 'stock'], name='uniq_inventory_task_stock'),
        ]

    def __str__(self):
        return f'{self.task.name} - {self.stock.item.asset_name}'


class InventoryInstanceItem(UUIDModel, TimestampedModel):
    """实例盘项 —— 部门维度的在用实例快照（一台一行，逐台核对）。

    仅实例盘任务（task.department 非空）生成；核对是布尔结果（found→matched /
    未找到→missing），无数量语义；差异不自动改账（盘亏走报告待跟进 + 人工回收单）。
    """

    RESULT_CHOICES = [
        ('matched', '已找到'),
        ('missing', '未找到'),
        ('unchecked', '未核对'),
    ]
    CORRECTION_STATUS_NONE = 'none'
    CORRECTION_STATUS_NEEDS_REVIEW = 'needs_review'
    CORRECTION_STATUS_CONFIRMED = 'confirmed'
    CORRECTION_STATUS_APPLIED = 'applied'
    CORRECTION_STATUS_CHOICES = [
        (CORRECTION_STATUS_NONE, '无更正'),
        (CORRECTION_STATUS_NEEDS_REVIEW, '待复核'),
        (CORRECTION_STATUS_CONFIRMED, '已确认'),
        (CORRECTION_STATUS_APPLIED, '已生效'),
    ]

    task = models.ForeignKey(
        InventoryTask, on_delete=models.CASCADE,
        related_name='instance_items', verbose_name='盘点任务',
    )
    instance = models.ForeignKey(
        'assets.FixedAsset', on_delete=models.CASCADE,
        related_name='inventory_items', verbose_name='实例',
    )
    result = models.CharField(
        '核对结果', max_length=20,
        choices=RESULT_CHOICES, default='unchecked',
    )
    check_count = models.IntegerField('核对次数', default=0)
    checked_by = models.ForeignKey(
        'users.User', on_delete=models.SET_NULL,
        null=True, blank=True, related_name='checked_instance_items',
        verbose_name='核对人',
    )
    checked_by_name = models.CharField('核对人姓名快照', max_length=100, blank=True, default='')
    checked_at = models.DateTimeField('核对时间', null=True, blank=True)
    remarks = models.TextField('备注', blank=True, default='')
    proposed_assignee = models.CharField('拟使用人', max_length=100, blank=True, default='')
    proposed_department = models.ForeignKey(
        'organizations.Department', on_delete=models.SET_NULL,
        null=True, blank=True, related_name='inventory_assignee_corrections',
        verbose_name='拟使用部门',
    )
    assignee_correction_reason = models.TextField('使用人更正原因', blank=True, default='')
    assignee_before_snapshot = models.CharField('更正前使用人快照', max_length=100, blank=True, default='')
    department_before_snapshot = models.CharField('更正前部门快照', max_length=100, blank=True, default='')
    department_id_before_snapshot = models.CharField('更正前部门 ID 快照', max_length=36, blank=True, default='')
    correction_status = models.CharField(
        '使用人更正状态', max_length=20,
        choices=CORRECTION_STATUS_CHOICES, default=CORRECTION_STATUS_NONE,
    )
    correction_submitted_by = models.ForeignKey(
        'users.User', on_delete=models.SET_NULL,
        null=True, blank=True, related_name='submitted_inventory_assignee_corrections',
        verbose_name='更正提交人',
    )
    correction_submitted_by_name = models.CharField('更正提交人姓名快照', max_length=100, blank=True, default='')
    correction_submitted_at = models.DateTimeField('更正提交时间', null=True, blank=True)
    correction_confirmed_by = models.ForeignKey(
        'users.User', on_delete=models.SET_NULL,
        null=True, blank=True, related_name='confirmed_inventory_assignee_corrections',
        verbose_name='更正确认人',
    )
    correction_confirmed_by_name = models.CharField('更正确认人姓名快照', max_length=100, blank=True, default='')
    correction_confirmed_at = models.DateTimeField('更正确认时间', null=True, blank=True)

    class Meta:
        db_table = 'inventories_instance_item'
        ordering = ['instance__内部编号']
        verbose_name = '实例盘项'
        verbose_name_plural = '实例盘项'
        constraints = [
            models.UniqueConstraint(fields=['task', 'instance'], name='uniq_inventory_task_instance'),
        ]

    def __str__(self):
        return f'{self.task.name} - {self.instance.内部编号}'


class InventoryCheck(UUIDModel, TimestampedModel):
    """盘点记录 - supports multi-person collaborative inventory."""
    task = models.ForeignKey(
        InventoryTask, on_delete=models.CASCADE,
        related_name='checks', verbose_name='盘点任务',
    )
    item = models.ForeignKey(
        InventoryItem, on_delete=models.CASCADE,
        related_name='check_records', verbose_name='盘点项',
    )
    stock = models.ForeignKey(
        'assets.AssetStock', on_delete=models.CASCADE,
        related_name='inventory_checks', verbose_name='台账行',
    )
    qty = models.IntegerField('盘点数量')
    checked_by = models.ForeignKey(
        'users.User', on_delete=models.SET_NULL,
        null=True, blank=True, related_name='inventory_checks',
        verbose_name='盘点人',
    )
    checked_by_name = models.CharField('盘点人姓名快照', max_length=100, blank=True, default='')
    checked_at = models.DateTimeField('盘点时间', auto_now_add=True)
    device = models.CharField('设备信息', max_length=200, blank=True, default='')

    class Meta:
        db_table = 'inventories_check'
        ordering = ['-checked_at']
        verbose_name = '盘点记录'
        verbose_name_plural = '盘点记录'

    def __str__(self):
        return f'{self.task.name} - {self.stock.item.asset_name} - {self.qty}'

# 盘点锁定状态集（台账冻结口径：流转创建/审批、台账导入确认三路共用）
INVENTORY_LOCKED_STATUSES = ('in_progress', 'pending_review')


def lock_branch_inventory_rows(branch_ids=None):
    """Lock branch rows in one order so inventory starts and stock writers serialize."""
    from django.db import connections
    from django.db.utils import DEFAULT_DB_ALIAS
    from apps.organizations.models import Branch

    branches = Branch.objects.all()
    if branch_ids is not None:
        branch_ids = set(branch_ids)
        if not branch_ids:
            return []
        branches = branches.filter(pk__in=branch_ids)
    if connections[DEFAULT_DB_ALIAS].features.has_select_for_no_key_update:
        branches = branches.select_for_update(no_key=True)
    else:
        branches = branches.select_for_update()
    return list(branches.order_by('id'))


def branch_inventory_locked(branch, exclude_task_id=None):
    """分公司是否被本地或全集团盘点任务锁定。"""
    tasks = InventoryTask.objects.filter(
        Q(branch=branch) | Q(branch__isnull=True),
        status__in=INVENTORY_LOCKED_STATUSES,
    )
    if exclude_task_id is not None:
        tasks = tasks.exclude(pk=exclude_task_id)
    return tasks.exists()
