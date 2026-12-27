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
#   sh backend/docker/mosquitto/init-pki.sh [OUTPUT_DIR] [--force]
#   Example (Docker volume):
#     docker run --rm -v wdp301_iot_pki:/pki -v "$PWD/backend/docker/mosquitto/init-pki.sh:/init-pki.sh:ro" alpine:3.20 sh -c "apk add --no-cache openssl && sh /init-pki.sh /pki"
# ============================================================

set -eu

OUT_DIR="${1:-./.iot-pki}"
FORCE="${2:-}"
DOMAIN="${IOT_MQTT_DOMAIN:-mqtt.abcpharmacy.store}"

if ! command -v openssl >/dev/null 2>&1; then
  echo "ERROR: openssl is required to run init-pki.sh" >&2
  exit 1
fi

mkdir -p "$OUT_DIR"

if [ -s "$OUT_DIR/ca.crt" ] && [ -s "$OUT_DIR/server.crt" ] && [ -s "$OUT_DIR/gateway.crt" ] && [ -s "$OUT_DIR/crl.pem" ] && [ "$FORCE" != "--force" ]; then
  echo "[init-pki] PKI artifacts already exist in $OUT_DIR (pass --force to regenerate)."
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
keyUsage = critical, digitalSignature, keyEncipherment
extendedKeyUsage = serverAuth
subjectAltName = DNS:$DOMAIN,DNS:mosquitto,IP:127.0.0.1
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

# 5. Atomic install with least-privilege permissions
# - ca.key & gateway.key: 0600 (root / api-gateway ONLY; unreadable by mosquitto uid 1883)
# - server.key: 0644 (or 0640 gid 1883) so mosquitto uid 1883 can reload on SIGHUP
# - public certs & crl.pem: 0644
cp "$TMP_DIR/ca.crt" "$OUT_DIR/ca.crt.tmp" && chmod 644 "$OUT_DIR/ca.crt.tmp" && mv "$OUT_DIR/ca.crt.tmp" "$OUT_DIR/ca.crt"
cp "$TMP_DIR/ca.key" "$OUT_DIR/ca.key.tmp" && chmod 600 "$OUT_DIR/ca.key.tmp" && mv "$OUT_DIR/ca.key.tmp" "$OUT_DIR/ca.key"
cp "$TMP_DIR/server.crt" "$OUT_DIR/server.crt.tmp" && chmod 644 "$OUT_DIR/server.crt.tmp" && mv "$OUT_DIR/server.crt.tmp" "$OUT_DIR/server.crt"
cp "$TMP_DIR/server.key" "$OUT_DIR/server.key.tmp" && chmod 644 "$OUT_DIR/server.key.tmp" && mv "$OUT_DIR/server.key.tmp" "$OUT_DIR/server.key"
cp "$TMP_DIR/gateway.crt" "$OUT_DIR/gateway.crt.tmp" && chmod 644 "$OUT_DIR/gateway.crt.tmp" && mv "$OUT_DIR/gateway.crt.tmp" "$OUT_DIR/gateway.crt"
cp "$TMP_DIR/gateway.key" "$OUT_DIR/gateway.key.tmp" && chmod 600 "$OUT_DIR/gateway.key.tmp" && mv "$OUT_DIR/gateway.key.tmp" "$OUT_DIR/gateway.key"
cp "$TMP_DIR/crl.pem" "$OUT_DIR/crl.pem.tmp" && chmod 644 "$OUT_DIR/crl.pem.tmp" && mv "$OUT_DIR/crl.pem.tmp" "$OUT_DIR/crl.pem"

echo "[init-pki] Done! Generated:"
ls -la "$OUT_DIR"
