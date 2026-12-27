#!/usr/bin/env bash
# Checks on the local cluster (scripts/k8s/up.sh) that only those who need each other can talk, that a service reaches
# only its own database, and that rate limits count the real visitor.
source "$(dirname "$0")/env.sh"
failed=0
is() { if [ "$2" = "$3" ]; then echo "ok    $1"; else echo "WRONG $1: expected $3, got $2"; failed=1; fi; }
pod() { kubectl $NS get pods -l "app=$1" --field-selector status.phase=Running -o jsonpath='{.items[0].metadata.name}'; }

# connects <from> <host> <port>
connects() {
  kubectl $NS exec "$(pod "$1")" -- node -e '
    const s = require("net").connect(process.argv[2], process.argv[1]);
    const end = (answer) => { console.log(answer); process.exit(); };
    s.setTimeout(3000, () => end("no")); s.on("connect", () => end("yes")); s.on("error", () => end("no"));' "$2" "$3"
}
is "gateway calls the complaint service" "$(connects gateway complaint-service 3002)" yes
is "the complaint service calls the media service" "$(connects complaint-service media-service 3005)" yes
is "the complaint service cannot call the user service" "$(connects complaint-service user-service 3001)" no
is "the gateway cannot reach the databases" "$(connects gateway postgres 5432)" no
is "the gateway cannot reach the photo storage" "$(connects gateway storage 7070)" no
is "the user service cannot reach the mail server" "$(connects user-worker mail 1025)" no
is "the gateway cannot read the numbers of others" "$(connects gateway "$(kubectl $NS get pod "$(pod user-service)" -o jsonpath='{.status.podIP}')" 9464)" no
# It finds a new service within some seconds
for _ in $(seq 30); do measured="$(kubectl $NS exec prometheus-0 -- wget -qO- 'http://127.0.0.1:9090/api/v1/query?query=count(count+by+(app)+(up%7Bjob=%22civicpulse%22%7D==1))' | sed -E 's/.*,"([0-9]+)"\].*/\1/')"; [ "$measured" = 11 ] && break; sleep 1; done
is "Prometheus reads the numbers of all" "$measured" 11

reaches() { kubectl $NS exec postgres-0 -- psql -h 127.0.0.1 -U "$1" -d "$2" -Atc 'SELECT 1' 2> /dev/null || echo no; }
DATABASES="users_db complaints_db admin_db notifications_db media_db"
open=""
for user in $DATABASES; do for db in $DATABASES postgres; do
  [ "$(reaches "$user" "$db")" = 1 ] && open+="$user>$db "
done; done
is "each user reaches only their own database" "$open" "$(for d in $DATABASES; do printf '%s>%s ' "$d" "$d"; done)"
is "no database user is an administrator" "$(kubectl $NS exec postgres-0 -- psql -U postgres -Atc "SELECT count(*) FROM pg_roles WHERE rolname LIKE '%_db' AND (rolsuper OR rolcreatedb OR rolcreaterole)")" 0

# Two visitors with their own addresses, straight to the server as from the internet. The first uses up the limit
# for renewing a session (60 a minute), and also pretends to be somebody else
visitor() { # <container name> <requests> <pretended address>
  docker run --rm --name "$1" --network k3d-$CLUSTER --entrypoint sh "$(sed -n 's/^  k6: //p' infra/kubernetes/chart/values.yaml)" -c '
    hostname -i
    for i in $(seq '"$2"'); do
      wget -qS -O /dev/null --post-data "" --header "Host: civicpulse.localhost" --header "X-Forwarded-For: '"$3"'" http://k3d-'$CLUSTER'-server-0/api/v1/users/refresh 2>&1 | sed -n "s/.*HTTP\/1.1 \([0-9]*\).*/\1/p" | head -1
    done'
}
kubectl $NS exec redis-0 -- sh -c "redis-cli --scan --pattern 'ratelimit:*' | xargs -r redis-cli del" > /dev/null
one="$(visitor civicpulse-visitor-1 65 9.9.9.9)"
address="$(head -1 <<< "$one")"
keys="$(kubectl $NS exec redis-0 -- redis-cli --scan --pattern 'ratelimit:*-ip:*')"
# Another visitor, while the first is still blocked. "sleep" keeps the first address taken
docker run -d --rm --name civicpulse-visitor-1 --network k3d-$CLUSTER --entrypoint sleep "$(sed -n 's/^  k6: //p' infra/kubernetes/chart/values.yaml)" 60 > /dev/null
two="$(visitor civicpulse-visitor-2 1 "$address")"
docker rm -f civicpulse-visitor-1 > /dev/null
is "a visitor over the limit is stopped" "$(tail -1 <<< "$one")" 429
is "rate limits count the visitor's address, not the proxy's or a made-up one" "$(sed -E 's/.*-ip:(.*):60/\1/' <<< "$keys")" "$address"
is "another visitor is not stopped, even when pretending to be the first" "$(tail -1 <<< "$two")" 401
exit $failed
