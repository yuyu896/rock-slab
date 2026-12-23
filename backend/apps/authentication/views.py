from django.contrib.auth import authenticate, password_validation
from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import transaction
from django.utils import timezone
from rest_framework.authtoken.models import Token as BaseToken
from rest_framework.decorators import api_view, permission_classes, throttle_classes, authentication_classes
from rest_framework.permissions import IsAuthenticated, AllowAny
from rest_framework.response import Response
from rest_framework import status
from apps.users.serializers import UserSerializer
from apps.authentication.serializers import LoginSerializer
from apps.authentication.models import ClientSessionToken, ExpiringToken
from apps.authentication.throttling import LoginRateThrottle
from apps.authentication.account_lockout import (
    check_account_locked, record_login_failure, clear_login_failures,
)
from apps.audit.decorators import audit_log


def issue_login_token(user, password, client_type, confirm_replace=False):
    """Issue one token per account and client type, replacing only after consent."""
    with transaction.atomic():
        locked_user = user.__class__.objects.select_for_update().get(pk=user.pk)
        if not locked_user.is_active or locked_user.status != 'active':
            return None, 'inactive'
        # The password may have changed while the login request waited for the user lock.
        if not locked_user.check_password(password):
            return None, 'invalid_password'

        now = timezone.now()
        ClientSessionToken.objects.filter(user=locked_user, expires_at__lte=now).delete()
        existing = ClientSessionToken.objects.filter(
            user=locked_user,
            client_type=client_type,
            expires_at__gt=now,
        ).first()
        if existing and not confirm_replace:
            return None, 'replacement_required'
        if existing:
            existing.delete()

        token = ClientSessionToken.objects.create(
            user=locked_user,
            client_type=client_type,
        )
        return token, None


@api_view(['POST'])
@authentication_classes([])
@permission_classes([AllowAny])
@throttle_classes([LoginRateThrottle])
def login_view(request):
    serializer = LoginSerializer(data=request.data)
    serializer.is_valid(raise_exception=True)

    phone = serializer.validated_data['phone']
    password = serializer.validated_data['password']
    client_type = serializer.validated_data['client_type']
    confirm_replace = serializer.validated_data['confirm_replace']

    # 账号锁定检查（防止单账号被暴力破解）
    locked = check_account_locked(phone)
    if locked:
        return locked

    user = authenticate(request, phone=phone, password=password)
    if user is None:
        record_login_failure(phone)
        return Response({'detail': '手机号或密码错误'}, status=401)
    if user.status != 'active':
        return Response({'detail': '账号已停用'}, status=403)
    # 成功登录清零失败计数
    clear_login_failures(phone)
    token, issue_error = issue_login_token(
        user,
        password=password,
        client_type=client_type,
        confirm_replace=confirm_replace,
    )
    if issue_error == 'replacement_required':
        label = '电脑端' if client_type == ClientSessionToken.CLIENT_DESKTOP else '移动端'
        return Response(
            {
                'code': 'SESSION_REPLACEMENT_REQUIRED',
                'detail': f'该账号已有有效的{label}会话，继续登录会让另一{label}会话退出。',
                'client_type': client_type,
            },
            status=status.HTTP_409_CONFLICT,
        )
    if issue_error == 'inactive':
        return Response({'detail': '账号已停用'}, status=status.HTTP_403_FORBIDDEN)
    if issue_error == 'invalid_password':
        record_login_failure(phone)
        return Response({'detail': '手机号或密码错误'}, status=status.HTTP_401_UNAUTHORIZED)
    user_serializer = UserSerializer(user)
    return Response({
        'token': token.key,
        'expiresAt': token.expires_at.isoformat(),
        'clientType': token.client_type,
        'user': user_serializer.data,
    })


@api_view(['POST'])
@permission_classes([IsAuthenticated])
def logout_view(request):
    session_token = request.auth
    if isinstance(session_token, ClientSessionToken):
        session_token.delete()
    return Response({'detail': 'ok'})


@api_view(['GET'])
@permission_classes([IsAuthenticated])
def profile_view(request):
    serializer = UserSerializer(request.user)
    return Response(serializer.data)


@api_view(['PUT'])
@permission_classes([IsAuthenticated])
@audit_log(action='change_password', resource_type='User', description_template='修改密码')
def change_password_view(request):
    user = request.user
    current_client_type = getattr(request.auth, 'client_type', None)
    if current_client_type not in {
        ClientSessionToken.CLIENT_DESKTOP,
        ClientSessionToken.CLIENT_MOBILE,
    }:
        return Response({'detail': '无法识别当前客户端会话，请重新登录'}, status=status.HTTP_401_UNAUTHORIZED)
    # CamelCaseJSONParser 会把前端发送的 oldPassword/newPassword 转成 snake_case
    old_password = request.data.get('old_password')
    new_password = request.data.get('new_password')
    if not old_password or not new_password:
        return Response({'detail': '请填写旧密码和新密码'}, status=400)
    try:
        with transaction.atomic():
            locked_user = user.__class__.objects.select_for_update().get(pk=user.pk)
            if not locked_user.check_password(old_password):
                return Response({'detail': '原密码错误'}, status=status.HTTP_400_BAD_REQUEST)
            password_validation.validate_password(new_password, user=locked_user)

            locked_user.set_password(new_password)
            locked_user.save(update_fields=['password'])

            ClientSessionToken.objects.filter(user=locked_user).delete()
            ExpiringToken.objects.filter(user=locked_user).delete()
            BaseToken.objects.filter(user=locked_user).delete()
            token = ClientSessionToken.objects.create(
                user=locked_user,
                client_type=current_client_type,
            )
    except DjangoValidationError as e:
        messages = getattr(e, 'messages', None) or [str(e)]
        return Response(
            {'detail': '；'.join(str(m) for m in messages)},
            status=status.HTTP_400_BAD_REQUEST,
        )

    return Response({
        'detail': 'ok',
        'token': token.key,
        'expiresAt': token.expires_at.isoformat(),
        'clientType': token.client_type,
    })
