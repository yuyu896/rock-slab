"""Migration coverage for replacing untyped single-session tokens."""
from datetime import timedelta

import pytest
from django.contrib.auth import get_user_model
from django.db import connection
from django.db.migrations.executor import MigrationExecutor
from django.utils import timezone


@pytest.mark.django_db(transaction=True)
def test_client_session_migration_revokes_untyped_legacy_tokens():
    migration_target = ('authentication', '0002_populate_expires_at')
    migration_head = ('authentication', '0003_client_session_tokens')
    executor = MigrationExecutor(connection)
    executor.migrate([migration_target])

    user = get_user_model().objects.create_user(
        phone='13600009991', name='Legacy token migration', password='test123456',
    )
    historical_apps = MigrationExecutor(connection).loader.project_state(
        [migration_target],
    ).apps
    LegacyToken = historical_apps.get_model('authentication', 'ExpiringToken')
    LegacyToken.objects.create(
        user_id=user.pk,
        expires_at=timezone.now() + timedelta(days=7),
    )

    try:
        MigrationExecutor(connection).migrate([migration_head])
        from apps.authentication.models import ClientSessionToken, ExpiringToken
        from rest_framework.authtoken.models import Token

        assert not ExpiringToken.objects.filter(user_id=user.pk).exists()
        assert not Token.objects.filter(user_id=user.pk).exists()
        assert not ClientSessionToken.objects.filter(user_id=user.pk).exists()
    finally:
        MigrationExecutor(connection).migrate(
            MigrationExecutor(connection).loader.graph.leaf_nodes(),
        )
