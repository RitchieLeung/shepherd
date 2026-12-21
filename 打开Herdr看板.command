#!/bin/zsh
set -eu
cd "${0:A:h}"
export SHEPHERD_HERDR_CORE_SOCKET="${SHEPHERD_HERDR_CORE_SOCKET:-$HOME/.local/state/herdr-core/default/default.sock}"
exec ./打开Shepherd.command
