#pragma once

// =========================================================================
// ECDSA P-256 PUBLIC KEY (SPKI PEM) DE XAC MINH CHU KY SO SIGNED HTTPS OTA
// =========================================================================
// Dung `scripts/sign-firmware.mjs export-header` de tai tao va ghi de file nay
// bang khoa cong khai tu cap khoa ky Offline Production truoc khi build phat hanh.
// Private Key ky OTA TUYET DOI KHONG bao gio luu tren server hay tren ESP32!
// =========================================================================
// Danh dau khoa mau phat trien: profile esp32s3_prod_hardened se CHẶN bien dich
// neu ban quen thay bang khoa Production that qua `scripts/sign-firmware.mjs export-header`!
#define OTA_SIGNING_KEY_IS_DEV_PLACEHOLDER 1

static const char OTA_SIGNING_PUBKEY_PEM[] =
"-----BEGIN PUBLIC KEY-----\n"
"MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEcqT5qoV2jP0IgykDyymnk/tn1g2P\n"
"OmztoJKMw1JpYhRGlsVhCOEIR0gOcJY7vQIhoP2tfrmAHud0krxg6feLfg==\n"
"-----END PUBLIC KEY-----\n";
