#!/usr/bin/env bash
# Checks what only the real server uses, on the local cluster (scripts/k8s/up.sh): the demo mode, encrypted secrets,
# backup and restore, and alerts. A second storage container plays the storage outside the server, and an ntfy server
# the phone. DELETES THE DATA of the local cluster. Afterwards scripts/k8s/up.sh goes back to the normal settings.
WITH_KUBESEAL=1 "$(dirname "$0")/tools.sh"
source "$(dirname "$0")/env.sh"
SITE=http://civicpulse.localhost:8088
CHART=.k8s/repo/infra/kubernetes/chart
NET=k3d-$CLUSTER
image() { sed -n "s/^  $1: //p" infra/kubernetes/chart/values.yaml; }
failed=0
is() { if [ "$2" = "$3" ]; then echo "ok    $1"; else echo "WRONG $1: expected $3, got $2"; failed=1; fi; }
json() { node -e 'let v = JSON.parse(require("fs").readFileSync(0, "utf8")); for (const k of process.argv[1].split(".")) v = v?.[k]; console.log(typeof v === "object" ? JSON.stringify(v) : v ?? "")' "$1"; }
finished() { # <job>, also after a second try
  for _ in $(seq 300); do [[ "$(kubectl $NS get job "$1" -o jsonpath='{.status.conditions[*].type}')" =~ Complete|Failed ]] && return; sleep 1; done
  echo "The job $1 does not end" >&2; kubectl $NS get pods | grep "$1"; return 1
}
job() { # <cronjob>: runs it now
  local name; name="$1-test-$(date +%s)"
  kubectl $NS create job "$name" --from="cronjob/$1" > /dev/null
  finished "$name"
  kubectl $NS logs "job/$name" --all-containers | tail -1
  [ "$(kubectl $NS get job "$name" -o jsonpath='{.status.succeeded}')" = 1 ]
}

# ── The outside world ────────────────────────────────────────────────────────────────────────────────────────────────
docker rm -f civicpulse-offsite civicpulse-phone > /dev/null 2>&1 || true
rm -rf .k8s/production; mkdir -m 700 .k8s/production # no umask: Argo CD, another user, reads the commits made below
offsite_secret="$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
docker run -d --name civicpulse-offsite --network "$NET" --tmpfs /data -e VGW_BACKEND=posix -e VGW_BACKEND_ARG=/data \
  -e ROOT_ACCESS_KEY=offsite -e ROOT_SECRET_KEY="$offsite_secret" "$(image storage)" > /dev/null
docker run -d --name civicpulse-phone --network "$NET" -e NTFY_BASE_URL=http://civicpulse-phone \
  binwiederhier/ntfy:v2.39.0@sha256:0d9454429e6ae94723076da75068319e9ad6a9a0d1a4cf73004ba9f21a48e16d serve > /dev/null
trap 'docker rm -f civicpulse-offsite civicpulse-phone > /dev/null' EXIT

# ── Secrets, the way they are made for the real server ───────────────────────────────────────────────────────────────
kubectl apply --server-side --force-conflicts -k infra/kubernetes/sealed-secrets > /dev/null
kubectl -n kube-system rollout status deploy/sealed-secrets-controller --timeout 300s > /dev/null
export TARGET=k8s MINE=.k8s/production/mine.env CERT=.k8s/production/cert.pem SEALED=.k8s/production/sealed
scripts/production/secrets.sh > /dev/null 2>&1 || true # writes the form
address() { docker inspect "$1" --format "{{(index .NetworkSettings.Networks \"$NET\").IPAddress}}"; }
sed -i.bak -e "s|^ALERTS_URL=.*|ALERTS_URL=http://$(address civicpulse-phone)/alerts?template=alertmanager|" \
  -e "s|^BACKUP_REPOSITORY=.*|BACKUP_REPOSITORY=s3:http://$(address civicpulse-offsite):7070/backup|" -e "s|^BACKUP_REGION=.*|BACKUP_REGION=us-east-1|" \
  -e "s|^BACKUP_ACCESS_KEY=.*|BACKUP_ACCESS_KEY=offsite|" -e "s|^BACKUP_SECRET_KEY=.*|BACKUP_SECRET_KEY=$offsite_secret|" "$MINE"
