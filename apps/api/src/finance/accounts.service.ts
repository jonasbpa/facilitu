import type {
  Account,
  Connection,
  CreateAccountRequest,
  UpdateAccountRequest,
} from '@facilitu/contracts';
import { hasRole } from '@facilitu/contracts';
import { centsToDb, changeAccountKeepingPairs } from '@facilitu/db';
import { todayIn } from '@facilitu/domain';
import { Injectable } from '@nestjs/common';

import type { AuthContext } from '../auth/auth.context.js';
import { RateLimiterService } from '../auth/rate-limiter.service.js';
import { isUniqueViolation } from '../auth/auth.service.js';
import { ApiException } from '../errors/api.exception.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import { connectionInclude, scopeOf, toAccount, toConnection } from './serializers.js';
import { SyncQueue } from './sync-queue.service.js';

const ownerName = { owner: { select: { name: true } } } as const;

/** Connections (bank logins) and accounts, always through RLS (ADR 0004). */
@Injectable()
export class AccountsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: SyncQueue,
    private readonly limiter: RateLimiterService,
    private readonly realtime: RealtimeService,
  ) {}

  // --- Connections -----------------------------------------------------------------------------

  async listConnections(auth: AuthContext): Promise<Connection[]> {
    const scope = scopeOf(auth);
    const rows = await this.prisma.tenant(scope, (tx) =>
      tx.connection.findMany({
        where: { workspaceId: scope.workspaceId, status: { not: 'DELETED' } },
        include: connectionInclude,
        orderBy: { createdAt: 'asc' },
      }),
    );
    return rows.map(toConnection);
  }

  /**
   * Registers a MeuPluggy item by id and queues its first sync, which reads 12 months of
   * history once. The caller owns the connection and the accounts it brings.
   */
  async createConnection(auth: AuthContext, itemId: string): Promise<Connection> {
    const scope = scopeOf(auth);
    let row;
    try {
      row = await this.prisma.tenant(scope, (tx) =>
        tx.connection.create({
          data: { workspaceId: scope.workspaceId, ownerId: auth.userId, externalId: itemId },
          include: connectionInclude,
        }),
      );
    } catch (error) {
      // The item may belong to another household: the answer is the same, nothing leaks.
      if (isUniqueViolation(error)) throw new ApiException('CONNECTION_EXISTS');
      throw error;
    }
    await this.queue.syncConnection(row.id, 'INITIAL');
    return toConnection(row);
  }

  /**
   * Reads the connection back from Pluggy now. MeuPluggy itself refreshes the bank once a day;
   * this only fetches what Pluggy already has, at most every 10 minutes per connection.
   */
  async syncNow(auth: AuthContext, connectionId: string): Promise<void> {
    const connection = await this.ownedConnection(auth, connectionId);
    await this.limiter.consume(`sync:connection:${connection.id}`, 1, 600);
    await this.queue.syncConnection(connection.id, 'MANUAL');
  }

  /** Removes the connection with its accounts and their transactions. */
  async deleteConnection(auth: AuthContext, connectionId: string): Promise<void> {
    const connection = await this.ownedConnection(auth, connectionId);
    await this.prisma.tenant(scopeOf(auth), (tx) =>
      tx.connection.delete({ where: { id: connection.id } }),
    );
    this.realtime.emit(scopeOf(auth).workspaceId, 'transactions:changed', { reason: 'edit' });
  }

  /** The connection, if the caller owns it or administers the household. */
  private async ownedConnection(auth: AuthContext, connectionId: string) {
    const scope = scopeOf(auth);
    const connection = await this.prisma.tenant(scope, (tx) =>
      tx.connection.findFirst({ where: { id: connectionId, workspaceId: scope.workspaceId } }),
    );
    if (!connection || connection.status === 'DELETED') throw new ApiException('NOT_FOUND');
    if (connection.ownerId !== auth.userId && !hasRole(auth.role, 'ADMIN')) {
      throw new ApiException('FORBIDDEN');
    }
    return connection;
  }

  // --- Accounts --------------------------------------------------------------------------------

  async listAccounts(auth: AuthContext): Promise<Account[]> {
    const scope = scopeOf(auth);
    const rows = await this.prisma.tenant(scope, (tx) =>
      tx.account.findMany({
        where: { workspaceId: scope.workspaceId },
        include: ownerName,
        orderBy: [
          { archivedAt: { sort: 'asc', nulls: 'first' } },
          { type: 'asc' },
          { name: 'asc' },
        ],
      }),
    );
    return rows.map(toAccount);
  }

  /** An account without a bank connection (cash, or a bank filled through file imports). */
  async createAccount(auth: AuthContext, input: CreateAccountRequest): Promise<Account> {
    const scope = scopeOf(auth);
    const row = await this.prisma.tenant(scope, (tx) =>
      tx.account.create({
        data: {
          workspaceId: scope.workspaceId,
          ownerId: auth.userId,
          source: 'MANUAL',
          type: input.type,
          name: input.name,
          balanceCents: centsToDb(input.balanceCents ?? 0),
          balanceUpdatedAt: new Date(),
          visibility: input.visibility ?? 'SHARED',
          closingDay: input.closingDay ?? null,
          dueDay: input.dueDay ?? null,
        },
        include: ownerName,
      }),
    );
    return toAccount(row);
  }

  async updateAccount(
    auth: AuthContext,
    accountId: string,
    input: UpdateAccountRequest,
  ): Promise<Account> {
    const scope = scopeOf(auth);
    const row = await this.prisma.tenant(scope, async (tx) => {
      const account = await tx.account.findFirst({
        where: { id: accountId, workspaceId: scope.workspaceId },
      });
      if (!account) throw new ApiException('NOT_FOUND');
      // Making an account private (or shared again) is the owner's decision alone.
      if (
        input.visibility &&
        input.visibility !== account.visibility &&
        account.ownerId !== auth.userId
      ) {
        throw new ApiException('FORBIDDEN');
      }
      if (input.balanceCents !== undefined && account.source === 'PROVIDER') {
        throw new ApiException('NOT_EDITABLE');
      }
      const update = () =>
        tx.account.update({
          where: { id: account.id },
          data: {
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.visibility !== undefined ? { visibility: input.visibility } : {}),
            ...(input.closingDay !== undefined ? { closingDay: input.closingDay } : {}),
            ...(input.dueDay !== undefined ? { dueDay: input.dueDay } : {}),
            ...(input.archived !== undefined
              ? { archivedAt: input.archived ? new Date() : null }
              : {}),
            ...(input.balanceCents !== undefined
              ? { balanceCents: centsToDb(input.balanceCents), balanceUpdatedAt: new Date() }
              : {}),
          },
          include: ownerName,
        });
      // The name says which bank's bill payment text counts on the account: a rename takes the
      // transfer-pair lock and releases the card payment pairs it stops counting.
      return input.name !== undefined && input.name !== account.name
        ? changeAccountKeepingPairs(tx, scope.workspaceId, account.id, todayIn(), update)
        : update();
    });
    this.realtime.emit(scope.workspaceId, 'transactions:changed', { reason: 'edit' });
    return toAccount(row);
  }

  /** Manual accounts only; provider accounts go away with their connection. */
  async deleteAccount(auth: AuthContext, accountId: string): Promise<void> {
    const scope = scopeOf(auth);
    await this.prisma.tenant(scope, async (tx) => {
      const account = await tx.account.findFirst({
        where: { id: accountId, workspaceId: scope.workspaceId },
      });
      if (!account) throw new ApiException('NOT_FOUND');
      if (account.source === 'PROVIDER') throw new ApiException('NOT_EDITABLE');
      if (account.ownerId !== auth.userId && !hasRole(auth.role, 'ADMIN')) {
        throw new ApiException('FORBIDDEN');
      }
      await tx.account.delete({ where: { id: account.id } });
    });
    this.realtime.emit(scope.workspaceId, 'transactions:changed', { reason: 'edit' });
  }
}
