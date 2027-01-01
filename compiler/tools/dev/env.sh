# Sourced by the scripts here: where the repository, these scripts and their output are.
# (Only from bash: in zsh there is no BASH_SOURCE, and the scripts would work in the wrong folder.)
[ -n "${BASH_SOURCE[0]}" ] || { echo "env.sh: source this from bash" >&2; return 1; }
DEV=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
ROOT=$(cd "$DEV/../../.." && pwd)
export NOMEN_WORK=${NOMEN_WORK:-$ROOT/compiler/build/work}
W=$NOMEN_WORK
mkdir -p "$W/dist"
cd "$ROOT" || exit 1
