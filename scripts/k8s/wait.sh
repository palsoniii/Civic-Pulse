#!/usr/bin/env bash
# Waits until Argo CD has finished with the newest commit. Prints how it ended, and fails if that was not a success.
# At most 25 minutes: releasing all services takes about 17.
source "$(dirname "$0")/env.sh"
want="$(git -C .k8s/repo rev-parse HEAD)"
deadline=$(( $(date +%s) + ${1:-1500} ))
while [ "$(date +%s)" -lt $deadline ]; do
  read -r revision phase health compared state <<< "$(kubectl -n argocd get application civicpulse \
    -o jsonpath='{.status.operationState.syncResult.revision} {.status.operationState.phase} {.status.health.status} {.status.sync.revision} {.status.sync.status}')"
  # Reverting a release that changed nothing yet: the cluster is as it should be, so Argo CD does not start
  if [ "$compared" = "$want" ] && [ "$state" = Synced ] && [ "$revision" != "$want" ] && [ "$phase" != Running ]; then
    revision="$want"; phase=Succeeded
  fi
  if [ "$revision" = "$want" ]; then
    # Argo CD does not wait for the last step, so ask each rollout whether it is done with its newest version
    if [ "$phase" = Succeeded ] && [ "$health" != Progressing ]; then
      states="$(kubectl $NS get rollouts -o go-template='{{range .items}}{{if eq (printf "%v" .metadata.generation) .status.observedGeneration}}{{.status.phase}}{{else}}Progressing{{end}} {{.metadata.name}} {{.status.message}}{{"\n"}}{{end}}')"
      if grep '^Degraded' <<< "$states"; then exit 1; fi
      [ "$health" = Healthy ] && ! grep -qv '^Healthy' <<< "$states" && exit 0
    fi
    if [ "$phase" = Failed ] || [ "$phase" = Error ]; then
      kubectl -n argocd get application civicpulse -o jsonpath='{.status.operationState.message}{"\n"}'; exit 1
    fi
  fi
  sleep 2
done
echo "Not finished in time: ${revision:0:8} ${phase:-} ${health:-}"; kubectl $NS get pods
kubectl -n argocd get application civicpulse -o jsonpath='{range .status.conditions[*]}{.type}: {.message}{"\n"}{end}'; kubectl -n argocd get pods
exit 1
