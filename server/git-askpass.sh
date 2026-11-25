#!/bin/sh
case "$1" in
  *Username*) printf '%s\n' "$SPECQUEST_GIT_USERNAME" ;;
  *Password*) printf '%s\n' "$SPECQUEST_GIT_TOKEN" ;;
  *) exit 1 ;;
esac
