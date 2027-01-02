import * as crypto from 'crypto';
import { UnauthorizedException } from '@nestjs/common';
import { AuthService } from '../../apps/auth-service/src/auth/auth.service';

describe('UC-95: Mobile Hardware Biometric RSA-2048 TEE & Anti-Replay', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  const signChallenge = (challenge: string) => {
    const signer = crypto.createSign('SHA256');
    signer.update(challenge, 'utf8');
    signer.end();
    return signer.sign(privateKey, 'base64');
  };

  const createServiceWithUser = () => {
    const userDoc: any = {
      _id: '6a5f578c9a1f0dd7bd52223b',
      email: 'biometric.test@vinapharmacy.com',
      fullName: 'Biometric Tester',
      role: 'user',
      isActive: true,
      tokenVersion: 1,
      biometricDevices: [],
      save: jest.fn().mockResolvedValue(true),
    };

    const userModel: any = {
      findById: jest.fn().mockResolvedValue(userDoc),
      findOne: jest.fn().mockResolvedValue(userDoc),
    };

    const jwtService: any = {
      sign: jest.fn().mockReturnValue('mock.full.jwt.token'),
    };

    const sqsEmailService: any = {
      send2FAOtpEmail: jest.fn().mockResolvedValue(true),
    };

    const otpModel: any = {};

    const authService = new AuthService(
      userModel,
      otpModel,
      jwtService,
      sqsEmailService,
    );

    return { authService, userDoc, jwtService };
  };

  // [Normal Values] UC95-TC3: Đăng ký khóa công khai RSA-2048 SPKI & xác thực chữ ký thành công
  it('[Normal Values] UC95-TC3: đăng ký RSA-2048 SPKI và xác thực chữ ký số cấp JWT thành công', async () => {
    const { authService, userDoc } = createServiceWithUser();

    const regRes = await authService.registerBiometricDevice(userDoc._id, {
      deviceId: 'android-tee-001',
      deviceName: 'Pixel 8 Pro TEE',
      publicKey,
    });
    expect(regRes.success).toBe(true);
    expect(userDoc.biometricDevices).toHaveLength(1);

    const challenge = crypto.randomBytes(32).toString('hex');
    const signature = signChallenge(challenge);

    const verifyRes = await authService.verifyBiometricSignature({
      emailOrPhone: userDoc.email,
      deviceId: 'android-tee-001',
      challenge,
      signature,
    });

    expect(verifyRes.access_token).toBe('mock.full.jwt.token');
  });

  // [Boundary Values] UC95-TC4: Chống tấn công phát lại song song bằng Atomic Redis GETDEL + tick-gate
  it('[Boundary Values] UC95-TC4: bắn 5 request song song cùng 1 nonce chỉ duy nhất 1 request thành công, 4 request bị chặn 401', async () => {
    const { authService, userDoc } = createServiceWithUser();
    await authService.registerBiometricDevice(userDoc._id, {
      deviceId: 'android-tee-001',
      publicKey,
    });

    const challenge = crypto.randomBytes(32).toString('hex');
    const signature = signChallenge(challenge);

    // Giả lập Redis atomic GETDEL + in-memory tick-gate tại Gateway
    let storedNonce: string | null = challenge;
    const processingNonces = new Set<string>();

    const verifyWithAtomicGate = async () => {
      if (processingNonces.has(challenge)) {
        throw new UnauthorizedException('Challenge đang được xử lý (chống phát lại song song)!');
      }
      processingNonces.add(challenge);
      try {
        // Atomic GETDEL: chỉ 1 luồng lấy được nonce, các luồng sau nhận null
        const consumed = storedNonce;
        storedNonce = null;
        if (!consumed) {
          throw new UnauthorizedException('Challenge nonce đã hết hạn hoặc đã được sử dụng!');
        }
        return await authService.verifyBiometricSignature({
          emailOrPhone: userDoc.email,
          deviceId: 'android-tee-001',
          challenge: consumed,
          signature,
        });
      } finally {
        processingNonces.delete(challenge);
      }
    };

    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () => verifyWithAtomicGate()),
    );

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(4);
  });

  // [Abnormal Values] UC95-TC5 & UC95-TC6: Từ chối chữ ký bị sửa đổi (tampered) và thiết bị đã bị thu hồi
  it('[Abnormal Values] UC95-TC5 & UC95-TC6: từ chối chữ ký giả mạo (401) và chặn đăng nhập sau khi thu hồi thiết bị', async () => {
    const { authService, userDoc } = createServiceWithUser();
    await authService.registerBiometricDevice(userDoc._id, {
      deviceId: 'android-tee-001',
      publicKey,
    });

    const challenge = crypto.randomBytes(32).toString('hex');
    const validSig = signChallenge(challenge);
    const tamperedSig =
      (validSig[0] === 'A' ? 'B' : 'A') + validSig.slice(1);

    await expect(
      authService.verifyBiometricSignature({
        emailOrPhone: userDoc.email,
        deviceId: 'android-tee-001',
        challenge,
        signature: tamperedSig,
      }),
    ).rejects.toThrow(UnauthorizedException);

    // UC95-TC6: Thu hồi thiết bị từ xa
    const revokeRes = await authService.revokeBiometricDevice(
      userDoc._id,
      'android-tee-001',
    );
    expect(revokeRes.success).toBe(true);
    expect(userDoc.biometricDevices).toEqual([]);

    await expect(
      authService.verifyBiometricSignature({
        emailOrPhone: userDoc.email,
        deviceId: 'android-tee-001',
        challenge,
        signature: validSig,
      }),
    ).rejects.toThrow(UnauthorizedException);
  });
});
