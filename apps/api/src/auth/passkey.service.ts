import type { MfaChallenge, Passkey } from '@facilitu/contracts';
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  type AuthenticationResponseJSON,
  generateAuthenticationOptions,
  generateRegistrationOptions,
  type RegistrationResponseJSON,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import { decodeClientDataJSON } from '@simplewebauthn/server/helpers';

import { APP_CONFIG } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { ApiException } from '../errors/api.exception.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { RedisService } from '../redis/redis.service.js';
import type { AuthContext, ClientMeta } from './auth.context.js';
import { AuthService, type IssuedSession } from './auth.service.js';
import { RateLimiterService } from './rate-limiter.service.js';

/** How long the person has to touch the sensor once the options are out. */
const CHALLENGE_TTL_SECONDS = 300;
const MAX_PASSKEYS = 20;

/**
 * Passkeys (WebAuthn) with SimpleWebAuthn. Discoverable credentials, so signing in needs no
 * email first. User verification is required, which is why a passkey also counts as the
 * second step. Challenges live in Redis and are used once.
 */
@Injectable()
export class PasskeyService {
  private readonly logger = new Logger(PasskeyService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly limiter: RateLimiterService,
    private readonly auth: AuthService,
    @Inject(APP_CONFIG) private readonly config: Env,
  ) {}

  /** The relying party is the site's host name; the Android app proves it via assetlinks. */
  private get rpId(): string {
    return new URL(this.config.APP_ORIGIN).hostname;
  }

  private get origins(): string[] {
    return [this.config.APP_ORIGIN, ...this.config.PASSKEY_ANDROID_ORIGINS];
  }

