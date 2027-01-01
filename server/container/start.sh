#!/bin/sh
# Starts nginx and the API, both without rights, and ends when one of them does. Docker then starts the container again.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
rm -rf /tmp/nginx # from before, when the same container starts again
mkdir -p "$DATA_DIR" "$LOG_DIR" /tmp/nginx
chown ubuntu:ubuntu "$DATA_DIR" "$LOG_DIR" /tmp/nginx
sed "s/@PORT@/${PORT:-3000}/; s#@LOG_DIR@#$LOG_DIR#g" "$here/nginx.conf" >/tmp/nginx/nginx.conf
as_ubuntu() { setpriv --reuid=ubuntu --regid=ubuntu --init-groups --no-new-privs "$@"; }

# The terminal shows the end of these files. Docker gets the output of the API too, and then keeps it.
for name in api access error; do as_ubuntu sh -c ": >>'$LOG_DIR/$name.log'"; done
(
  while sleep 3600; do
    for name in api access error; do
      file=$LOG_DIR/$name.log
      [ "$(stat -c %s "$file")" -lt 5000000 ] || { tail -n 200 "$file" >/tmp/nginx/tail; cat /tmp/nginx/tail >"$file"; }
    done
  done
) &

mkfifo /tmp/nginx/api
as_ubuntu tee -a "$LOG_DIR/api.log" </tmp/nginx/api &
PORT=8787 HOME=/home/ubuntu as_ubuntu node "$here/../index.mjs" >/tmp/nginx/api 2>&1 &
api=$!
as_ubuntu nginx -c /tmp/nginx/nginx.conf &
web=$!
trap 'kill -TERM $api $web 2>/dev/null' TERM INT
while kill -0 $api 2>/dev/null && kill -0 $web 2>/dev/null; do sleep 1; done
kill -TERM $api $web 2>/dev/null || true
wait $api $web || true
