"""Safe, resource-specific projections for audit log change snapshots."""

from copy import deepcopy
from dataclasses import dataclass

from .utils import mask_sensitive


@dataclass(frozen=True)
class SnapshotField:
    key: str
    label: str
    before_key: str
    after_key: str


SNAPSHOT_FIELDS = {
    'User': (
        SnapshotField('name', '姓名', 'name', 'name'),
        SnapshotField('role', '岗位', 'role', 'role'),
        SnapshotField('status', '状态', 'status', 'status'),
        SnapshotField('system_avatar', '预设头像', 'system_avatar', 'system_avatar'),
        SnapshotField('branch', '分公司标识', 'branch_id', 'branch'),
        SnapshotField('team', '行政组标识', 'team_id', 'team'),
    ),
    'Transfer': (
        SnapshotField('document_number', '单据编号', '单据编号', '单据编号'),
        SnapshotField('action_type', '单据类型', 'action_type', 'action_type'),
        SnapshotField('date', '单据日期', '调拨日期', '调拨日期'),
        SnapshotField('source_branch', '调出分公司', '调出分公司', '调出分公司'),
        SnapshotField('destination_branch', '调入分公司', '调入分公司', '调入分公司'),
        SnapshotField('status', '审批状态', '审批状态', '审批状态'),
        SnapshotField('operator', '经办人', '经办人', '经办人'),
        SnapshotField('supplier', '供应商', '供应商', '供应商'),
        SnapshotField('purpose', '用途', '用途', '用途'),
        SnapshotField('disposal_method', '处置方式', '处置方式', '处置方式'),
        SnapshotField('disposal_amount', '处置金额', '处置金额', '处置金额'),
    ),
    'InventoryTask': (
        SnapshotField('name', '任务名称', 'name', 'name'),
        SnapshotField('branch', '分公司标识', 'branch_id', 'branch'),
        SnapshotField('category', '资产类目标识', 'category_id', 'category'),
        SnapshotField('stock_bin', '库别', 'stock_bin', 'stock_bin'),
        SnapshotField('kind', '盘点方式', 'kind', 'kind'),
        SnapshotField('status', '状态', 'status', 'status'),
        SnapshotField('missed_rule', '漏盘规则', 'missed_rule', 'missed_rule'),
        SnapshotField('repeat_rule', '重复盘点规则', 'repeat_rule', 'repeat_rule'),
        SnapshotField('started_at', '开始时间', 'started_at', 'started_at'),
        SnapshotField('submitted_at', '提交时间', 'submitted_at', 'submitted_at'),
        SnapshotField('completed_at', '完成时间', 'completed_at', 'completed_at'),
    ),
}


def _copy_snapshot(data):
    if not isinstance(data, dict):
        return None
    return mask_sensitive(deepcopy(data))


def _is_display_value(value):
    return value is None or isinstance(value, (str, int, float, bool))


def _has_masked_password(data):
    if isinstance(data, dict):
        return any(
            (key == 'password' and value == '***') or _has_masked_password(value)
            for key, value in data.items()
        )
    if isinstance(data, list):
        return any(_has_masked_password(value) for value in data)
    return False


def project_audit_snapshot(resource_type, before_data, after_data, is_success):
    """Return only mapped scalar fields with confirmed before/after semantics."""
    fields = SNAPSHOT_FIELDS.get(resource_type)
    if fields is None:
        return {
            'state': 'unavailable',
            'message': '此资源类型暂不支持字段对比',
            'fields': [],
            'masked_fields': [],
        }

    before = _copy_snapshot(before_data)
    # Failed response payloads are validation/error data, not resource after-state.
    after = _copy_snapshot(after_data) if is_success else None
    has_before = before is not None
    has_after = after is not None

    if not has_before and not has_after:
        return {
            'state': 'unavailable',
            'message': '此日志未记录可比较的字段快照',
            'fields': [],
            'masked_fields': [],
        }

    state = 'comparable' if has_before and has_after else 'before_only' if has_before else 'after_only'
    changes = []
    for snapshot_field in fields:
        before_present = has_before and snapshot_field.before_key in before
        after_present = has_after and snapshot_field.after_key in after
        if not before_present and not after_present:
            continue

        before_value = before[snapshot_field.before_key] if before_present else None
        after_value = after[snapshot_field.after_key] if after_present else None
        if before_present and not _is_display_value(before_value):
            continue
        if after_present and not _is_display_value(after_value):
            continue
        if before_present and after_present and type(before_value) is type(after_value) and before_value == after_value:
            continue

        changes.append({
            'key': snapshot_field.key,
            'label': snapshot_field.label,
            'before_present': before_present,
            'before_value': before_value,
            'after_present': after_present,
            'after_value': after_value,
        })

    return {
        'state': state,
        'message': None if changes else '没有可确认的字段变化',
        'fields': changes,
        'masked_fields': [
            {'key': 'password', 'label': '密码', 'value': '***'},
        ] if any(_has_masked_password(data) for data in (before, after) if data is not None) else [],
    }
