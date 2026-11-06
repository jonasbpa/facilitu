import {
  type Account,
  type Connection,
  createAccountRequestSchema,
  createConnectionRequestSchema,
  updateAccountRequestSchema,
} from '@facilitoo/contracts';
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
} from '@nestjs/common';
import type { z } from 'zod';

import { type AuthContext, CurrentAuth, MinRole } from '../auth/auth.context.js';
import { ZodValidationPipe } from '../errors/zod-validation.pipe.js';
import { AccountsService } from './accounts.service.js';

const uuid = new ParseUUIDPipe();

@Controller('connections')
export class ConnectionsController {
  constructor(private readonly accounts: AccountsService) {}

  @Get()
  @MinRole('VIEWER')
  @Header('Cache-Control', 'no-store')
  list(@CurrentAuth() auth: AuthContext): Promise<Connection[]> {
    return this.accounts.listConnections(auth);
  }

  @Post()
  @MinRole('MEMBER')
  create(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(createConnectionRequestSchema))
    body: z.infer<typeof createConnectionRequestSchema>,
  ): Promise<Connection> {
    return this.accounts.createConnection(auth, body.itemId);
  }

  @Post(':id/sync')
  @MinRole('MEMBER')
  @HttpCode(HttpStatus.ACCEPTED)
  sync(@CurrentAuth() auth: AuthContext, @Param('id', uuid) id: string): Promise<void> {
    return this.accounts.syncNow(auth, id);
  }

  @Delete(':id')
  @MinRole('MEMBER')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@CurrentAuth() auth: AuthContext, @Param('id', uuid) id: string): Promise<void> {
    return this.accounts.deleteConnection(auth, id);
  }
}

@Controller('accounts')
export class AccountsController {
  constructor(private readonly accounts: AccountsService) {}

  @Get()
  @MinRole('VIEWER')
  @Header('Cache-Control', 'no-store')
  list(@CurrentAuth() auth: AuthContext): Promise<Account[]> {
    return this.accounts.listAccounts(auth);
  }

  @Post()
  @MinRole('MEMBER')
  create(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(createAccountRequestSchema))
    body: z.infer<typeof createAccountRequestSchema>,
  ): Promise<Account> {
    return this.accounts.createAccount(auth, body);
  }

  @Patch(':id')
  @MinRole('MEMBER')
  update(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid) id: string,
    @Body(new ZodValidationPipe(updateAccountRequestSchema))
    body: z.infer<typeof updateAccountRequestSchema>,
  ): Promise<Account> {
    return this.accounts.updateAccount(auth, id, body);
  }

  @Delete(':id')
  @MinRole('MEMBER')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@CurrentAuth() auth: AuthContext, @Param('id', uuid) id: string): Promise<void> {
    return this.accounts.deleteAccount(auth, id);
  }
}