scripts/production/secrets.sh > /dev/null
is "every secret is there, encrypted" "$(grep -l 'kind: SealedSecret' "$SEALED"/*.yaml | wc -l | tr -d ' ')" 9
is "no secret can be read in the files" "$(grep -rlE "$offsite_secret|$(sed -n 's/^BACKUP_PASSWORD=//p' "$MINE")|postgresql://|^  *data:" "$SEALED" | wc -l | tr -d ' ')" 0

# ── Turn it all on. The databases of this cluster have their passwords already, so only the two new secrets ──────────
mkdir -p "$CHART/sealed"; cp "$SEALED"/{alerts,backup}.yaml "$CHART/sealed/"
# The chart as it is now, also without another up.sh, but with the images that run
cp "$CHART/images.yaml" .k8s/production/images.yaml
cp -R infra/kubernetes/chart/. "$CHART/"; cp .k8s/production/images.yaml "$CHART/"; cp -R infra/observability/. .k8s/repo/infra/observability/
minute=$((RANDOM % 60))
printf '\ndemo: { enabled: true, resetSchedule: "'$minute' 3 * * *" }\nbackup: { enabled: true }\nalerts: { enabled: true }\nsealedSecrets: true\n' >> "$CHART/values-local.yaml"
commit "Settings of the real server"
scripts/k8s/wait.sh
is "a nightly job changes with Git" "$(kubectl $NS get cronjob demo-reset -o jsonpath='{.spec.schedule}')" "$minute 3 * * *"
is "the cluster can read its secrets" "$(kubectl $NS get secret backup -o jsonpath='{.data.AWS_SECRET_ACCESS_KEY}' | base64 -d)" "$offsite_secret"

# A new server has another key. The saved copy goes in first, as scripts/production/install.sh does it
label=sealedsecrets.bitnami.com/sealed-secrets-key
kubectl -n kube-system get secret -l $label -o yaml > .k8s/production/key.yaml
kubectl -n kube-system delete secret -l $label > /dev/null
kubectl $NS delete secret backup > /dev/null
kubectl apply -f .k8s/production/key.yaml > /dev/null
kubectl -n kube-system rollout restart deploy/sealed-secrets-controller > /dev/null
kubectl -n kube-system rollout status deploy/sealed-secrets-controller --timeout 120s > /dev/null
for _ in $(seq 60); do kubectl $NS get secret backup > /dev/null 2>&1 && break; sleep 1; done
is "a new server reads them with the saved key" "$(kubectl $NS get secret backup -o jsonpath='{.data.AWS_SECRET_ACCESS_KEY}' | base64 -d)" "$offsite_secret"

# ── The demo ─────────────────────────────────────────────────────────────────────────────────────────────────────────
kubectl $NS wait --for=condition=complete job -l app=demo-reset --timeout 180s > /dev/null
job demo-reset
call() { # <method> <path> [body], as $TOKEN
  curl -s -X "$1" "$SITE/api/v1/$2" -H 'content-type: application/json' -H "authorization: Bearer ${TOKEN:-}" ${3:+-d "$3"}
}
login() { TOKEN="$(call POST users/login "$(curl -s "$SITE/demo.json" | json "accounts.$1" | sed 's/"name":"[^"]*",//')" | json accessToken)"; }
is "nobody can register" "$(call POST users/register '{"email":"stranger@example.com","password":"password123"}' | json code)" REGISTRATION_CLOSED
login 1
is "the admin account on the login page works" "$(call GET admin/dashboard/summary | json departments)" 4
login 0
is "the citizen account has complaints" "$(call GET complaints/my | json data.length)" 8

complaint="$(call POST complaints '{"category":"OTHER","description":"Must survive the loss of the server","lat":1,"lng":1}' | json id)"
upload="$(call POST media/uploads "{\"complaintId\":\"$complaint\",\"contentType\":\"image/jpeg\",\"size\":$(wc -c < docs/images/complaint-photos.jpg | tr -d ' ')}")"
form=(); while IFS= read -r field; do form+=(--form-string "$field"); done < <(json fields <<< "$upload" | node -e 'for (const [k, v] of Object.entries(JSON.parse(require("fs").readFileSync(0)))) console.log(`${k}=${v}`)')
curl -s -o /dev/null "${form[@]}" -F "file=@docs/images/complaint-photos.jpg;type=image/jpeg" "$(json url <<< "$upload")"
call POST "media/uploads/$(json id <<< "$upload")/confirm" > /dev/null
photo() { curl -s -o /dev/null -w '%{http_code} %{content_type} %{size_download}' "$(call GET "complaints/$complaint" | json mediaRefs.0.mediaUrl)" 2> /dev/null; }
for _ in $(seq 30); do before="$(photo || true)"; [[ "$before" == 200* ]] && break; sleep 1; done
is "a photo arrives" "${before%% *}" 200

