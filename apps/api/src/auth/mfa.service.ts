import { RECOVERY_CODE_COUNT, type TotpSetupResponse } from '@facilitu/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { APP_CONFIG } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { ApiException } from '../errors/api.exception.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { sha256 } from './crypto.js';
import { RateLimiterService } from './rate-limiter.service.js';
import {
  newRecoveryCode,
  newTotpSecret,
  normalizeRecoveryCode,
  openTotpSecret,
  otpauthUrl,
  sealTotpSecret,
  verifyTotp,
} from './totp.js';

/**
 * The second sign-in step: an authenticator app (TOTP) plus one-time recovery codes for when
 * the phone is lost. The secret is sealed at rest; recovery codes are kept only as hashes.
 */
@Injectable()
export class MfaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly limiter: RateLimiterService,
    @Inject(APP_CONFIG) private readonly config: Env,
  ) {}

  async status(userId: string): Promise<{ totp: boolean; recoveryCodesLeft: number }> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { totpEnabledAt: true },
    });
    if (!user.totpEnabledAt) return { totp: false, recoveryCodesLeft: 0 };
    const recoveryCodesLeft = await this.prisma.recoveryCode.count({
      where: { userId, usedAt: null },
    });
    return { totp: true, recoveryCodesLeft };
  }

  async isEnabled(userId: string): Promise<boolean> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { totpEnabledAt: true },
    });
    return Boolean(user?.totpEnabledAt);
  }

  /** A fresh secret to scan. Starting over replaces any setup left unfinished. */
  async setup(userId: string): Promise<TotpSetupResponse> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (user.totpEnabledAt) throw new ApiException('MFA_ALREADY_ENABLED');
    const secret = newTotpSecret();
    await this.prisma.user.update({
      where: { id: userId },
      data: { totpSecret: this.seal(secret, userId), totpLastStep: null },
    });
    return { secret, otpauthUrl: otpauthUrl(secret, user.email) };
  }

  /** The first code from the app proves it was set up right; only then is sign-in affected. */
  async enable(userId: string, code: string): Promise<string[]> {
    await this.limiter.consume(`mfa:user:${userId}`, 10, 900);
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (user.totpEnabledAt) throw new ApiException('MFA_ALREADY_ENABLED');
    if (!user.totpSecret) throw new ApiException('MFA_NOT_ENABLED');
    const step = verifyTotp(this.open(user.totpSecret, userId), code, null);
    if (step === null) throw new ApiException('INVALID_MFA_CODE');
    await this.prisma.user.update({
      where: { id: userId },
      data: { totpEnabledAt: new Date(), totpLastStep: step },
    });
    return this.replaceRecoveryCodes(userId);
  }

  async disable(userId: string, code: string): Promise<void> {
    await this.verify(userId, code);
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: userId },
        data: { totpSecret: null, totpEnabledAt: null, totpLastStep: null },
      }),
      this.prisma.recoveryCode.deleteMany({ where: { userId } }),
    ]);
  }

  async regenerateRecoveryCodes(userId: string, code: string): Promise<string[]> {
    await this.verify(userId, code);
    return this.replaceRecoveryCodes(userId);
  }

  /**
   * Accepts a current authenticator code or an unused recovery code, each only once. Throws
   * INVALID_MFA_CODE otherwise; attempts are rate-limited per account.
   */
  async verify(userId: string, code: string): Promise<void> {
    await this.limiter.consume(`mfa:user:${userId}`, 10, 900);
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (!user.totpEnabledAt || !user.totpSecret) throw new ApiException('MFA_NOT_ENABLED');

    if (/^\d{6}$/.test(code)) {
      const step = verifyTotp(this.open(user.totpSecret, userId), code, user.totpLastStep);
      if (step !== null) {
        // Compare-and-swap: two requests racing with the same code cannot both pass.
        const claimed = await this.prisma.user.updateMany({
          where: {
            id: userId,
            OR: [{ totpLastStep: null }, { totpLastStep: { lt: step } }],
          },
          data: { totpLastStep: step },
        });
        if (claimed.count === 1) return this.passed(userId);
      }
      throw new ApiException('INVALID_MFA_CODE');
    }

    const used = await this.prisma.recoveryCode.updateMany({
      where: { userId, codeHash: sha256(normalizeRecoveryCode(code)), usedAt: null },
      data: { usedAt: new Date() },
    });
    if (used.count === 1) return this.passed(userId);
    throw new ApiException('INVALID_MFA_CODE');
  }

  private async passed(userId: string): Promise<void> {
    await this.limiter.reset(`mfa:user:${userId}`);
  }

  private async replaceRecoveryCodes(userId: string): Promise<string[]> {
    const codes = Array.from({ length: RECOVERY_CODE_COUNT }, () => newRecoveryCode());
    await this.prisma.$transaction([
      this.prisma.recoveryCode.deleteMany({ where: { userId } }),
      this.prisma.recoveryCode.createMany({
        data: codes.map((code) => ({ userId, codeHash: sha256(normalizeRecoveryCode(code)) })),
      }),
    ]);
    return codes;
  }

  private seal(secret: string, userId: string): string {
    return sealTotpSecret(secret, this.config.AUTH_SECRET, userId);
  }

  private open(sealed: string, userId: string): string {
    return openTotpSecret(sealed, this.config.AUTH_SECRET, userId);
  }
}
