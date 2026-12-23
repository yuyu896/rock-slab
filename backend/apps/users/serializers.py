from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError as DjangoValidationError
from django.core.validators import RegexValidator
from rest_framework import serializers
from rest_framework.validators import UniqueValidator

from .models import User

phone_validator = RegexValidator(
    regex=r'^\d{11}$',
    message='手机号必须为11位数字',
)
# 显式声明会覆盖自动生成的 UniqueValidator——需一并显式加回（account-safety-hardening：
# 撞号 400 而非 IntegrityError 500；有 instance 时自动排除自身，改自己手机号不受影响）
phone_unique_validator = UniqueValidator(
    queryset=User.objects.all(), message='该手机号已被注册',
)


class UserSerializer(serializers.ModelSerializer):
    phone = serializers.CharField(
        validators=[phone_validator, phone_unique_validator],
    )
    password = serializers.CharField(
        write_only=True, required=False,
        help_text='用户初始密码（创建时可选，缺省回退默认；需过强度校验；更新时不接受，改密请走 /api/auth/password/）',
    )
    branch_name = serializers.SerializerMethodField()
    team_name = serializers.SerializerMethodField()
    region_name = serializers.SerializerMethodField()

    class Meta:
        model = User
        fields = [
            'id', 'phone', 'name', 'role', 'status',
            'branch', 'team', 'created_by',
            'avatar', 'system_avatar', 'password',
            'created_at', 'updated_at', 'branch_name', 'team_name', 'region_name',
        ]
        read_only_fields = ['created_at', 'updated_at']
        extra_kwargs = {
            'password': {'write_only': True},
        }

    def validate(self, attrs):
        # branch/team 互斥：branch 有值时 team 强制 null（区域/行政组由 branch 派生）
        branch = attrs.get('branch', getattr(self.instance, 'branch', None))
        if branch:
            attrs['team'] = None
        return attrs

    def create(self, validated_data):
        # 未提供密码时回退默认初始密码 123456（产品定调兜底，不走强度校验）；
        # 显式提供则必须通过 AUTH_PASSWORD_VALIDATORS（以 phone/name 做相似性上下文）
        explicit_password = 'password' in validated_data
        password = validated_data.pop('password', '123456')
        if explicit_password:
            try:
                validate_password(
                    password,
                    User(phone=validated_data.get('phone'), name=validated_data.get('name')),
                )
            except DjangoValidationError as e:
                raise serializers.ValidationError({'password': list(e.messages)})
        user = User.objects.create_user(
            phone=validated_data['phone'],
            name=validated_data['name'],
            password=password,
            **{k: v for k, v in validated_data.items() if k not in ('phone', 'name')},
        )
        return user

    def update(self, instance, validated_data):
        # password 为 create-only：更新路径绝不接受密码字段（防账号接管）。
        # 即便误传也丢弃，绝不走 ModelSerializer 默认的 setattr 原样写入 password 列。
        validated_data.pop('password', None)
        instance = super().update(instance, validated_data)
        # status 与 is_active 联动：停用即禁用登录并失效存量 token，启用则恢复
        if instance.status == 'inactive' and instance.is_active:
            instance.is_active = False
            instance.save(update_fields=['is_active'])
        elif instance.status == 'active' and not instance.is_active:
            instance.is_active = True
            instance.save(update_fields=['is_active'])
        if instance.status == 'inactive':
            from apps.authentication.models import ClientSessionToken, ExpiringToken
            from rest_framework.authtoken.models import Token as BaseToken
            ClientSessionToken.objects.filter(user=instance).delete()
            ExpiringToken.objects.filter(user=instance).delete()
            BaseToken.objects.filter(user=instance).delete()
        return instance

    def get_branch_name(self, obj):
        return obj.branch.name if obj.branch else None

    def get_team_name(self, obj):
        # branch 有值时从 branch.team 派生；branch 空时用直属 team
        if obj.branch and obj.branch.team:
            return obj.branch.team.name
        if obj.team:
            return obj.team.name
        return None

    def get_region_name(self, obj):
        # 区域归属沿树派生：branch → team → region，或 team → region
        if obj.branch and obj.branch.team:
            return obj.branch.team.region.name if obj.branch.team.region else None
        if obj.team and obj.team.region:
            return obj.team.region.name
        return None


class UserDeleteOptionSerializer(serializers.ModelSerializer):
    branch_name = serializers.CharField(source='branch.name', read_only=True, allow_null=True)
    team_name = serializers.SerializerMethodField()

    class Meta:
        model = User
        fields = ['id', 'name', 'branch', 'team', 'branch_name', 'team_name']

    def get_team_name(self, obj):
        if obj.branch and obj.branch.team:
            return obj.branch.team.name
        if obj.team:
            return obj.team.name
        return None


class UserWriteOptionSerializer(UserDeleteOptionSerializer):
    class Meta(UserDeleteOptionSerializer.Meta):
        fields = ['id', 'name', 'phone', 'role', 'status', 'branch', 'team', 'branch_name', 'team_name']
