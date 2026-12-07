import {
  type AuthResponse,
  changeEmailRequestSchema,
  changePasswordRequestSchema,
  enableTotpRequestSchema,
  type LoginResponse,
  mfaConfirmRequestSchema,
  type RecoveryCodesResponse,
  type TotpSetupResponse,
  verifyMfaRequestSchema,
  confirmEmailChangeRequestSchema,
  forgotPasswordRequestSchema,
  loginRequestSchema,
  MAX_IMAGE_BYTES,
  type MeResponse,
  pushDeviceRequestSchema,
  webPushSubscriptionRequestSchema,
  refreshRequestSchema,
  resetPasswordRequestSchema,
  type SessionInfo,
  signupRequestSchema,
  switchWorkspaceRequestSchema,
  updatePreferencesRequestSchema,
  updateProfileRequestSchema,
  verifyEmailRequestSchema,
} from '@facilitu/contracts';
import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { z } from 'zod';

import { ApiException } from '../errors/api.exception.js';
import { ZodValidationPipe } from '../errors/zod-validation.pipe.js';
import { requireImage } from '../images/upload.js';
import type { UploadedImage } from '../images/images.service.js';
import {
  type ApiRequest,
  type AuthContext,
  Client,
  type ClientMeta,
  CurrentAuth,
  Public,
} from './auth.context.js';
import { AuthService } from './auth.service.js';
import { MfaService } from './mfa.service.js';
import { type CookieResponse, readCookie, REFRESH_COOKIE } from './cookies.js';
import { SessionCookies } from './session-cookies.service.js';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly cookies: SessionCookies,
    private readonly mfa: MfaService,
  ) {}

  @Public()
  @Get('signup/status')
  @Header('Cache-Control', 'no-store')
  async signupStatus(): Promise<{ bootstrapRequired: boolean }> {
    return { bootstrapRequired: await this.auth.isBootstrapRequired() };
  }

  @Public()
  @Post('signup')
  @Header('Cache-Control', 'no-store')
  async signup(
    @Body(new ZodValidationPipe(signupRequestSchema)) body: z.infer<typeof signupRequestSchema>,
    @Client() client: ClientMeta,
    @Res({ passthrough: true }) response: CookieResponse,
  ): Promise<AuthResponse> {
    return this.cookies.setSession(response, await this.auth.signup(body, client), client);
  }

  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async login(
    @Body(new ZodValidationPipe(loginRequestSchema)) body: z.infer<typeof loginRequestSchema>,
    @Client() client: ClientMeta,
    @Res({ passthrough: true }) response: CookieResponse,
  ): Promise<LoginResponse> {
    const result = await this.auth.login(body, client);
    if ('mfaRequired' in result) return result;
    return this.cookies.setSession(response, result, client);
  }

  @Public()
  @Post('mfa/verify')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async verifyMfa(
    @Body(new ZodValidationPipe(verifyMfaRequestSchema))
    body: z.infer<typeof verifyMfaRequestSchema>,
    @Client() client: ClientMeta,
    @Res({ passthrough: true }) response: CookieResponse,
  ): Promise<AuthResponse> {
    const issued = await this.auth.verifyMfaLogin(body.mfaToken, body.code, client);
    return this.cookies.setSession(response, issued, client);
  }

  @Post('mfa/totp/setup')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  setupTotp(@CurrentAuth() auth: AuthContext): Promise<TotpSetupResponse> {
    return this.mfa.setup(auth.userId);
  }

  @Post('mfa/totp/enable')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async enableTotp(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(enableTotpRequestSchema))
    body: z.infer<typeof enableTotpRequestSchema>,
  ): Promise<RecoveryCodesResponse> {
    return { recoveryCodes: await this.mfa.enable(auth.userId, body.code) };
  }

  @Post('mfa/disable')
  @HttpCode(HttpStatus.NO_CONTENT)
  disableMfa(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(mfaConfirmRequestSchema))
    body: z.infer<typeof mfaConfirmRequestSchema>,
  ): Promise<void> {
    return this.mfa.disable(auth.userId, body.code);
  }

  @Post('mfa/recovery-codes')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async regenerateRecoveryCodes(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(mfaConfirmRequestSchema))
    body: z.infer<typeof mfaConfirmRequestSchema>,
  ): Promise<RecoveryCodesResponse> {
    return { recoveryCodes: await this.mfa.regenerateRecoveryCodes(auth.userId, body.code) };
  }

  @Public()
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async refresh(
    @Body(new ZodValidationPipe(refreshRequestSchema)) body: z.infer<typeof refreshRequestSchema>,
    @Req() request: ApiRequest,
    @Client() client: ClientMeta,
    @Res({ passthrough: true }) response: CookieResponse,
  ): Promise<AuthResponse> {
    const token = body.refreshToken ?? readCookie(request.headers.cookie, REFRESH_COOKIE);
    if (!token) throw new ApiException('UNAUTHORIZED');
    try {
      return this.cookies.setSession(response, await this.auth.refresh(token), client);
    } catch (error) {
      if (error instanceof ApiException && error.code === 'UNAUTHORIZED') {
        this.cookies.clear(response);
      }
      throw error;
    }
  }

  /** Works with an expired access token too: the refresh token identifies the session. */
  @Public()
  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(
    @Body(new ZodValidationPipe(refreshRequestSchema.optional()))
    body: z.infer<typeof refreshRequestSchema> | undefined,
    @Req() request: ApiRequest,
    @Res({ passthrough: true }) response: CookieResponse,
  ): Promise<void> {
    const refresh = body?.refreshToken ?? readCookie(request.headers.cookie, REFRESH_COOKIE);
    const sessionId = request.auth?.sessionId ?? (refresh ? this.auth.sessionIdOf(refresh) : null);
    if (sessionId) await this.auth.logout(sessionId);
    this.cookies.clear(response);
  }

  @Get('me')
  @Header('Cache-Control', 'no-store')
  me(@CurrentAuth() auth: AuthContext): Promise<MeResponse> {
    return this.auth.me(auth);
  }

  @Patch('preferences')
  updatePreferences(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(updatePreferencesRequestSchema))
    body: z.infer<typeof updatePreferencesRequestSchema>,
  ): Promise<MeResponse> {
    return this.auth.updatePreferences(auth, body);
  }

  @Patch('profile')
  updateProfile(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(updateProfileRequestSchema))
    body: z.infer<typeof updateProfileRequestSchema>,
  ): Promise<MeResponse> {
    return this.auth.updateProfile(auth, body);
  }

  /** multipart/form-data: `file`, a photo up to MAX_IMAGE_BYTES. */
  @Post('avatar')
  @HttpCode(HttpStatus.OK)
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_IMAGE_BYTES, files: 1, fields: 0 } }),
  )
  uploadAvatar(
    @CurrentAuth() auth: AuthContext,
    @UploadedFile() file: UploadedImage | undefined,
  ): Promise<MeResponse> {
    return this.auth.setAvatar(auth, requireImage(file));
  }

  @Delete('avatar')
  removeAvatar(@CurrentAuth() auth: AuthContext): Promise<MeResponse> {
    return this.auth.setAvatar(auth, null);
  }

  @Post('email/change')
  @HttpCode(HttpStatus.OK)
  requestEmailChange(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(changeEmailRequestSchema))
    body: z.infer<typeof changeEmailRequestSchema>,
  ): Promise<MeResponse> {
    return this.auth.requestEmailChange(auth, body);
  }

  @Delete('email/change')
  cancelEmailChange(@CurrentAuth() auth: AuthContext): Promise<MeResponse> {
    return this.auth.cancelEmailChange(auth);
  }

  @Public()
  @Post('email/confirm')
  @HttpCode(HttpStatus.NO_CONTENT)
  confirmEmailChange(
    @Body(new ZodValidationPipe(confirmEmailChangeRequestSchema))
    body: z.infer<typeof confirmEmailChangeRequestSchema>,
  ): Promise<void> {
    return this.auth.confirmEmailChange(body.token);
  }

  @Post('push-devices')
  @HttpCode(HttpStatus.NO_CONTENT)
  registerPushDevice(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(pushDeviceRequestSchema))
    body: z.infer<typeof pushDeviceRequestSchema>,
  ): Promise<void> {
    return this.auth.registerPushDevice(auth, body);
  }

  @Delete('push-devices')
  @HttpCode(HttpStatus.NO_CONTENT)
  removePushDevice(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(pushDeviceRequestSchema.pick({ token: true })))
    body: { token: string },
  ): Promise<void> {
    return this.auth.removePushDevice(auth, body.token);
  }

  @Get('push-devices/web-key')
  webPushKey(): { publicKey: string | null } {
    return this.auth.webPushKey();
  }

  @Post('push-devices/web')
  @HttpCode(HttpStatus.NO_CONTENT)
  registerWebPushDevice(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(webPushSubscriptionRequestSchema))
    body: z.infer<typeof webPushSubscriptionRequestSchema>,
  ): Promise<void> {
    return this.auth.registerWebPushDevice(auth, body);
  }

  @Delete('push-devices/web')
  @HttpCode(HttpStatus.NO_CONTENT)
  removeWebPushDevice(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(webPushSubscriptionRequestSchema.pick({ endpoint: true })))
    body: { endpoint: string },
  ): Promise<void> {
    return this.auth.removePushDevice(auth, body.endpoint);
  }

  @Post('workspace')
  @HttpCode(HttpStatus.OK)
  async switchWorkspace(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(switchWorkspaceRequestSchema))
    body: z.infer<typeof switchWorkspaceRequestSchema>,
    @Res({ passthrough: true }) response: CookieResponse,
  ): Promise<MeResponse> {
    const { me, access } = await this.auth.switchWorkspace(auth, body.workspaceId);
    this.cookies.setAccess(response, access);
    return me;
  }

  @Get('sessions')
  @Header('Cache-Control', 'no-store')
  async sessions(@CurrentAuth() auth: AuthContext): Promise<{ sessions: SessionInfo[] }> {
    return { sessions: await this.auth.listSessions(auth) };
  }

  @Delete('sessions/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  revokeSession(
    @CurrentAuth() auth: AuthContext,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    return this.auth.revokeSession(auth, id);
  }

  @Public()
  @Post('verify-email')
  @HttpCode(HttpStatus.NO_CONTENT)
  verifyEmail(
    @Body(new ZodValidationPipe(verifyEmailRequestSchema))
    body: z.infer<typeof verifyEmailRequestSchema>,
  ): Promise<void> {
    return this.auth.verifyEmail(body.token);
  }

  @Post('verify-email/resend')
  @HttpCode(HttpStatus.NO_CONTENT)
  resendVerification(@CurrentAuth() auth: AuthContext): Promise<void> {
    return this.auth.resendVerification(auth);
  }

  @Public()
  @Post('password/forgot')
  @HttpCode(HttpStatus.NO_CONTENT)
  forgotPassword(
    @Body(new ZodValidationPipe(forgotPasswordRequestSchema))
    body: z.infer<typeof forgotPasswordRequestSchema>,
    @Client() client: ClientMeta,
  ): Promise<void> {
    return this.auth.forgotPassword(body.email, client);
  }

  @Public()
  @Post('password/reset')
  @HttpCode(HttpStatus.NO_CONTENT)
  resetPassword(
    @Body(new ZodValidationPipe(resetPasswordRequestSchema))
    body: z.infer<typeof resetPasswordRequestSchema>,
  ): Promise<void> {
    return this.auth.resetPassword(body.token, body.password);
  }

  @Post('password/change')
  @HttpCode(HttpStatus.NO_CONTENT)
  changePassword(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(changePasswordRequestSchema))
    body: z.infer<typeof changePasswordRequestSchema>,
  ): Promise<void> {
    return this.auth.changePassword(auth, body.currentPassword, body.newPassword);
  }
}
