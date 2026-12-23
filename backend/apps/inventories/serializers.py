from rest_framework import serializers
from apps.organizations.models import Branch, Department
from .models import InventoryTask, InventoryItem, InventoryInstanceItem, InventoryCheck


class InventoryItemSerializer(serializers.ModelSerializer):
    asset_code = serializers.CharField(source='stock.item.asset_code', read_only=True)
    asset_name = serializers.CharField(source='stock.item.asset_name', read_only=True)
    branch_name = serializers.CharField(source='stock.branch.name', read_only=True)

    class Meta:
        model = InventoryItem
        fields = [
            'id', 'task', 'stock', 'asset_code', 'asset_name', 'branch_name',
            'expected_qty', 'actual_qty',
            'result', 'check_count', 'checked_by', 'checked_by_name', 'checked_at',
            'remarks', 'created_at', 'updated_at',
        ]
        read_only_fields = ['created_at', 'updated_at']


class InventoryCheckSerializer(serializers.ModelSerializer):
    checked_by_name = serializers.SerializerMethodField()
    asset_code = serializers.CharField(source='stock.item.asset_code', read_only=True)
    asset_name = serializers.CharField(source='stock.item.asset_name', read_only=True)

    def get_checked_by_name(self, obj):
        return obj.checked_by_name or (obj.checked_by.name if obj.checked_by else '')

    class Meta:
        model = InventoryCheck
        fields = [
            'id', 'task', 'item', 'stock', 'qty',
            'checked_by', 'checked_by_name', 'checked_at', 'device',
            'asset_code', 'asset_name',
        ]
        read_only_fields = ['checked_at']


class InventoryInstanceItemSerializer(serializers.ModelSerializer):
    """实例盘项 —— 逐台核对行（含实例档案展示字段与分组键）。"""

    instance_code = serializers.CharField(source='instance.内部编号', read_only=True)
    serial_number = serializers.CharField(source='instance.序列号', read_only=True)
    item_id = serializers.CharField(source='instance.item.id', read_only=True)
    unit = serializers.CharField(source='instance.item.unit', read_only=True)
    asset_code = serializers.CharField(source='instance.item.asset_code', read_only=True)
    asset_name = serializers.CharField(source='instance.item.asset_name', read_only=True)
    holder = serializers.CharField(source='instance.使用人', read_only=True)
    department_id = serializers.CharField(source='instance.department_id', read_only=True, allow_null=True)
    instance_status = serializers.CharField(source='instance.当前状态', read_only=True)
    department = serializers.CharField(source='instance.department.name', read_only=True, default='')
    proposed_department_name = serializers.CharField(
        source='proposed_department.name', read_only=True, default='',
    )

    class Meta:
        model = InventoryInstanceItem
        fields = [
            'id', 'task', 'instance', 'instance_code', 'serial_number',
            'item_id', 'unit', 'asset_code', 'asset_name', 'holder', 'department', 'department_id',
            'result', 'check_count', 'checked_by', 'checked_by_name', 'checked_at',
            'remarks', 'created_at', 'updated_at',
            'instance_status', 'proposed_assignee', 'proposed_department',
            'proposed_department_name', 'assignee_correction_reason',
            'assignee_before_snapshot', 'department_before_snapshot',
            'department_id_before_snapshot', 'correction_status',
            'correction_submitted_by', 'correction_submitted_by_name',
            'correction_submitted_at', 'correction_confirmed_by',
            'correction_confirmed_by_name', 'correction_confirmed_at',
        ]
        read_only_fields = ['created_at', 'updated_at']


class InventoryTaskSerializer(serializers.ModelSerializer):
    # 分公司必填（空值会触发全公司盘点项生成 + check 永远 404），创建后不可变更
    branch = serializers.PrimaryKeyRelatedField(
        queryset=Branch.objects.all(), required=True, allow_null=False,
    )
    inventory_kind = serializers.CharField(source='kind', read_only=True)
    branch_name = serializers.CharField(source='branch.name', read_only=True, default='')
    total_count = serializers.SerializerMethodField()
    checked_count = serializers.SerializerMethodField()
    # 部门维度已退役：存量任务的档案字段，只读展示
    department_name = serializers.CharField(source='department.name', read_only=True, default='')

    class Meta:
        model = InventoryTask
        fields = [
            'id', 'name', 'branch', 'branch_name', 'category', 'stock_bin', 'kind',
            'department', 'department_name',
            'status', 'missed_rule', 'repeat_rule', 'created_by', 'created_by_name', 'inventory_kind',
            'total_count', 'checked_count',
            'started_at', 'submitted_at', 'completed_at',
            'rejected_at', 'rejected_by', 'rejected_by_name', 'reject_reason',
            'created_at', 'updated_at',
        ]
        read_only_fields = ['created_at', 'updated_at', 'department']
        extra_kwargs = {
            # 状态只经状态机动作流转，不接受 API 直改
            'status': {'read_only': True},
        }

    @staticmethod
    def _count_from_annotation(obj, name, fallback):
        value = getattr(obj, name, None)
        return int(value) if value is not None else fallback()

    def get_total_count(self, obj):
        return self._count_from_annotation(
            obj,
            'mobile_total_count',
            lambda: obj.instance_items.count() if obj.is_instance_inventory else obj.items.count(),
        )

    def get_checked_count(self, obj):
        return self._count_from_annotation(
            obj,
            'mobile_checked_count',
            lambda: (
                obj.instance_items.filter(result__in=['matched', 'missing']).count()
                if obj.is_instance_inventory
                else obj.items.filter(result__in=['matched', 'surplus', 'missing']).count()
            ),
        )

    def update(self, instance, validated_data):
        validated_data.pop('branch', None)
        return super().update(instance, validated_data)

    def validate(self, attrs):
        # 回收库库别已退役（现场管理无回收库概念）：新建/编辑均不可选
        stock_bin = attrs.get('stock_bin') or getattr(self.instance, 'stock_bin', None)
        if 'stock_bin' in attrs and attrs['stock_bin'] == 'recycle':
            raise serializers.ValidationError(
                {'stock_bin': '回收库库别已退役（盘点库别仅支持在库）'}
            )
        return attrs


