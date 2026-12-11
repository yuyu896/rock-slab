"""Stable display labels and complete filter options for audit codes."""

from .models import AuditLog


EXTENDED_ACTION_LABELS = {
    'change_password': '修改密码',
    'purchase': '采购入库',
    'assign': '领用',
    'transfer': '调拨',
    'recovery': '回收',
    'inbound_reject': '调入方驳回',
    'submit': '提交',
    'resubmit': '重新提交',
    'withdraw': '撤回',
    'start': '开始',
    'cancel': '作废',
    'rematch': '重新对账',
}

ACTION_LABELS = {
    **dict(AuditLog.ACTION_CHOICES),
    **EXTENDED_ACTION_LABELS,
}

RESOURCE_LABELS = {
    'Asset': '资产',
    'AssetStock': '资产台账',
    'FixedAsset': '固定资产实例',
    'LedgerAdjustment': '台账调整单',
    'Transfer': '流转单',
    'InventoryTask': '盘点任务',
    'ReconciliationTask': '租赁对账任务',
    'ReconciliationIssue': '对账差异',
    'User': '员工',
    'user_authorization': '用户授权',
    'position_permission_baseline': '岗位权限基线',
    'Token': '登录会话',
}


def audit_action_label(code):
    """Return the registered display name, preserving unrecognized codes."""
    return ACTION_LABELS.get(code, code)


def build_audit_filter_options(queryset):
    """Combine stable known values with every distinct value in this queryset."""
    known_actions = [
        {'value': code, 'label': label}
        for code, label in ACTION_LABELS.items()
    ]
    known_resources = [
        {'value': code, 'label': label}
        for code, label in RESOURCE_LABELS.items()
    ]

    action_codes = set(
        queryset.order_by().exclude(action='').values_list('action', flat=True).distinct()
    )
    resource_codes = set(
        queryset.order_by().exclude(resource_type='').values_list('resource_type', flat=True).distinct()
    )

    known_action_codes = set(ACTION_LABELS)
    known_resource_codes = set(RESOURCE_LABELS)
    known_actions.extend(
        {'value': code, 'label': code}
        for code in sorted(action_codes - known_action_codes)
    )
    known_resources.extend(
        {'value': code, 'label': code}
        for code in sorted(resource_codes - known_resource_codes)
    )

    return {'actions': known_actions, 'resources': known_resources}