# ── Backup, disaster, restore ────────────────────────────────────────────────────────────────────────────────────────
job backup
echo "      $(scripts/production/restore.sh check | grep 'all there' | awk '{t += $2; r += $5} END {print t " tables and " r " rows restored into empty databases, and compared"}')"
is "all five databases can be restored" "$(scripts/production/restore.sh check | grep -c 'all there')" 5
job demo-reset
login 0
# The services remember answers for a minute
for _ in $(seq 70); do gone="$(call GET "complaints/$complaint" | json code)"; [ -n "$gone" ] && break; sleep 1; done
is "the nightly reset removes what visitors wrote" "$gone" COMPLAINT_NOT_FOUND
is "and their photos" "$(kubectl $NS exec storage-0 -- sh -c 'find /data -type f -name "*.webp" | wc -l' | tr -d ' ')" 0
YES=1 scripts/production/restore.sh replace > /dev/null
login 0
is "after the restore, the complaint is back" "$(call GET "complaints/$complaint" | json description)" "Must survive the loss of the server"
is "and its photo, unchanged" "$(photo)" "$before"
TOKEN="" ; is "the backup is encrypted" "$(docker exec civicpulse-offsite sh -c 'grep -rlE "Must survive|civicpulse.*dump" /data | wc -l' | tr -d ' ')" 0

# ── Alerts ───────────────────────────────────────────────────────────────────────────────────────────────────────────
prometheus() { kubectl $NS exec prometheus-0 -- wget -qO- "http://127.0.0.1:9090/api/v1/query?query=$1" | json data.result.length; }
for _ in $(seq 45); do [ "$(prometheus 'up%7Bjob=%22cluster%22%7D==1')" = 5 ] && break; sleep 2; done
is "all five sources of numbers answer" "$(prometheus 'up%7Bjob=%22cluster%22%7D==1')" 5
# Not here: when certificates end. The local cluster has none
for name in 'rollout_info%7Bphase=%22Completed%22%7D' argocd_app_info 'node_filesystem_avail_bytes%7Bmountpoint=%22/etc/hosts%22%7D' 'kube_cronjob_status_last_successful_time%7Bcronjob=%22backup%22%7D' kube_cronjob_created; do
  is "there are numbers for ${name%%%*}" "$([ "$(prometheus "$name")" -gt 0 ] && echo yes || echo no)" yes
done
# A release that is really broken: complaint-service cannot list complaints
good="$(sed -n 's/^  complaint-service: //p' "$CHART/images.yaml")"
bad="$REGISTRY/complaint-service:broken-$minute"
docker build -q -t "$bad" - > /dev/null <<END
FROM $good
USER root
RUN echo >> dist/controllers/complaint.controller.js; echo 'exports.listComplaintsHandler = (_req, _res, next) => next(new Error("broken on purpose"));' >> dist/controllers/complaint.controller.js
USER node
END
sed -i.bak "s|^  complaint-service: .*|  complaint-service: $(publish "$bad")|" "$CHART/images.yaml"; rm "$CHART/images.yaml.bak"
commit "A broken release"
# Until the cluster has noticed, then Prometheus, then the phone. Not every second: ntfy refuses after 60 questions
rang=no
for _ in $(seq 60); do
  [[ "$(docker exec civicpulse-phone wget -qO- 'http://127.0.0.1/alerts/json?poll=1')" == *"complaint-service failed its checks"* ]] && { rang=yes; break; }
  sleep 5
done
is "a release that rolled back rings the phone" "$rang" yes
login 1
is "and users never saw it" "$([ "$(call GET complaints | json data.length)" -gt 0 ] && echo yes || echo no)" yes
revert
scripts/k8s/wait.sh
docker rmi "$bad" > /dev/null
exit $failed