class InventoryTaskListSerializer(serializers.ModelSerializer):
    """Lighter serializer for list views."""

    inventory_kind = serializers.CharField(source='kind', read_only=True)
    branch_name = serializers.CharField(source='branch.name', read_only=True, default='')
    total_count = serializers.SerializerMethodField()
    checked_count = serializers.SerializerMethodField()

    class Meta:
        model = InventoryTask
        fields = [
            'id', 'name', 'branch', 'branch_name', 'category', 'stock_bin', 'kind', 'department', 'status',
            'missed_rule', 'repeat_rule', 'created_by', 'created_by_name', 'inventory_kind',
            'total_count', 'checked_count',
            'started_at', 'submitted_at', 'completed_at',
            'rejected_at', 'rejected_by', 'rejected_by_name', 'reject_reason',
            'created_at', 'updated_at',
        ]
        read_only_fields = ['created_at', 'updated_at']

    @staticmethod
    def _count_from_annotation(obj, name, fallback):
        value = getattr(obj, name, None)
        return int(value) if value is not None else fallback()

    def get_total_count(self, obj):
        return self._count_from_annotation(
            obj,
            'mobile_total_count',
            lambda: obj.instance_items.count() if obj.is_instance_inventory else obj.items.count(),
        )

    def get_checked_count(self, obj):
        return self._count_from_annotation(
            obj,
            'mobile_checked_count',
            lambda: (
                obj.instance_items.filter(result__in=['matched', 'missing']).count()
                if obj.is_instance_inventory
                else obj.items.filter(result__in=['matched', 'surplus', 'missing']).count()
            ),
        )


class CheckItemSerializer(serializers.Serializer):
    """Serializer for the check action (single item check)."""
    stock_id = serializers.CharField()
    qty = serializers.IntegerField(min_value=0)
    remarks = serializers.CharField(required=False, default='')


class CheckInstanceSerializer(serializers.Serializer):
    """Serializer for the check-instance action (逐台核对)."""
    instance_id = serializers.CharField()
    found = serializers.BooleanField()
    remarks = serializers.CharField(required=False, default='')


class AssigneeCorrectionSerializer(serializers.Serializer):
    """Input contract for a task-scoped, approval-pending instance correction."""

    action = serializers.ChoiceField(choices=['save', 'confirm', 'clear'])
    assignee = serializers.CharField(max_length=100, required=False, allow_blank=True, trim_whitespace=True)
    department = serializers.PrimaryKeyRelatedField(
        queryset=Department.objects.all(), required=False,
    )
    reason = serializers.CharField(required=False, allow_blank=True, trim_whitespace=True)

    def validate(self, attrs):
        allowed = {'action', 'assignee', 'department', 'reason'}
        unknown = set(self.initial_data) - allowed
        if unknown:
            raise serializers.ValidationError({'detail': f'Unsupported fields: {", ".join(sorted(unknown))}'})

        action = attrs['action']
        if action == 'save':
            if not attrs.get('assignee', '').strip():
                raise serializers.ValidationError({'assignee': ['Assignee cannot be blank']})
        elif set(attrs) != {'action'}:
            raise serializers.ValidationError({'detail': f'{action} does not accept correction fields'})
        return attrs


class RejectSerializer(serializers.Serializer):
    """Serializer for the reject action."""
    reason = serializers.CharField()


class RecountSerializer(serializers.Serializer):
    """Serializer for the recount action (selective recount)."""
    reset_scope = serializers.ChoiceField(
        choices=['all', 'abnormal_only'],
        default='all',
        required=False,
    )


class InventoryProgressSerializer(serializers.Serializer):
    """Serializer for the progress read-only endpoint."""
    totalItems = serializers.IntegerField()
    checkedItems = serializers.IntegerField()
    matchedCount = serializers.IntegerField()
    surplusCount = serializers.IntegerField()
    missingCount = serializers.IntegerField()
    uncheckedCount = serializers.IntegerField()
    matchRate = serializers.FloatField(required=False)
    surplusRate = serializers.FloatField(required=False)
    missingRate = serializers.FloatField(required=False)


class InventoryReportSerializer(serializers.Serializer):
    """Serializer for the report read-only endpoint."""
    task = InventoryTaskSerializer()
    progress = InventoryProgressSerializer()
    items = InventoryItemSerializer(many=True)
