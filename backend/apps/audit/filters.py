from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

import django_filters as df
from django.db.models import Q
from .models import AuditLog


AUDIT_TIME_ZONE = ZoneInfo('Asia/Shanghai')


class AuditLogFilterSet(df.FilterSet):
    """审计日志过滤器"""
    action = df.CharFilter(field_name='action')
    resource_type = df.CharFilter(field_name='resource_type')
    user_id = df.UUIDFilter(field_name='user__id')
    is_success = df.BooleanFilter(field_name='is_success')
    start_date = df.DateFilter(method='filter_start_date')
    end_date = df.DateFilter(method='filter_end_date')
    search = df.CharFilter(method='filter_search')

    class Meta:
        model = AuditLog
        fields = []

    def filter_start_date(self, queryset, name, value):
        # 上海最早可输入日期的午夜早于 Python 可表示的 UTC 时间范围。
        if value == date.min:
            return queryset
        midnight = datetime.combine(value, time.min, tzinfo=AUDIT_TIME_ZONE)
        return queryset.filter(created_at__gte=midnight)

    def filter_end_date(self, queryset, name, value):
        # 公历最大日期没有可表示的次日，以最后一微秒作为包含上限。
        if value == date.max:
            end_of_day = datetime.combine(value, time.max, tzinfo=AUDIT_TIME_ZONE)
            return queryset.filter(created_at__lte=end_of_day)
        next_midnight = datetime.combine(value + timedelta(days=1), time.min, tzinfo=AUDIT_TIME_ZONE)
        return queryset.filter(created_at__lt=next_midnight)

    def filter_search(self, queryset, name, value):
        return queryset.filter(
            Q(user_name__icontains=value) |
            Q(resource_name__icontains=value) |
            Q(description__icontains=value)
        )
