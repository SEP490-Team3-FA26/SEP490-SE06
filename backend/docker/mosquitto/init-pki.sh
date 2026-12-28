#!/bin/sh
# ============================================================
# ABC Pharmacy — Offline / Pre-Deploy Internal IoT PKI Bootstrap
# ============================================================
# Optional pre-provisioning script (OpenSSL >= 1.1.1 / 3.x) for VPS
# operators or local Docker testing who want to generate the Internal
# ECDSA P-256 PKI before starting `docker compose up`.
#
# NOTE: On normal production deployment, `api-gateway` (IotPkiService)
# automatically bootstraps the exact same file layout in `/app/iot-pki`
# if missing, and `mosquitto` waits cleanly via `entrypoint.sh`.
#
# Usage:
#   IOT_PKI_BROKER_DIR=./.iot-pki-broker sh backend/docker/mosquitto/init-pki.sh ./.iot-pki [--force]
#   Example (Docker volumes — matches docker-compose.prod.yml):
#     docker run --rm -v wdp301_iot_pki:/pki -v wdp301_iot_pki_broker:/pki-broker -e IOT_PKI_BROKER_DIR=/pki-broker -v "$PWD/backend/docker/mosquitto/init-pki.sh:/init-pki.sh:ro" alpine:3.20 sh -c "apk add --no-cache openssl && sh /init-pki.sh /pki"
# ============================================================

set -eu

OUT_DIR="${1:-./.iot-pki}"
BROKER_DIR="${IOT_PKI_BROKER_DIR:-$OUT_DIR}"
FORCE="${2:-}"
DOMAIN="${IOT_MQTT_DOMAIN:-mqtt.abcpharmacy.store}"

if ! command -v openssl >/dev/null 2>&1; then
  echo "ERROR: openssl is required to run init-pki.sh" >&2
  exit 1
fi

mkdir -p "$OUT_DIR" "$BROKER_DIR"

if [ -s "$OUT_DIR/ca.crt" ] && [ -s "$BROKER_DIR/server.crt" ] && [ -s "$OUT_DIR/gateway.crt" ] && [ -s "$BROKER_DIR/crl.pem" ] && [ "$FORCE" != "--force" ]; then
  echo "[init-pki] PKI artifacts already exist in $OUT_DIR / $BROKER_DIR (pass --force to regenerate)."
  exit 0
fi

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

echo "[init-pki] Generating Internal ECDSA P-256 Root CA in $OUT_DIR..."

# 1. Internal Root CA (ECDSA P-256, 10 years)
openssl ecparam -name prime256v1 -genkey -noout -out "$TMP_DIR/ca.key"
cat > "$TMP_DIR/ca.cnf" <<EOF
[req]
distinguished_name = dn
x509_extensions = v3_ca
prompt = no

[dn]
C = VN
O = ABC Pharmacy
OU = IoT Security PKI
CN = ABC Pharmacy IoT Root CA

[v3_ca]
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid:always,issuer
basicConstraints = critical, CA:true, pathlen:0
keyUsage = critical, keyCertSign, cRLSign

[ca]
default_ca = CA_default

[CA_default]
dir = $TMP_DIR
database = $TMP_DIR/index.txt
crlnumber = $TMP_DIR/crlnumber
default_md = sha256
default_crl_days = 365
EOF

: > "$TMP_DIR/index.txt"
echo "1000" > "$TMP_DIR/crlnumber"

openssl req -new -x509 -sha256 -days 3650 \
  -key "$TMP_DIR/ca.key" \
  -out "$TMP_DIR/ca.crt" \
  -config "$TMP_DIR/ca.cnf"

# 2. Mosquitto Broker Server Cert (ECDSA P-256, 3 years, SAN for external + internal Docker)
echo "[init-pki] Generating Mosquitto Broker Server Cert (SAN: DNS:$DOMAIN, DNS:mosquitto, IP:127.0.0.1)..."
openssl ecparam -name prime256v1 -genkey -noout -out "$TMP_DIR/server.key"
cat > "$TMP_DIR/server.cnf" <<EOF
[req]
distinguished_name = dn
req_extensions = v3_req
prompt = no