  async list(userId: string): Promise<Passkey[]> {
    const rows = await this.prisma.passkey.findMany({
      where: { userId },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      synced: row.backedUp,
      createdAt: row.createdAt.toISOString(),
      lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    }));
  }

  async registrationOptions(auth: AuthContext): Promise<Record<string, unknown>> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: auth.userId },
      include: { passkeys: { select: { credentialId: true, transports: true } } },
    });
    const options = await generateRegistrationOptions({
      rpName: 'Facilitu',
      rpID: this.rpId,
      userName: user.email,
      userDisplayName: user.name,
      // Stable per account, so registering again on the same device replaces the old passkey.
      userID: new TextEncoder().encode(user.id),
      attestationType: 'none',
      excludeCredentials: user.passkeys.map((passkey) => ({
        id: passkey.credentialId,
        transports: passkey.transports,
      })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      timeout: CHALLENGE_TTL_SECONDS * 1000,
    });
    await this.redis.client.set(
      `passkey:register:${auth.userId}`,
      options.challenge,
      'EX',
      CHALLENGE_TTL_SECONDS,
    );
    return options as unknown as Record<string, unknown>;
  }

  async register(
    auth: AuthContext,
    credential: Record<string, unknown>,
    name: string,
  ): Promise<Passkey[]> {
    const expected = await this.redis.client.getdel(`passkey:register:${auth.userId}`);
    if (!expected) throw new ApiException('PASSKEY_FAILED');
    if ((await this.prisma.passkey.count({ where: { userId: auth.userId } })) >= MAX_PASSKEYS) {
      throw new ApiException('CONFLICT');
    }
    let verification;
    try {
      verification = await verifyRegistrationResponse({
        response: credential as unknown as RegistrationResponseJSON,
        expectedChallenge: expected,
        expectedOrigin: this.origins,
        expectedRPID: this.rpId,
        requireUserVerification: true,
      });
    } catch (error) {
      this.logger.warn(`Passkey registration refused: ${(error as Error).message}`);
      throw new ApiException('PASSKEY_FAILED');
    }
    if (!verification.verified) throw new ApiException('PASSKEY_FAILED');
    const info = verification.registrationInfo;
    await this.prisma.passkey.upsert({
      where: { credentialId: info.credential.id },
      update: {},
      create: {
        userId: auth.userId,
        credentialId: info.credential.id,
        publicKey: new Uint8Array(info.credential.publicKey),
        counter: info.credential.counter,
        transports: info.credential.transports ?? [],
        deviceType: info.credentialDeviceType,
        backedUp: info.credentialBackedUp,
        name,
      },
    });
    return this.list(auth.userId);
  }

  async rename(userId: string, id: string, name: string): Promise<Passkey[]> {
    const updated = await this.prisma.passkey.updateMany({ where: { id, userId }, data: { name } });
    if (updated.count === 0) throw new ApiException('NOT_FOUND');
    return this.list(userId);
  }

  /** Never leaves the account without a way in. */
  async remove(userId: string, id: string): Promise<Passkey[]> {
    const [user, links, passkeys] = await Promise.all([
      this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { passwordHash: true } }),
      this.prisma.oAuthAccount.count({ where: { userId } }),
      this.prisma.passkey.findMany({ where: { userId }, select: { id: true } }),
    ]);
    if (!passkeys.some((passkey) => passkey.id === id)) throw new ApiException('NOT_FOUND');
    if (!user.passwordHash && links === 0 && passkeys.length === 1) {
      throw new ApiException('LAST_SIGN_IN_METHOD');
    }
    await this.prisma.passkey.deleteMany({ where: { id, userId } });
    return this.list(userId);
  }

  /** Options for "sign in with a passkey": no account named, the device offers its passkeys. */
  async authenticationOptions(client: ClientMeta): Promise<Record<string, unknown>> {
    await this.limiter.consume(`passkey:ip:${client.ip}`, 60, 900);
    const options = await generateAuthenticationOptions({
      rpID: this.rpId,
      userVerification: 'required',
      timeout: CHALLENGE_TTL_SECONDS * 1000,
    });
    await this.redis.client.set(
      `passkey:login:${options.challenge}`,
      '1',
      'EX',
      CHALLENGE_TTL_SECONDS,
    );
    return options as unknown as Record<string, unknown>;
  }

  async authenticate(
    credential: Record<string, unknown>,
    client: ClientMeta,
  ): Promise<IssuedSession | MfaChallenge> {
    await this.limiter.consume(`passkey:ip:${client.ip}`, 60, 900);
    const response = credential as unknown as AuthenticationResponseJSON;
    let challenge: string;
    try {
      challenge = decodeClientDataJSON(response.response.clientDataJSON).challenge;
    } catch {
      throw new ApiException('PASSKEY_FAILED');
    }
    // One use per challenge, even if verification below fails.
    if (!(await this.redis.client.getdel(`passkey:login:${challenge}`))) {
      throw new ApiException('PASSKEY_FAILED');
    }
    const passkey = await this.prisma.passkey.findUnique({ where: { credentialId: response.id } });
    if (!passkey) throw new ApiException('PASSKEY_FAILED');

    let verification;
    try {
      verification = await verifyAuthenticationResponse({
        response,
        expectedChallenge: challenge,
        expectedOrigin: this.origins,
        expectedRPID: this.rpId,
        credential: {
          id: passkey.credentialId,
          publicKey: new Uint8Array(passkey.publicKey),
          counter: passkey.counter,
          transports: passkey.transports,
        },
        requireUserVerification: true,
      });
    } catch (error) {
      this.logger.warn(`Passkey sign-in refused: ${(error as Error).message}`);
      throw new ApiException('PASSKEY_FAILED');
    }
    if (!verification.verified) throw new ApiException('PASSKEY_FAILED');
    await this.prisma.passkey.update({
      where: { id: passkey.id },
      data: {
        counter: verification.authenticationInfo.newCounter,
        backedUp: verification.authenticationInfo.credentialBackedUp,
        lastUsedAt: new Date(),
      },
    });
    // Possession of the device plus its fingerprint, face or PIN: no second step on top.
    return this.auth.signIn(passkey.userId, client, { skipMfa: true });
  }
}
