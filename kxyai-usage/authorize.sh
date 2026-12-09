#!/usr/bin/env bash
set -eu
IFS= read -r -p 'KXYAI email: ' kxyai_email
IFS= read -rs -p 'KXYAI password: ' kxyai_password
builtin printf '\n' >&2
builtin printf '%s\n%s\n' "$kxyai_email" "$kxyai_password" |
  node "$(dirname -- "${BASH_SOURCE[0]}")/server/authorize.ts"