[dn]
C = VN
O = ABC Pharmacy
OU = IoT MQTT Broker
CN = $DOMAIN

[v3_req]
basicConstraints = critical, CA:FALSE
keyUsage = critical, digitalSignature
extendedKeyUsage = serverAuth
subjectAltName = DNS:$DOMAIN,DNS:mosquitto,DNS:localhost,IP:127.0.0.1
EOF

openssl req -new -sha256 \
  -key "$TMP_DIR/server.key" \
  -out "$TMP_DIR/server.csr" \
  -config "$TMP_DIR/server.cnf"

openssl x509 -req -sha256 -days 1095 \
  -in "$TMP_DIR/server.csr" \
  -CA "$TMP_DIR/ca.crt" \
  -CAkey "$TMP_DIR/ca.key" \
  -CAcreateserial \
  -out "$TMP_DIR/server.crt" \
  -extfile "$TMP_DIR/server.cnf" \
  -extensions v3_req

# 3. API Gateway Client Cert (ECDSA P-256, 3 years, CN=api-gateway)
echo "[init-pki] Generating API Gateway mTLS Client Cert (CN=api-gateway)..."
openssl ecparam -name prime256v1 -genkey -noout -out "$TMP_DIR/gateway.key"
cat > "$TMP_DIR/gateway.cnf" <<EOF
[req]
distinguished_name = dn
req_extensions = v3_client
prompt = no

[dn]
C = VN
O = ABC Pharmacy
OU = API Gateway
CN = api-gateway

[v3_client]
basicConstraints = critical, CA:FALSE
keyUsage = critical, digitalSignature
extendedKeyUsage = clientAuth
EOF

openssl req -new -sha256 \
  -key "$TMP_DIR/gateway.key" \
  -out "$TMP_DIR/gateway.csr" \
  -config "$TMP_DIR/gateway.cnf"

openssl x509 -req -sha256 -days 1095 \
  -in "$TMP_DIR/gateway.csr" \
  -CA "$TMP_DIR/ca.crt" \
  -CAkey "$TMP_DIR/ca.key" \
  -CAcreateserial \
  -out "$TMP_DIR/gateway.crt" \
  -extfile "$TMP_DIR/gateway.cnf" \
  -extensions v3_client

# 4. Initial Empty RFC 5280 CRL
echo "[init-pki] Generating initial empty RFC 5280 CRL (crl.pem)..."
openssl ca -gencrl \
  -config "$TMP_DIR/ca.cnf" \
  -keyfile "$TMP_DIR/ca.key" \
  -cert "$TMP_DIR/ca.crt" \
  -out "$TMP_DIR/crl.pem"

# 5. Atomic install with least-privilege permissions & separate broker artifacts
# - Private dir ($OUT_DIR): owned by api-gateway uid 1000 (node), ca.key & gateway.key 0600
# - Broker dir ($BROKER_DIR): owned by 1000:1883 (node:mosquitto), server.key 0640
GATEWAY_UID="${IOT_GATEWAY_UID:-1000}"
MOSQUITTO_GID="${IOT_MOSQUITTO_GID:-1883}"

