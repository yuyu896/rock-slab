#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
PROJECT_ROOT=$(cd -- "$SCRIPT_DIR/../.." && pwd)
TEST_DIR=$(mktemp -d)
REAL_GZIP=$(command -v gzip)
trap 'rm -rf -- "$TEST_DIR"' EXIT

MOCK_BIN="$TEST_DIR/bin"
mkdir -p "$MOCK_BIN"
cat > "$MOCK_BIN/docker" <<'MOCK_DOCKER'
#!/usr/bin/env bash
set -euo pipefail
[[ "$1 $2 $3 $4 $5 $6 $7" == "exec root-db-1 pg_dump -U rock_slab_user -d rock_slab" ]]
printf 'mock PostgreSQL dump\n'
exit "${MOCK_PG_DUMP_STATUS:-0}"
MOCK_DOCKER
chmod +x "$MOCK_BIN/docker"

run_backup() {
    local backup_dir="$1" mock_path="$2" dump_status="$3"
    PATH="$mock_path:$PATH" \
        BACKUP_DIR="$backup_dir" \
        MOCK_PG_DUMP_STATUS="$dump_status" \
        bash "$PROJECT_ROOT/scripts/backup_db.sh"
}

VALID_DIR="$TEST_DIR/valid"
mkdir -p "$VALID_DIR"
run_backup "$VALID_DIR" "$MOCK_BIN" 0
VALID_BACKUP=$(find "$VALID_DIR" -maxdepth 1 -type f -name 'rock_slab_*.sql.gz' -print -quit)
test -n "$VALID_BACKUP"
test -s "$VALID_BACKUP"
gzip -t -- "$VALID_BACKUP"

FAILED_DUMP_DIR="$TEST_DIR/failed-dump"
mkdir -p "$FAILED_DUMP_DIR"
if run_backup "$FAILED_DUMP_DIR" "$MOCK_BIN" 17 >/dev/null 2>&1; then
    echo 'A failed pg_dump unexpectedly succeeded.' >&2
    exit 1
fi
if find "$FAILED_DUMP_DIR" -maxdepth 1 -type f -name 'rock_slab_*.sql.gz' | grep -q .; then
    echo 'A failed pg_dump left a publishable backup file.' >&2
    exit 1
fi

BROKEN_GZIP_BIN="$TEST_DIR/broken-gzip-bin"
BROKEN_GZIP_DIR="$TEST_DIR/broken-gzip"
mkdir -p "$BROKEN_GZIP_BIN" "$BROKEN_GZIP_DIR"
cat > "$BROKEN_GZIP_BIN/gzip" <<MOCK_GZIP
#!/usr/bin/env bash
if [[ "\$1" == "-c" ]]; then
    exec "$REAL_GZIP" "\$@"
fi
exit 1
MOCK_GZIP
chmod +x "$BROKEN_GZIP_BIN/gzip"
if run_backup "$BROKEN_GZIP_DIR" "$BROKEN_GZIP_BIN:$MOCK_BIN" 0 >/dev/null 2>&1; then
    echo 'A failed gzip integrity check unexpectedly succeeded.' >&2
    exit 1
fi
if find "$BROKEN_GZIP_DIR" -maxdepth 1 -type f -name 'rock_slab_*.sql.gz' | grep -q .; then
    echo 'A failed gzip integrity check left a publishable backup file.' >&2
    exit 1
fi

echo 'Backup creation, pg_dump failure handling, and gzip verification passed.'
