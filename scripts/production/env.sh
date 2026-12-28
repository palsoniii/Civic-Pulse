# For the other scripts here. Or as a shell of your own: bash --rcfile scripts/production/env.sh
# The same tools as for the local cluster, but the real one. scripts/production/connect.sh opens the way to it.
source "$(dirname "${BASH_SOURCE[0]}")/../k8s/env.sh"
export KUBECONFIG="$PWD/.secrets/kubeconfig"
