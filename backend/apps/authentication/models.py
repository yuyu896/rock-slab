from django.conf import settings
from django.db import models
from django.utils import timezone
from rest_framework.authtoken.models import Token


class ExpiringToken(Token):
    """Token model with expiration support."""
    expires_at = models.DateTimeField(verbose_name='过期时间', default=None)

    def save(self, *args, **kwargs):
        if not self.expires_at:
            self.expires_at = timezone.now() + timezone.timedelta(
                days=getattr(settings, 'TOKEN_EXPIRATION_DAYS', 30)
            )
        return super().save(*args, **kwargs)

    @property
    def is_expired(self):
        return timezone.now() >= self.expires_at

    class Meta:
        verbose_name = 'Token'
        verbose_name_plural = 'Tokens'


class ClientSessionToken(models.Model):
    """One expiring token for each user's desktop and mobile client session."""

    CLIENT_DESKTOP = 'desktop'
    CLIENT_MOBILE = 'mobile'
    CLIENT_TYPE_CHOICES = [
        (CLIENT_DESKTOP, '电脑端'),
        (CLIENT_MOBILE, '移动端'),
    ]

    key = models.CharField(
        '令牌', max_length=40, unique=True, default=Token.generate_key,
    )
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE,
        related_name='client_session_tokens', verbose_name='用户',
    )
    client_type = models.CharField(
        '客户端类型', max_length=10, choices=CLIENT_TYPE_CHOICES,
    )
    created = models.DateTimeField('创建时间', auto_now_add=True)
    expires_at = models.DateTimeField('过期时间')

    class Meta:
        verbose_name = '客户端会话令牌'
        verbose_name_plural = '客户端会话令牌'
        constraints = [
            models.UniqueConstraint(
                fields=['user', 'client_type'],
                name='uniq_client_session_user_type',
            ),
        ]
        indexes = [
            models.Index(fields=['user', 'client_type', 'expires_at']),
        ]

    def save(self, *args, **kwargs):
        if not self.expires_at:
            self.expires_at = timezone.now() + timezone.timedelta(
                days=getattr(settings, 'TOKEN_EXPIRATION_DAYS', 30)
            )
        return super().save(*args, **kwargs)

    @property
    def is_expired(self):
        return timezone.now() >= self.expires_at

    def __str__(self):
        return f'{self.user_id}:{self.client_type}:{self.key[:8]}'
