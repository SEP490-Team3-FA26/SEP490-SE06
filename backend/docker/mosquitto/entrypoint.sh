#!/bin/sh
# ============================================================
# ABC Pharmacy — Mosquitto Zero-Deadlock Entrypoint & Revocation Enforcer
# ============================================================
# 1. Waits cleanly for public/broker PKI artifacts in /mosquitto/certs (:ro).
#    NOTE: ca.key and gateway.key are NEVER mounted into this container!
# 2. Watches crl.pem, server.crt, and crl.revoked.sha256 every 5s:
#    - If crl.revoked.sha256 changes (a device certificate was actually REVOKED),
#      restarts Mosquitto cleanly (~200ms) to immediately sever any already-open
#      mTLS TCP socket held by the stolen/revoked device (SIGHUP alone only
#      blocks new handshakes in Mosquitto 2.x).
#    - If only crl.pem (24h nextUpdate renewal) or server.crt changes, issues
#      zero-downtime SIGHUP reload.
# ============================================================

set -eu

CERT_DIR="/mosquitto/certs"
CONFIG_FILE="/mosquitto/config/mosquitto.conf"
REQUIRED_FILES="ca.crt server.crt server.key crl.pem crl.revoked.sha256"
WAIT_INTERVAL=1
CRL_POLL_INTERVAL=5

log() {
  printf '%s [mosquitto-entrypoint] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1"
}

check_certs_ready() {
  for f in $REQUIRED_FILES; do
    if [ ! -s "$CERT_DIR/$f" ]; then
      return 1
    fi
  done
  return 0
}

compute_watch_hash() {
  sha256sum "$CERT_DIR/crl.pem" "$CERT_DIR/server.crt" 2>/dev/null | sha256sum | awk '{print $1}'
}

read_revoked_set_hash() {
  if [ -s "$CERT_DIR/crl.revoked.sha256" ]; then
    awk '{print $1}' "$CERT_DIR/crl.revoked.sha256" 2>/dev/null || true
  else
    echo ""
  fi
}

if ! check_certs_ready; then
  log "Waiting for broker PKI artifacts ($REQUIRED_FILES) in $CERT_DIR..."
  waited=0
  while ! check_certs_ready; do
    sleep "$WAIT_INTERVAL"
    waited=$((waited + WAIT_INTERVAL))
    if [ $((waited % 10)) -eq 0 ]; then
      log "Still waiting for PKI files in $CERT_DIR (${waited}s elapsed)..."
    fi
  done
  sleep 1
fi

log "All broker PKI artifacts detected in $CERT_DIR. Starting Eclipse Mosquitto..."

if [ "$(id -u)" = "0" ] && [ -d /mosquitto/data ]; then
  chown -R mosquitto:mosquitto /mosquitto/data 2>/dev/null || true
fi

start_mosquitto() {
  /usr/sbin/mosquitto -c "$CONFIG_FILE" &
  MOSQ_PID=$!
}

SHUTTING_DOWN=0
MOSQ_PID=""

cleanup() {
  SHUTTING_DOWN=1
  if [ -n "$MOSQ_PID" ]; then
    log "Signal received, shutting down Mosquitto (PID $MOSQ_PID)..."
    kill -TERM "$MOSQ_PID" 2>/dev/null || true
    wait "$MOSQ_PID" 2>/dev/null || true
  fi
  exit 0
}

trap cleanup INT TERM

start_mosquitto
LAST_HASH="$(compute_watch_hash)"
LAST_REVOKED_HASH="$(read_revoked_set_hash)"

while [ "$SHUTTING_DOWN" -eq 0 ]; do
  if ! kill -0 "$MOSQ_PID" 2>/dev/null; then
    break
  fi
  sleep "$CRL_POLL_INTERVAL"
  if [ "$SHUTTING_DOWN" -ne 0 ] || ! kill -0 "$MOSQ_PID" 2>/dev/null; then
    break
  fi
  if check_certs_ready; then
    CURRENT_REVOKED_HASH="$(read_revoked_set_hash)"
    CURRENT_HASH="$(compute_watch_hash)"

    if [ -n "$CURRENT_REVOKED_HASH" ] && [ "$CURRENT_REVOKED_HASH" != "$LAST_REVOKED_HASH" ]; then
      log "Certificate revocation set changed -> restarting Mosquitto (PID $MOSQ_PID) to sever active revoked mTLS sessions"
      kill -TERM "$MOSQ_PID" 2>/dev/null || true
      wait "$MOSQ_PID" 2>/dev/null || true
      start_mosquitto
      LAST_REVOKED_HASH="$CURRENT_REVOKED_HASH"
      LAST_HASH="$CURRENT_HASH"
    elif [ -n "$CURRENT_HASH" ] && [ "$CURRENT_HASH" != "$LAST_HASH" ]; then
      log "Detected CRL renewal / server.crt update -> sending SIGHUP to Mosquitto (PID $MOSQ_PID)"
      kill -HUP "$MOSQ_PID" 2>/dev/null || true
      LAST_HASH="$CURRENT_HASH"
    fi
  fi
done

wait "$MOSQ_PID"
EXIT_CODE=$?
log "Mosquitto exited with status $EXIT_CODE"
exit "$EXIT_CODE"
