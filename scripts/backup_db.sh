#!/usr/bin/env bash
set -Eeuo pipefail

BACKUP_DIR="${BACKUP_DIR:-/root/backups}"
DB_USER="${DB_USER:-rock_slab_user}"
DB_NAME="${DB_NAME:-rock_slab}"
CONTAINER="${CONTAINER:-root-db-1}"
KEEP_DAYS="${KEEP_DAYS:-14}"
DATE=$(date +%Y%m%d_%H%M%S)

umask 077
mkdir -p -- "$BACKUP_DIR"
FILE="$BACKUP_DIR/rock_slab_${DATE}.sql.gz"
if [[ -e "$FILE" ]]; then
    FILE="$BACKUP_DIR/rock_slab_${DATE}_$$.sql.gz"
fi
BACKUP_TMP=$(mktemp "$BACKUP_DIR/.rock_slab_backup.XXXXXX")
trap 'rm -f -- "$BACKUP_TMP"' EXIT

docker exec "$CONTAINER" pg_dump -U "$DB_USER" -d "$DB_NAME" | gzip -c > "$BACKUP_TMP"
gzip -t -- "$BACKUP_TMP"
test -s "$BACKUP_TMP"
mv -- "$BACKUP_TMP" "$FILE"
trap - EXIT

find "$BACKUP_DIR" -maxdepth 1 -type f -name 'rock_slab_*.sql.gz' \
    -mtime +"$KEEP_DAYS" -delete
printf '[%s] 备份完成: %s (%s)\n' \
    "$(date '+%F %T')" "$FILE" "$(du -h -- "$FILE" | cut -f1)"
