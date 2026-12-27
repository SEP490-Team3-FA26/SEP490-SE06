#!/usr/bin/env node
/**
 * ABC Pharmacy — Offline ECDSA P-256 Firmware Signing Tool (Signed HTTPS OTA)
 *
 * Uses ONLY Node.js native `node:crypto`, `node:fs`, `node:path` (zero dependencies).
 *
 * Cryptographic Contract (matches ESP32-S3 mbedTLS SignedOtaService & Gateway IotDeviceService):
 * - Curve: ECDSA P-256 (prime256v1 / secp256r1)
 * - Public Key Header: `esp32-s3-sensor/include/OtaSigningKey.h` -> `OTA_SIGNING_PUBKEY_PEM`
 * - Binary Digest: SHA-256 over raw `.bin` firmware bytes (64 lowercase hex chars)
 * - Signed Payload (version-bound anti-downgrade):
 *     `ABC_OTA_V1\n<version>\n<sha256_lowercase_hex>\n`
 * - Signature: ECDSA-SHA256 in ASN.1 DER encoding, Base64-encoded
 *   Compatible natively with `mbedtls_pk_verify(&pk, MBEDTLS_MD_SHA256, manifest_hash_32, 32, der, der_len)`
 *
 * Commands:
 *   node scripts/sign-firmware.mjs keygen [--out-dir .ota-keys] [--header esp32-s3-sensor/include/OtaSigningKey.h] [--force]
 *   node scripts/sign-firmware.mjs export-header --pub <public.pem> [--out esp32-s3-sensor/include/OtaSigningKey.h]
 *   node scripts/sign-firmware.mjs sign --bin <firmware.bin> --key <private.pem> --version <x.y.z> [--url https://...] [--out manifest.json]
 *   node scripts/sign-firmware.mjs verify --bin <firmware.bin> --pub <public.pem|OtaSigningKey.h> (--manifest <file.json> | --sha256 <hex> --signature <b64>)
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

function buildVersionBoundSigningPayload(version, sha256Hex) {
  return Buffer.from(`ABC_OTA_V1\n${version}\n${sha256Hex.toLowerCase()}\n`, 'utf8');
}

function printUsage() {
  console.log(`ABC Pharmacy Signed OTA CLI (ECDSA P-256 / SHA-256 / ASN.1 DER Base64)

Usage:
  node scripts/sign-firmware.mjs keygen [--out-dir .ota-keys] [--header <path>] [--force]
  node scripts/sign-firmware.mjs export-header --pub <public.pem> [--out esp32-s3-sensor/include/OtaSigningKey.h]
  node scripts/sign-firmware.mjs sign --bin <firmware.bin> --key <private.pem> --version <x.y.z> [--url <https://...>] [--out <manifest.json>]
  node scripts/sign-firmware.mjs verify --bin <firmware.bin> --pub <public.pem|OtaSigningKey.h> (--manifest <manifest.json> | --sha256 <hex> --signature <base64>)
`);
}

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        args[key] = true;
      } else {
        args[key] = next;
        i++;
      }
    } else {
      args._.push(token);
    }
  }
  return args;
}

function computeSpkiFingerprint(publicKeyObj) {
  const spkiDer = publicKeyObj.export({ type: 'spki', format: 'der' });
  const hex16 = crypto.createHash('sha256').update(spkiDer).digest('hex').slice(0, 16).toUpperCase();
  return `${hex16.slice(0, 4)}-${hex16.slice(4, 8)}-${hex16.slice(8, 12)}-${hex16.slice(12, 16)}`;
}

function assertEcP256Key(keyObj, roleLabel) {
  const details = keyObj.asymmetricKeyDetails || {};
  if (keyObj.asymmetricKeyType !== 'ec' || (details.namedCurve !== 'prime256v1' && details.namedCurve !== 'P-256')) {
    throw new Error(`${roleLabel} must be an ECDSA P-256 (prime256v1) key; got type=${keyObj.asymmetricKeyType}, curve=${details.namedCurve}`);
  }
}

function buildHeaderContent(publicPem, fingerprint) {
  const normalizedPem = publicPem.replace(/\r\n/g, '\n').trim();
  const lines = normalizedPem.split('\n').map((line) => `"${line}\\n"`).join('\n');
  return `#pragma once

// =========================================================================
// ABC Pharmacy — ECDSA P-256 Public Key cho Signed HTTPS OTA Verification
// Key Fingerprint (SHA-256 SPKI): ${fingerprint}
// Sinh tu dong boi: scripts/sign-firmware.mjs
//
// QUAN TRONG:
// - CHI nhung Public Key vao firmware (tuyet doi KHONG nhung Private Key).
// - Private Key giu offline tren may build bao mat cua Admin IT / Release Eng.
// - ESP32-S3 xac thuc chu ky ASN.1 DER ECDSA-SHA256 truoc khi switch partition.
// =========================================================================
static const char OTA_SIGNING_PUBKEY_PEM[] =
${lines};
`;
}

function extractPublicKeyFromFile(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  let pem = raw;
  if (!raw.includes('-----BEGIN PUBLIC KEY-----\n')) {
    // Support extracting PEM directly from C header (OtaSigningKey.h)
    const unescaped = raw
      .replace(/\\n/g, '\n')
      .replace(/"\s*\n\s*"/g, '')
      .replace(/"/g, '');
    const match = unescaped.match(/-----BEGIN PUBLIC KEY-----[\s\S]+?-----END PUBLIC KEY-----/);
    if (!match) {
      throw new Error(`Could not find SPKI PEM block in ${filePath}`);
    }
    pem = `${match[0].trim()}\n`;
  }
  const pubKey = crypto.createPublicKey(pem);
  assertEcP256Key(pubKey, 'Public key');
  return pubKey;
}

function cmdKeygen(args) {
  const outDir = path.resolve(args['out-dir'] || '.ota-keys');
  const force = Boolean(args.force);
  const privPath = path.join(outDir, 'ota-signing-private.pem');
  const pubPath = path.join(outDir, 'ota-signing-public.pem');

  if (!force && (fs.existsSync(privPath) || fs.existsSync(pubPath))) {
    throw new Error(`Key files already exist in ${outDir}. Pass --force to overwrite (WARNING: breaks OTA for devices flashed with previous public key).`);
  }

  fs.mkdirSync(outDir, { recursive: true });

  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  });

  const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' });
  const fingerprint = computeSpkiFingerprint(publicKey);

  fs.writeFileSync(privPath, privatePem, { mode: 0o600 });
  fs.writeFileSync(pubPath, publicPem, { mode: 0o644 });

  console.error(`[sign-firmware] Generated ECDSA P-256 OTA signing keypair:`);
  console.error(`  Private key (KEEP OFFLINE, NEVER COMMIT): ${privPath}`);
  console.error(`  Public key:                               ${pubPath}`);
  console.error(`  SPKI Fingerprint:                         ${fingerprint}`);

  if (args.header) {
    const headerPath = path.resolve(String(args.header));
    fs.mkdirSync(path.dirname(headerPath), { recursive: true });
    fs.writeFileSync(headerPath, buildHeaderContent(publicPem, fingerprint), 'utf8');
    console.error(`  Exported C header:                        ${headerPath}`);
  } else {
    console.error(`  Next step: node scripts/sign-firmware.mjs export-header --pub "${pubPath}" --out esp32-s3-sensor/include/OtaSigningKey.h`);
  }
}

function cmdExportHeader(args) {
  if (!args.pub) {
    throw new Error('Missing required option: --pub <public.pem>');
  }
  const pubPath = path.resolve(String(args.pub));
  const outPath = path.resolve(String(args.out || 'esp32-s3-sensor/include/OtaSigningKey.h'));

  const pubKey = extractPublicKeyFromFile(pubPath);
  const publicPem = pubKey.export({ type: 'spki', format: 'pem' });
  const fingerprint = computeSpkiFingerprint(pubKey);

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, buildHeaderContent(publicPem, fingerprint), 'utf8');

  console.error(`[sign-firmware] Exported OTA_SIGNING_PUBKEY_PEM to ${outPath} (Fingerprint: ${fingerprint})`);
}

function cmdSign(args) {
  if (!args.bin) throw new Error('Missing required option: --bin <firmware.bin>');
  if (!args.key) throw new Error('Missing required option: --key <private.pem>');
  if (!args.version) throw new Error('Missing required option: --version <semver>');

  const version = String(args.version).trim();
  if (!SEMVER_RE.test(version)) {
    throw new Error(`Invalid --version "${version}". Expected SemVer (e.g. 5.0.1).`);
  }

  let url;
  if (args.url) {
    url = String(args.url).trim();
    if (!url.startsWith('https://')) {
      throw new Error(`OTA --url must use HTTPS (got "${url}").`);
    }
  }

  const binPath = path.resolve(String(args.bin));
  const keyPath = path.resolve(String(args.key));

  const binBuf = fs.readFileSync(binPath);
  if (binBuf.length === 0) {
    throw new Error(`Firmware binary is empty: ${binPath}`);
  }

  const privateKey = crypto.createPrivateKey(fs.readFileSync(keyPath, 'utf8'));
  assertEcP256Key(privateKey, 'Private key');

  const sha256 = crypto.createHash('sha256').update(binBuf).digest('hex');
  const signingPayload = buildVersionBoundSigningPayload(version, sha256);
  const signatureDer = crypto.sign('sha256', signingPayload, {
    key: privateKey,
    dsaEncoding: 'der',
  });
  const signature = signatureDer.toString('base64');

  // Self-verify immediately before releasing manifest
  const derivedPub = crypto.createPublicKey(privateKey);
  const ok = crypto.verify(
    'sha256',
    signingPayload,
    { key: derivedPub, dsaEncoding: 'der' },
    signatureDer,
  );
  if (!ok) {
    throw new Error('Internal self-verification failed for generated ECDSA signature.');
  }

  const manifest = {
    version,
    ...(url ? { url } : {}),
    sha256,
    signature,
  };

  const jsonOutput = `${JSON.stringify(manifest, null, 2)}\n`;

  if (args.out) {
    const outPath = path.resolve(String(args.out));
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, jsonOutput, 'utf8');
    console.error(`[sign-firmware] Signed ${path.basename(binPath)} (${binBuf.length} bytes) -> ${outPath}`);
  }

  process.stdout.write(jsonOutput);
}

function cmdVerify(args) {
  if (!args.bin) throw new Error('Missing required option: --bin <firmware.bin>');
  if (!args.pub) throw new Error('Missing required option: --pub <public.pem|OtaSigningKey.h>');

  let expectedVersion = args.version ? String(args.version).trim() : '';
  let expectedSha256 = args.sha256 ? String(args.sha256).trim().toLowerCase() : '';
  let signatureB64 = args.signature ? String(args.signature).trim() : '';

  if (args.manifest) {
    const manifest = JSON.parse(fs.readFileSync(path.resolve(String(args.manifest)), 'utf8'));
    expectedVersion = String(manifest.version || '').trim();
    expectedSha256 = String(manifest.sha256 || '').trim().toLowerCase();
    signatureB64 = String(manifest.signature || '').trim();
  }

  if (!expectedVersion || !expectedSha256 || !signatureB64) {
    throw new Error('Provide either --manifest <file.json> or --version <semver> --sha256 <hex> --signature <base64>.');
  }

  const binBuf = fs.readFileSync(path.resolve(String(args.bin)));
  const actualSha256 = crypto.createHash('sha256').update(binBuf).digest('hex');

  if (actualSha256 !== expectedSha256) {
    console.error(`[verify] FAILED: SHA-256 mismatch!\n  Expected: ${expectedSha256}\n  Actual:   ${actualSha256}`);
    process.exit(1);
  }

  const publicKey = extractPublicKeyFromFile(path.resolve(String(args.pub)));
  const sigBuf = Buffer.from(signatureB64, 'base64');
  const signingPayload = buildVersionBoundSigningPayload(expectedVersion, actualSha256);
  const valid = crypto.verify('sha256', signingPayload, { key: publicKey, dsaEncoding: 'der' }, sigBuf);

  if (!valid) {
    console.error('[verify] FAILED: ECDSA P-256 version-bound signature verification rejected!');
    process.exit(1);
  }

  console.log(`[verify] OK: Version (${expectedVersion}), SHA-256 (${actualSha256}) and ECDSA P-256 ASN.1 DER signature verified successfully.`);
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0];

  if (!cmd || cmd === 'help' || args.help) {
    printUsage();
    process.exit(cmd ? 0 : 1);
  }

  switch (cmd) {
    case 'keygen':
      cmdKeygen(args);
      break;
    case 'export-header':
      cmdExportHeader(args);
      break;
    case 'sign':
      cmdSign(args);
      break;
    case 'verify':
      cmdVerify(args);
      break;
    default:
      console.error(`Unknown command: ${cmd}`);
      printUsage();
      process.exit(1);
  }
}

try {
  main();
} catch (err) {
  console.error(`[sign-firmware] ERROR: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
