# Sourced by the scripts here: where the repository, these scripts and their output are.
DEV=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
ROOT=$(cd "$DEV/../../.." && pwd)
export NOMEN_WORK=${NOMEN_WORK:-$ROOT/compiler/build/work}
W=$NOMEN_WORK
mkdir -p "$W/dist"
cd "$ROOT" || exit 1