cp "$TMP_DIR/ca.crt" "$OUT_DIR/ca.crt.tmp" && chown "$GATEWAY_UID:$GATEWAY_UID" "$OUT_DIR/ca.crt.tmp" 2>/dev/null || true
chmod 644 "$OUT_DIR/ca.crt.tmp" && mv "$OUT_DIR/ca.crt.tmp" "$OUT_DIR/ca.crt"
cp "$TMP_DIR/ca.key" "$OUT_DIR/ca.key.tmp" && chown "$GATEWAY_UID:$GATEWAY_UID" "$OUT_DIR/ca.key.tmp" 2>/dev/null || true
chmod 600 "$OUT_DIR/ca.key.tmp" && mv "$OUT_DIR/ca.key.tmp" "$OUT_DIR/ca.key"
cp "$TMP_DIR/gateway.crt" "$OUT_DIR/gateway.crt.tmp" && chown "$GATEWAY_UID:$GATEWAY_UID" "$OUT_DIR/gateway.crt.tmp" 2>/dev/null || true
chmod 644 "$OUT_DIR/gateway.crt.tmp" && mv "$OUT_DIR/gateway.crt.tmp" "$OUT_DIR/gateway.crt"
cp "$TMP_DIR/gateway.key" "$OUT_DIR/gateway.key.tmp" && chown "$GATEWAY_UID:$GATEWAY_UID" "$OUT_DIR/gateway.key.tmp" 2>/dev/null || true
chmod 600 "$OUT_DIR/gateway.key.tmp" && mv "$OUT_DIR/gateway.key.tmp" "$OUT_DIR/gateway.key"

if [ "$BROKER_DIR" != "$OUT_DIR" ]; then
  cp "$TMP_DIR/ca.crt" "$BROKER_DIR/ca.crt.tmp" && chown "$GATEWAY_UID:$MOSQUITTO_GID" "$BROKER_DIR/ca.crt.tmp" 2>/dev/null || true
  chmod 644 "$BROKER_DIR/ca.crt.tmp" && mv "$BROKER_DIR/ca.crt.tmp" "$BROKER_DIR/ca.crt"
fi
cp "$TMP_DIR/server.crt" "$BROKER_DIR/server.crt.tmp" && chown "$GATEWAY_UID:$MOSQUITTO_GID" "$BROKER_DIR/server.crt.tmp" 2>/dev/null || true
chmod 644 "$BROKER_DIR/server.crt.tmp" && mv "$BROKER_DIR/server.crt.tmp" "$BROKER_DIR/server.crt"
cp "$TMP_DIR/server.key" "$BROKER_DIR/server.key.tmp" && chown "$GATEWAY_UID:$MOSQUITTO_GID" "$BROKER_DIR/server.key.tmp" 2>/dev/null || true
chmod 640 "$BROKER_DIR/server.key.tmp" && mv "$BROKER_DIR/server.key.tmp" "$BROKER_DIR/server.key"
cp "$TMP_DIR/crl.pem" "$BROKER_DIR/crl.pem.tmp" && chown "$GATEWAY_UID:$MOSQUITTO_GID" "$BROKER_DIR/crl.pem.tmp" 2>/dev/null || true
chmod 644 "$BROKER_DIR/crl.pem.tmp" && mv "$BROKER_DIR/crl.pem.tmp" "$BROKER_DIR/crl.pem"
printf '%s\n' "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855" > "$BROKER_DIR/crl.revoked.sha256.tmp" && chown "$GATEWAY_UID:$MOSQUITTO_GID" "$BROKER_DIR/crl.revoked.sha256.tmp" 2>/dev/null || true
chmod 644 "$BROKER_DIR/crl.revoked.sha256.tmp" && mv "$BROKER_DIR/crl.revoked.sha256.tmp" "$BROKER_DIR/crl.revoked.sha256"

chown "$GATEWAY_UID:$GATEWAY_UID" "$OUT_DIR" 2>/dev/null || true
chmod 700 "$OUT_DIR" 2>/dev/null || true
if [ "$BROKER_DIR" != "$OUT_DIR" ]; then
  chown "$GATEWAY_UID:$MOSQUITTO_GID" "$BROKER_DIR" 2>/dev/null || true
  chmod 750 "$BROKER_DIR" 2>/dev/null || true
fi

echo "[init-pki] Done! Generated:"
ls -la "$OUT_DIR" "$BROKER_DIR"
