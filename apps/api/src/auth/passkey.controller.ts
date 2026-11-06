import {
  type LoginResponse,
  type Passkey,
  passkeyLoginRequestSchema,
  registerPasskeyRequestSchema,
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
  Res,
} from '@nestjs/common';
import { z } from 'zod';

import { ZodValidationPipe } from '../errors/zod-validation.pipe.js';
import { type AuthContext, Client, type ClientMeta, CurrentAuth, Public } from './auth.context.js';
import type { CookieResponse } from './cookies.js';
import { PasskeyService } from './passkey.service.js';
import { SessionCookies } from './session-cookies.service.js';

const renameSchema = z.object({ name: z.string().trim().min(1).max(60) });

@Controller('auth/passkeys')
export class PasskeyController {
  constructor(
    private readonly passkeys: PasskeyService,
    private readonly cookies: SessionCookies,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@CurrentAuth() auth: AuthContext): Promise<{ passkeys: Passkey[] }> {
    return { passkeys: await this.passkeys.list(auth.userId) };
  }

  @Post('register/options')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async registrationOptions(
    @CurrentAuth() auth: AuthContext,
  ): Promise<{ options: Record<string, unknown> }> {
    return { options: await this.passkeys.registrationOptions(auth) };
  }

  @Post('register')
  @HttpCode(HttpStatus.OK)
  async register(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(registerPasskeyRequestSchema))
    body: z.infer<typeof registerPasskeyRequestSchema>,
  ): Promise<{ passkeys: Passkey[] }> {
    return { passkeys: await this.passkeys.register(auth, body.credential, body.name) };
  }

  @Patch(':id')
  async rename(
    @CurrentAuth() auth: AuthContext,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(renameSchema)) body: z.infer<typeof renameSchema>,
  ): Promise<{ passkeys: Passkey[] }> {
    return { passkeys: await this.passkeys.rename(auth.userId, id, body.name) };
  }

  @Delete(':id')
  async remove(
    @CurrentAuth() auth: AuthContext,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<{ passkeys: Passkey[] }> {
    return { passkeys: await this.passkeys.remove(auth.userId, id) };
  }

  @Public()
  @Post('login/options')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async loginOptions(@Client() client: ClientMeta): Promise<{ options: Record<string, unknown> }> {
    return { options: await this.passkeys.authenticationOptions(client) };
  }

  /** Answered like a login. */
  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async login(
    @Body(new ZodValidationPipe(passkeyLoginRequestSchema))
    body: z.infer<typeof passkeyLoginRequestSchema>,
    @Client() client: ClientMeta,
    @Res({ passthrough: true }) response: CookieResponse,
  ): Promise<LoginResponse> {
    const result = await this.passkeys.authenticate(body.credential, client);
    if ('mfaRequired' in result) return result;
    return this.cookies.setSession(response, result, client);
  }
}
