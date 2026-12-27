#!/usr/bin/env bash
# Downloads k3d, kubectl and helm in fixed versions to .tools/, and checks them. Nothing else on the machine changes.
set -euo pipefail
cd "$(dirname "$0")/../.."
mkdir -p .tools
platform="$(uname -s | tr '[:upper:]' '[:lower:]')-$(uname -m | sed 's/x86_64/amd64/; s/aarch64/arm64/')"

case "$platform" in
  darwin-arm64) K3D=fe106541d5d0a3f18debcd4d432a16f8c0ce3e6ddc06f8fbb6f696a122313e00
    HELM=f9159afca8952e25e7fd4f9b74b07cb402b11a6c38c5366f930cfd2ef27f5462
    KUBECTL=8d1fa50cc2f7d4bce004a0fd91c3e4d25cb4f8af4ba72c0ca2f6087c594b4e70 ;;
  linux-amd64) K3D=06d8f25bc3a971c4eb29e0ff08429b180402db0f4dec838c9eac427e296800a0
    HELM=6cdf79e68da335e67f615c89c9ff090ff4733dbfef5ee8fd5f93ffbdd7460656
    KUBECTL=dbb78632a3ce9f64c5dbe98bf4200d3063ef67f806745cdf95caf0e1497f4ca8 ;;
  linux-arm64) K3D=03cde5cf23e6e8e67de5a039ecf26e5b85aca82fba3e5d13dadf904cd218a250
    HELM=4df87b2eb63600185b960efb3eb16524e4cc50a0165555943639fae4ca462637
    KUBECTL=266da77a984d697e61062c7e37ddfee81b95804913ea7e564a9188a04784d871 ;;
  *) echo "No tools listed for $platform" >&2; exit 1 ;;
esac

# fetch <url> <sha256> <file>
fetch() {
  local seen=".tools/$3.sha256"
  [ -e ".tools/$3" ] && [ "$(cat "$seen" 2>/dev/null)" = "$2" ] && return 1
  curl -fsSL --retry 8 --retry-all-errors -o ".tools/$3" "$1"
  local sum; sum="$( (sha256sum ".tools/$3" 2>/dev/null || shasum -a 256 ".tools/$3") | cut -d' ' -f1)"
  if [ "$sum" != "$2" ]; then rm ".tools/$3"; echo "Wrong checksum: $1" >&2; exit 1; fi
  echo "$2" > "$seen"
}

fetch "https://github.com/k3d-io/k3d/releases/download/v5.9.0/k3d-$platform" "$K3D" k3d && chmod +x .tools/k3d
fetch "https://dl.k8s.io/release/v1.37.4/bin/${platform/-//}/kubectl" "$KUBECTL" kubectl && chmod +x .tools/kubectl
fetch "https://get.helm.sh/helm-v4.3.3-$platform.tar.gz" "$HELM" helm.tar.gz && tar -xzf .tools/helm.tar.gz -C .tools --strip-components 1 "$platform/helm"
# What Argo CD and Argo Rollouts consist of. kubectl could fetch it by itself, but does not try twice, and GitHub
# refuses some downloads of its own machines
manifest() { fetch "https://raw.githubusercontent.com/argoproj/$1" "$2" "$3.yaml" || :; cp ".tools/$3.yaml" "infra/kubernetes/$3/install.yaml"; }
manifest argo-cd/803c55c4f03d8800ec228b9c24dd302c23df2ec1/manifests/core-install.yaml 4ef58c3726ada9932de025ac6891cf473e2aefacfbf4d70b63a44f287947094f argocd # v3.6.7
manifest argo-rollouts/4087e5cf7861c002e65dbb9052658a0f9fde46a7/manifests/install.yaml 8dd9d8fca34c6fd4640aef7653af606c6a949e2c0a13d3469eff1faa0958c3a8 rollouts # v1.11.0
exit 0
