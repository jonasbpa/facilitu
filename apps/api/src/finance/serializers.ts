import type {
  Account,
  Category,
  CategoryRule,
  Connection,
  ImportBatch,
  Transaction,
} from '@facilitu/contracts';
import { centsFromDb, nullableCentsFromDb, type Prisma, type TenantScope } from '@facilitu/db';
import { toDateOnly } from '@facilitu/domain';

import type { AuthContext } from '../auth/auth.context.js';
import { ApiException } from '../errors/api.exception.js';

/** Tenant scope of the caller: their active workspace, seen as them (private accounts apply). */
export function scopeOf(auth: AuthContext): TenantScope & { workspaceId: string; userId: string } {
  if (!auth.workspaceId) throw new ApiException('NO_WORKSPACE');
  return { workspaceId: auth.workspaceId, userId: auth.userId };
}

const iso = (date: Date | null) => (date ? date.toISOString() : null);

export type ConnectionRow = Prisma.ConnectionGetPayload<{
  include: { owner: { select: { name: true } }; _count: { select: { accounts: true } } };
}>;

export function toConnection(row: ConnectionRow): Connection {
  return {
    id: row.id,
    provider: row.provider,
    institutionName: row.institutionName,
    institutionImageUrl: row.institutionImageUrl,
    status: row.status,
    statusDetail: row.statusDetail,
    consentExpiresAt: iso(row.consentExpiresAt),
    lastSyncAt: iso(row.lastSyncAt),
    ownerId: row.ownerId,
    ownerName: row.owner.name,
    accountCount: row._count.accounts,
    createdAt: row.createdAt.toISOString(),
  };
}

export const connectionInclude = {
  owner: { select: { name: true } },
  _count: { select: { accounts: true } },
} as const;

export const accountInclude = { owner: { select: { name: true } } } as const;

export type AccountRow = Prisma.AccountGetPayload<{
  include: { owner: { select: { name: true } } };
}>;

export function toAccount(row: AccountRow): Account {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    source: row.source,
    institutionName: row.institutionName,
    number: row.number,
    balanceCents: centsFromDb(row.balanceCents),
    balanceUpdatedAt: iso(row.balanceUpdatedAt),
    creditLimitCents: nullableCentsFromDb(row.creditLimitCents),
    availableCreditCents: nullableCentsFromDb(row.availableCreditCents),
    closingDay: row.closingDay,
    dueDay: row.dueDay,
    visibility: row.visibility,
    ownerId: row.ownerId,
    ownerName: row.owner.name,
    connectionId: row.connectionId,
    archived: row.archivedAt !== null,
  };
}

export function toCategory(row: Prisma.CategoryGetPayload<object>): Category {
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    parentId: row.parentId,
    kind: row.kind,
    archived: row.archivedAt !== null,
  };
}

export function toCategoryRule(row: Prisma.CategoryRuleGetPayload<object>): CategoryRule {
  return {
    id: row.id,
    categoryId: row.categoryId,
    matchText: row.matchText,
    accountId: row.accountId,
    priority: row.priority,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toTransaction(row: Prisma.TransactionGetPayload<object>): Transaction {
  return {
    id: row.id,
    accountId: row.accountId,
    source: row.source,
    date: toDateOnly(row.date),
    amountCents: centsFromDb(row.amountCents),
    status: row.status,
    description: row.description,
    descriptionRaw: row.descriptionRaw,
    merchantName: row.merchantName,
    categoryId: row.categoryId,
    categorySource: row.categorySource,
    notes: row.notes,
    tags: row.tags,
    ignored: row.ignored,
    taxDeductible: row.taxDeductible,
    spentById: row.spentById,
    transferPairId: row.transferPairId,
    parentId: row.parentId,
    isSplit: row.isSplit,
    installmentNumber: row.installmentNumber,
    totalInstallments: row.totalInstallments,
  };
}

export function toImportBatch(row: Prisma.ImportBatchGetPayload<object>): ImportBatch {
  return {
    id: row.id,
    accountId: row.accountId,
    fileName: row.fileName,
    format: row.format,
    totalRows: row.totalRows,
    importedRows: row.importedRows,
    duplicateRows: row.duplicateRows,
    createdAt: row.createdAt.toISOString(),
  };
}
