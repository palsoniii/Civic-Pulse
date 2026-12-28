# Writes one dump for each database to /work, and the number of rows it has. Both see the same moment, also while people
# use the site. Run by templates/backup.yaml.
set -eu
export PGHOST=postgres PGUSER=postgres
# A new pod is refused for a moment, until the network rules know it
for _ in $(seq 30); do pg_isready -q -h postgres -U postgres && break; sleep 1; done
for DB in $DATABASES; do
  export DB
  psql -q -At -v ON_ERROR_STOP=1 -d "$DB" <<'SQL'
BEGIN ISOLATION LEVEL REPEATABLE READ;
SELECT pg_export_snapshot() AS snapshot \gset
\setenv SNAPSHOT :snapshot
\! pg_dump -Fc -Z0 --snapshot="$SNAPSHOT" -f "/work/$DB.dump" "$DB" && touch "/tmp/$DB.done"
\o /tmp/count
\i /scripts/count.sql
SQL
  [ -e "/tmp/$DB.done" ] || { echo "The dump of $DB failed" >&2; exit 1; }
  mv /tmp/count "/work/$DB.count"
done
ls -l /work
