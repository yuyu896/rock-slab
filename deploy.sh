#!/bin/bash
set -e

PROJECT_DIR="/root/rock-slab"
cd "$PROJECT_DIR"

# Routine deployments reuse Docker and npm caches. Set FORCE_REBUILD=1 only
# when dependency layers must be rebuilt from scratch.
FORCE_REBUILD="${FORCE_REBUILD:-0}"
GIT_PULL_TIMEOUT="${GIT_PULL_TIMEOUT:-5m}"
BACKEND_BUILD_TIMEOUT="${BACKEND_BUILD_TIMEOUT:-10m}"
FRONTEND_INSTALL_TIMEOUT="${FRONTEND_INSTALL_TIMEOUT:-10m}"
FRONTEND_BUILD_TIMEOUT="${FRONTEND_BUILD_TIMEOUT:-10m}"
DEPLOY_REEXEC="${DEPLOY_REEXEC:-0}"

run_with_timeout() {
    local duration="$1"
    shift
    if command -v timeout >/dev/null 2>&1; then
        timeout --signal=TERM --kill-after=30s "$duration" "$@"
    else
        "$@"
    fi
}

echo "========== 磐盘部署开始 =========="

# 0. 记录部署前锚点（commit SHA）+ 磁盘检查
CURRENT_COMMIT="$(git rev-parse HEAD)"
PRE_DEPLOY_COMMIT="${PRE_DEPLOY_COMMIT:-$CURRENT_COMMIT}"
# Older script versions re-exec without passing a marker after pulling updates.
if [ "$DEPLOY_REEXEC" != "1" ] && [ "$PRE_DEPLOY_COMMIT" != "$CURRENT_COMMIT" ]; then
    DEPLOY_REEXEC=1
fi
echo "[0/9] 部署前 commit: $PRE_DEPLOY_COMMIT"
echo "      磁盘空间:" && df -h / | tail -1

# 1. 部署前即时数据库备份（区别于每日 03:07 自动备份，确保有"部署前那一刻"快照）
echo "[1/9] 部署前即时数据库备份..."
if [ "$DEPLOY_REEXEC" = "1" ]; then
    if [ -z "${PRE_DEPLOY_BACKUP:-}" ]; then
        PRE_DEPLOY_BACKUP=$(ls -t /root/backups/rock_slab_*.sql.gz | head -1)
    fi
    if [ -n "${PRE_DEPLOY_BACKUP:-}" ] && [ -f "$PRE_DEPLOY_BACKUP" ]; then
        echo "      Reusing deployment backup: $PRE_DEPLOY_BACKUP"
    else
        /root/backup_db.sh
        PRE_DEPLOY_BACKUP=$(ls -t /root/backups/rock_slab_*.sql.gz | head -1)
    fi
else
    /root/backup_db.sh
    PRE_DEPLOY_BACKUP=$(ls -t /root/backups/rock_slab_*.sql.gz | head -1)
fi
echo "      备份文件: $PRE_DEPLOY_BACKUP"

# 2. Pull latest code
echo "[2/9] 拉取最新代码..."
if [ "$DEPLOY_REEXEC" = "1" ]; then
    echo "      Code already pulled; skipping duplicate pull..."
else
    SELF_HASH_BEFORE=$(sha1sum deploy.sh | cut -d' ' -f1)
    run_with_timeout "$GIT_PULL_TIMEOUT" \
      git -c http.version=HTTP/1.1 -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=30 pull --ff-only origin main
    SELF_HASH_AFTER=$(sha1sum deploy.sh | cut -d' ' -f1)
# 若 deploy.sh 自身被本次 pull 更新，重新执行新版（继承部署前锚点，避免运行旧版）
    if [ "$SELF_HASH_BEFORE" != "$SELF_HASH_AFTER" ]; then
    echo "      deploy.sh 已更新，重新执行新版..."
        exec env PRE_DEPLOY_COMMIT="$PRE_DEPLOY_COMMIT" PRE_DEPLOY_BACKUP="$PRE_DEPLOY_BACKUP" DEPLOY_REEXEC=1 FORCE_REBUILD="$FORCE_REBUILD" GIT_PULL_TIMEOUT="$GIT_PULL_TIMEOUT" BACKEND_BUILD_TIMEOUT="$BACKEND_BUILD_TIMEOUT" FRONTEND_INSTALL_TIMEOUT="$FRONTEND_INSTALL_TIMEOUT" FRONTEND_BUILD_TIMEOUT="$FRONTEND_BUILD_TIMEOUT" bash "$0" "$@"
        fi
fi

# 3. Install backend dependencies
echo "[3/9] 安装后端依赖..."
if [ "$FORCE_REBUILD" = "1" ]; then
    echo "      Force rebuilding backend image without cache..."
    run_with_timeout "$BACKEND_BUILD_TIMEOUT" docker compose build --no-cache backend
