# Puts the dumps in /work into a database. Run by templates/backup.yaml after restic has fetched them.
#   MODE=check    into new, empty databases, which are removed again
#   MODE=replace  into the real ones. What is in them now is lost
set -eu
export PGHOST=postgres PGUSER=postgres
# A new pod is refused for a moment, until the network rules know it
for _ in $(seq 30); do pg_isready -q -h postgres -U postgres && break; sleep 1; done
for dump in /work/work/*.dump; do
  db="$(basename "$dump" .dump)"
  if [ "$MODE" = replace ]; then
    pg_restore --clean --if-exists --single-transaction --exit-on-error -d "$db" "$dump"
    echo "$db is replaced"
  else
    dropdb --if-exists "restore_$db"; createdb "restore_$db"
    pg_restore --single-transaction --exit-on-error -d "restore_$db" "$dump"
    # Rows of every table, exactly as they were counted when the backup was made
    psql -q -At -v ON_ERROR_STOP=1 -d "restore_$db" -f /scripts/count.sql > /tmp/now
    if ! diff "/work/work/$db.count" /tmp/now; then echo "$db is not complete" >&2; exit 1; fi
    echo "$db: $(wc -l < /tmp/now) tables restored, $(awk '{n += $2} END {print n}' /tmp/now) rows, all there"
    [ "${KEEP:-}" = 1 ] || dropdb "restore_$db"
  fi
done
