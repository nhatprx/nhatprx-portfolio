#!/bin/sh
# What "systemctl is-active" says on a machine with systemd: whether this part of the site answers.
case $1 in
  api) curl -fs -m 3 -o /dev/null http://127.0.0.1:8787/api/health ;;
  nginx) pgrep -x nginx >/dev/null ;;
  *) false ;;
esac && echo active || echo inactive
