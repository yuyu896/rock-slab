"""
账号生命周期安全测试（account-lifecycle-security）。

覆盖：密码 update 路径不得绕过 set_password（防账号接管）、建号密码必填 + 强度校验、
停用账号联动失效 token。
"""
import pytest
from conftest import _client_for


@pytest.mark.django_db
class TestAccountLifecycleSecurity:
    def test_update_ignores_password_field(self, admin_user, staff_user):
        """更新路径不接受 password：注入预生成哈希无法接管账号。"""
        from django.contrib.auth.hashers import make_password
        client = _client_for(admin_user)
        attacker_hash = make_password('attacker-known-123')
        resp = client.patch(f'/api/users/{staff_user.id}', {
            'password': attacker_hash,
        }, format='json')
        assert resp.status_code == 200
        staff_user.refresh_from_db()
        # password 未被原样写入：攻击者明文登录失败
        assert not staff_user.check_password('attacker-known-123')
        # 原密码仍有效（未被改动）
        assert staff_user.check_password('test123456')

    def test_create_without_password_uses_default(self, admin_user):
        """未传密码 → 用默认 123456 建号成功（restore-default-initial-password）。"""
        from apps.users.models import User
        client = _client_for(admin_user)
        resp = client.post('/api/users/', {
            'phone': '13800007777', 'name': '默认密码', 'role': 'manager',
        }, format='json')
        assert resp.status_code == 201
        user = User.objects.get(phone='13800007777')
        assert user.check_password('123456')

    def test_create_rejects_explicit_weak_password(self, admin_user):
        """显式弱口令建号被拒（2026-09-30 裁决：兜底 123456 保留，显式密码过强度校验）。"""
        from apps.users.models import User
        client = _client_for(admin_user)
        resp = client.post('/api/users/', {
            'phone': '13800007778', 'name': '弱密码', 'role': 'manager',
            'password': '123',
        }, format='json')
        assert resp.status_code == 400
        assert 'password' in resp.data
        assert not User.objects.filter(phone='13800007778').exists()

    def test_disable_user_revokes_token(self, admin_user, staff_user):
        """停用账号（status=inactive）后旧 token 立即失效。"""
        from apps.authentication.models import ClientSessionToken
        client_staff = _client_for(staff_user)  # 触发 token 创建
        assert client_staff.get('/api/auth/profile/').status_code == 200
        mobile_token = ClientSessionToken.objects.create(
            user=staff_user, client_type=ClientSessionToken.CLIENT_MOBILE,
        )
        client_mobile = _client_for(staff_user)
        client_mobile.credentials(HTTP_AUTHORIZATION=f'Token {mobile_token.key}')
        assert client_mobile.get('/api/auth/profile/').status_code == 200

        client_admin = _client_for(admin_user)
        resp = client_admin.patch(f'/api/users/{staff_user.id}', {
            'status': 'inactive',
        }, format='json')
        assert resp.status_code == 200

        # 存量 token 已删除
        assert not ClientSessionToken.objects.filter(user=staff_user).exists()
        # 旧 token 调用 → 401
        assert client_staff.get('/api/auth/profile/').status_code == 401
        assert client_mobile.get('/api/auth/profile/').status_code == 401


@pytest.mark.django_db
class TestAdminUserDeregistered:
    """p3-backend-hardening：User 不注册 Django Admin（写入口唯一化为 API）。"""

    def test_user_not_in_admin_registry(self):
        from django.contrib import admin
        from django.contrib.auth import get_user_model
        assert get_user_model() not in admin.site._registry
