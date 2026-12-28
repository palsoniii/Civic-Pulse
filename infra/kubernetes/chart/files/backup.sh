# Stores the dumps and the photos outside the server, encrypted. Run by templates/backup.yaml with restic.
set -eu
restic cat config > /dev/null 2>&1 || restic init
restic backup --quiet --host civicpulse --tag nightly /work /photos
restic forget --quiet --host civicpulse --group-by host --keep-daily 7 --keep-weekly 4 --prune
restic check --quiet
size="$(restic stats --mode raw-data --json | sed -E 's/.*"total_size":([0-9]+).*/\1/')"
echo "All backups together: $((size / 1000000)) MB"
# Beyond the free limit of the storage, Oracle would charge or refuse. The backup is done, but somebody has to look
[ "$size" -lt "$((MAX_GB * 1000000000))" ] || { echo "That is more than the $MAX_GB GB they may take" >&2; exit 1; }