else
    echo "      Building backend image with Docker cache..."
    run_with_timeout "$BACKEND_BUILD_TIMEOUT" docker compose build backend
fi

# 4. Run database migrations
echo "[4/9] 执行数据库迁移..."
# 传入命令由 entrypoint.sh 的 exec "$@" 执行（不启动 gunicorn，避免抢占 8002）
docker compose run --rm backend python manage.py migrate --noinput

# 5. 验证种子授权（迁移后、重启前；异常 exit 1 中止部署）
echo "[5/9] 校验种子授权结果..."
docker compose run --rm backend python manage.py check_seed_grants

# 5.5 台账对账（铁律 2 机器执法：台账 == 单据流水；非零退出中止部署）
echo "[5.5/9] 台账对账检查..."
if ! docker compose run --rm backend python manage.py check_ledger_consistency; then
  echo "❌ 台账对账发现差异，部署中止（详见上方差异清单）"
  exit 1
fi

# 6. Collect static files
echo "[6/9] 收集静态文件..."
docker compose run --rm backend python manage.py collectstatic --noinput

# 7. Build frontend
echo "[7/9] 构建前端..."
cd frontend
run_with_timeout "$FRONTEND_INSTALL_TIMEOUT" npm install --prefer-offline --no-audit --no-fund
run_with_timeout "$FRONTEND_BUILD_TIMEOUT" npm run build
cd ..

# 8. Restart backend container
echo "[8/9] 重启后端容器..."
docker compose up -d --no-build backend

# 9. Reload Nginx
echo "[9/9] 重载 Nginx 配置..."
docker exec root-nginx-1 nginx -s reload

# 10. Health check
echo "==== 健康检查 ===="
HEALTH_DEADLINE=$((SECONDS + 60))
HEALTH="000"
HEALTH_CURL_STATUS=0
DEPLOY_STATUS=1
while true; do
    HEALTH_REMAINING=$((HEALTH_DEADLINE - SECONDS))
    if [ "$HEALTH_REMAINING" -le 0 ]; then
        break
    fi
    HEALTH_REQUEST_TIMEOUT=5
    if [ "$HEALTH_REMAINING" -lt "$HEALTH_REQUEST_TIMEOUT" ]; then
        HEALTH_REQUEST_TIMEOUT="$HEALTH_REMAINING"
    fi

    if HEALTH=$(curl --silent --show-error --connect-timeout 3 \
        --max-time "$HEALTH_REQUEST_TIMEOUT" --output /dev/null \
        --header "X-Forwarded-Proto: https" \
        --write-out "%{http_code}" http://localhost:8002/api/health/); then
        HEALTH_CURL_STATUS=0
        if [ "$HEALTH" = "200" ]; then
            DEPLOY_STATUS=0
            break
        fi
    else
        HEALTH_CURL_STATUS=$?
    fi
    echo "健康检查未通过，HTTP 状态码: ${HEALTH:-000}，curl 退出码: $HEALTH_CURL_STATUS"

    HEALTH_REMAINING=$((HEALTH_DEADLINE - SECONDS))
    if [ "$HEALTH_REMAINING" -le 0 ]; then
        break
    fi
    HEALTH_RETRY_DELAY=5
    if [ "$HEALTH_REMAINING" -lt "$HEALTH_RETRY_DELAY" ]; then
        HEALTH_RETRY_DELAY="$HEALTH_REMAINING"
    fi
    sleep "$HEALTH_RETRY_DELAY"
done

if [ "$DEPLOY_STATUS" -eq 0 ]; then
    echo ""
    echo "========== 部署成功 =========="
    echo "访问地址: https://qhpanpan.top"
    echo "健康检查: OK"
else
    echo ""
    echo "========== 部署失败（健康检查未通过）=========="
    echo "60 秒内未就绪，最后一次 HTTP 状态码: ${HEALTH:-000}，curl 退出码: $HEALTH_CURL_STATUS"
    echo "请检查后端日志: docker compose logs backend"
fi

echo ""
echo "========== 回滚锚点（如需回滚请参考）=========="
echo "部署前 commit : $PRE_DEPLOY_COMMIT"
echo "部署前备份    : $PRE_DEPLOY_BACKUP"
echo "代码回滚: git reset --hard $PRE_DEPLOY_COMMIT && docker compose build backend && (cd frontend && npm run build && cd ..) && docker compose up -d --no-build backend && docker exec root-nginx-1 nginx -s reload"
echo "数据回滚: docker compose stop backend && gunzip -c $PRE_DEPLOY_BACKUP | docker exec -i root-db-1 psql -U rock_slab_user -d rock_slab && git reset --hard $PRE_DEPLOY_COMMIT && docker compose up -d backend"

exit "$DEPLOY_STATUS"
