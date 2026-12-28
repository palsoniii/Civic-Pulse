#!/usr/bin/env bash
# Opens the way to the server through Oracle's bastion, for up to three hours. Leave it running, Ctrl+C closes it.
# The Kubernetes API is then on this machine only, for bash --rcfile scripts/production/env.sh
# Needs the Oracle command line (oci) and the SSH key whose public half is in terraform.tfvars.
source "$(dirname "$0")/env.sh"
key="${SSH_KEY:-$HOME/.ssh/id_ed25519}"
out() { terraform -chdir=infra/server output -raw "$1"; }
umask 077; mkdir -p .secrets
session="$(oci bastion session create-port-forwarding --bastion-id "$(out bastion_id)" --target-private-ip "$(out private_ip)" \
  --target-port 22 --ssh-public-key-file "$key.pub" --session-ttl 10800 --wait-for-state SUCCEEDED --query 'data.resources[0].identifier' --raw-output)"
region="$(cut -d. -f4 <<< "$session")"
known=.secrets/known_hosts
ssh -N -i "$key" -o UserKnownHostsFile=$known -o StrictHostKeyChecking=accept-new -o ExitOnForwardFailure=yes \
  -L "127.0.0.1:2222:$(out private_ip):22" "$session@host.bastion.$region.oci.oraclecloud.com" &
trap 'kill %1' EXIT
until nc -z 127.0.0.1 2222; do kill -0 %1; sleep 1; done
server=(ssh -i "$key" -p 2222 -o UserKnownHostsFile="$known" -o StrictHostKeyChecking=accept-new -o HostKeyAlias=civicpulse-server ubuntu@127.0.0.1)
"${server[@]}" sudo cat /etc/rancher/k3s/k3s.yaml > "$KUBECONFIG"
echo "Connected. In another terminal: bash --rcfile scripts/production/env.sh"
"${server[@]}" -N -L 127.0.0.1:6443:127.0.0.1:6443
