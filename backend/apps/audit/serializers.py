from datetime import UTC

from rest_framework import serializers
from .models import AuditLog
from .snapshots import project_audit_snapshot
from .catalog import audit_action_label


class SnapshotFieldSerializer(serializers.Serializer):
    key = serializers.CharField()
    label = serializers.CharField()
    before_present = serializers.BooleanField()
    before_value = serializers.JSONField(allow_null=True)
    after_present = serializers.BooleanField()
    after_value = serializers.JSONField(allow_null=True)


class MaskedSnapshotFieldSerializer(serializers.Serializer):
    key = serializers.CharField()
    label = serializers.CharField()
    value = serializers.CharField()


class AuditSnapshotSerializer(serializers.Serializer):
    state = serializers.ChoiceField(
        choices=['comparable', 'before_only', 'after_only', 'unavailable'],
    )
    message = serializers.CharField(allow_null=True, allow_blank=True)
    fields = SnapshotFieldSerializer(many=True)
    masked_fields = MaskedSnapshotFieldSerializer(many=True, required=False)


class AuditLogSerializer(serializers.ModelSerializer):
    """Safe detail representation for a single administrator-viewable log."""
    action_display = serializers.SerializerMethodField()
    created_at = serializers.DateTimeField(
        format='iso-8601', default_timezone=UTC, read_only=True,
    )
    snapshot = serializers.SerializerMethodField()
    failure_summary = serializers.SerializerMethodField()

    class Meta:
        model = AuditLog
        fields = [
            'id', 'user_name',
            'action', 'action_display', 'resource_type', 'resource_id', 'resource_name',
            'description', 'snapshot', 'failure_summary',
            'ip_address', 'user_agent', 'request_path', 'request_method',
            'is_success',
            'created_at',
        ]
        read_only_fields = fields

    def get_snapshot(self, obj):
        projection = project_audit_snapshot(
            obj.resource_type, obj.before_data, obj.after_data, obj.is_success,
        )
        return AuditSnapshotSerializer(projection).data

    def get_action_display(self, obj):
        return audit_action_label(obj.action)

    def get_failure_summary(self, obj):
        if obj.is_success:
            return None
        return '该操作失败，未提供可安全展示的原因。'


class AuditLogBriefSerializer(serializers.ModelSerializer):
    """审计日志简要序列化器"""
    action_display = serializers.SerializerMethodField()
    created_at = serializers.DateTimeField(
        format='iso-8601', default_timezone=UTC, read_only=True,
    )

    class Meta:
        model = AuditLog
        fields = [
            'id', 'user_name', 'action', 'action_display',
            'resource_type', 'resource_name',
            'is_success', 'created_at',
        ]

    def get_action_display(self, obj):
        return audit_action_label(obj.action)
