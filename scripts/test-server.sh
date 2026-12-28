#!/usr/bin/env bash
# Checks the description of the real server without an account: is the Terraform code valid, and does the setup of its
# firewall do what it should to the rules that Oracle's Ubuntu comes with? Needs Docker.
set -euo pipefail
cd "$(dirname "$0")/.."
terraform() {
  docker run --rm -v "$PWD/infra/server:/server" -w /server \
    hashicorp/terraform:1.17.3@sha256:6d6999dfef9c3b8c2e2b34bd13cd8c5f856b17565933d505c62add4893891a0f "$@"
}
terraform fmt -check -diff
terraform init -backend=false -input=false > /dev/null
terraform validate

# The part of cloud-init.yaml between these two lines
steps="$(sed -n '/rules=\/etc/,/iptables-restore/p' infra/server/cloud-init.yaml)"
docker run --rm -i --cap-add NET_ADMIN ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09 \
  bash -euc 'apt-get update -qq && apt-get install -y -qq iptables > /dev/null 2>&1; mkdir -p /etc/iptables
cat > /etc/iptables/rules.v4 <<END
*filter
:INPUT ACCEPT [0:0]
:FORWARD ACCEPT [0:0]
:OUTPUT ACCEPT [0:0]
:InstanceServices - [0:0]
-A INPUT -m state --state RELATED,ESTABLISHED -j ACCEPT
-A INPUT -p icmp -j ACCEPT
-A INPUT -i lo -j ACCEPT
-A INPUT -p tcp -m state --state NEW -m tcp --dport 22 -j ACCEPT
-A INPUT -j REJECT --reject-with icmp-host-prohibited
-A FORWARD -j REJECT --reject-with icmp-host-prohibited
-A OUTPUT -d 169.254.0.0/16 -j InstanceServices
-A InstanceServices -d 169.254.0.2/32 -p tcp -m tcp --dport 3260 -j ACCEPT
COMMIT
END
cat > /tmp/steps; bash -eu /tmp/steps; bash -eu /tmp/steps # twice, as after a second start
iptables -S > /tmp/now
is() { [ "$(grep -c -- "$2" /tmp/now)" = "$3" ] && echo "ok    $1" || { echo "WRONG $1"; cat /tmp/now; exit 1; }; }
is "80 and 443 are open" "--dports 80,443 -j ACCEPT" 1
is "containers may talk to the server" "-s 10.4[23].0.0/16 -j ACCEPT" 2
is "containers may talk to each other" "-A FORWARD -j REJECT" 0
is "everything else stays closed" "-A INPUT -j REJECT" 1
[ "$(grep "^-A INPUT" /tmp/now | tail -1)" = "-A INPUT -j REJECT --reject-with icmp-host-prohibited" ] || { echo "WRONG the refusal must come last"; exit 1; }
is "the rules of Oracle stay" "-A InstanceServices" 1' <<< "$steps"
