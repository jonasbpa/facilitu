import {
  type AiModelsResponse,
  type AiProvider,
  type AiSettings,
  hasRole,
  llmErrorToApiCode,
  type SaveAiCredentialRequest,
  serverErrorCodeSchema,
  type UpdateAiSettingsRequest,
} from '@facilitu/contracts';
import type { Tx } from '@facilitu/db';
import { createLlmClient, LlmError, type LlmClient, openSecret, sealSecret } from '@facilitu/llm';
import { Inject, Injectable } from '@nestjs/common';

import type { AuthContext } from '../auth/auth.context.js';
import { APP_CONFIG } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { ApiException } from '../errors/api.exception.js';
import { InsightsQueue } from '../finance/insights-queue.service.js';
import { scopeOf } from '../finance/serializers.js';
import { PrismaService } from '../prisma/prisma.service.js';

/** Builds a client from a key. A token so tests can answer without any provider. */
export const LLM_CLIENT_FACTORY = Symbol('LLM_CLIENT_FACTORY');
export type LlmClientFactory = (provider: AiProvider, apiKey: string) => LlmClient;
export const defaultLlmClientFactory: LlmClientFactory = (provider, apiKey) =>
  createLlmClient(provider, apiKey);

const KEY_HINT_LENGTH = 4;

export interface ActiveProvider {
  provider: AiProvider;
  model: string;
  client: LlmClient;
}

export function toApiError(error: unknown): unknown {
  return error instanceof LlmError ? new ApiException(llmErrorToApiCode[error.code]) : error;
}

function keyContext(workspaceId: string, provider: AiProvider): string {
  return `${workspaceId}:${provider}`;
}

/** Which provider a household uses and its sealed API keys. Only admins change them. */
@Injectable()
export class AssistantSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly insights: InsightsQueue,
    @Inject(APP_CONFIG) private readonly config: Env,
    @Inject(LLM_CLIENT_FACTORY) private readonly clientFor: LlmClientFactory,
  ) {}

  async get(auth: AuthContext): Promise<AiSettings> {
    const scope = scopeOf(auth);
    const { settings, credentials } = await this.prisma.tenant(scope, async (tx) => ({
      settings: await tx.aiSettings.findUnique({ where: { workspaceId: scope.workspaceId } }),
      credentials: await tx.aiCredential.findMany({
        where: { workspaceId: scope.workspaceId },
        orderBy: { provider: 'asc' },
      }),
    }));
    const active = credentials.find((row) => row.provider === settings?.provider);
    const errorCode = serverErrorCodeSchema.safeParse(settings?.categorizationErrorCode);
    return {
      available: Boolean(this.config.AI_KEY_SECRET),
      provider: active?.provider ?? null,
      model: active?.model ?? null,
      categorizationEnabled: settings?.categorizationEnabled ?? false,
      categorizationErrorCode: errorCode.success ? errorCode.data : null,
      credentials: hasRole(auth.role, 'ADMIN')
        ? credentials.map((row) => ({
            provider: row.provider,
            model: row.model,
            keyHint: row.keyHint,
            updatedAt: row.updatedAt.toISOString(),
          }))
        : [],
    };
  }

  /** Checks the key and the model with the provider, without spending tokens, then seals it. */
  async saveCredential(
    auth: AuthContext,
    provider: AiProvider,
    input: SaveAiCredentialRequest,
  ): Promise<AiSettings> {
    const secret = this.requireSecret();
    const scope = scopeOf(auth);
    const apiKey = input.apiKey ?? (await this.savedKey(auth, provider));
    if (!apiKey) throw new ApiException('AI_NOT_CONFIGURED');

    const models = await this.clientFor(provider, apiKey)
      .listModels()
      .catch((error: unknown) => {
        throw toApiError(error);
      });
    if (!models.includes(input.model)) throw new ApiException('AI_MODEL_UNAVAILABLE');

    const keyFields = input.apiKey
      ? {
          sealedKey: sealSecret(input.apiKey, secret, keyContext(scope.workspaceId, provider)),
          keyHint: input.apiKey.slice(-KEY_HINT_LENGTH),
        }
      : null;
    const inUse = await this.prisma.tenant(scope, async (tx) => {
      if (keyFields) {
        await tx.aiCredential.upsert({
          where: { workspaceId_provider: { workspaceId: scope.workspaceId, provider } },
          create: { workspaceId: scope.workspaceId, provider, model: input.model, ...keyFields },
          update: { model: input.model, ...keyFields },
        });
      } else {
        await tx.aiCredential.update({
          where: { workspaceId_provider: { workspaceId: scope.workspaceId, provider } },
          data: { model: input.model },
        });
      }
      // A new key or model is the usual fix for a failed run: try again now.
      const { count } = await tx.aiSettings.updateMany({
        where: { workspaceId: scope.workspaceId, provider, categorizationEnabled: true },
        data: { categorizationErrorCode: null },
      });
      return count > 0;
    });
    if (inUse) this.insights.categorizeWithLlm(scope.workspaceId);
    return this.get(auth);
  }

  async removeCredential(auth: AuthContext, provider: AiProvider): Promise<AiSettings> {
    const scope = scopeOf(auth);
    await this.prisma.tenant(scope, async (tx) => {
      await tx.aiCredential.deleteMany({ where: { workspaceId: scope.workspaceId, provider } });
      // Removing the key in use turns the AI off; it never moves to another provider by itself.
      await tx.aiSettings.updateMany({
        where: { workspaceId: scope.workspaceId, provider },
        data: { provider: null, categorizationEnabled: false, categorizationErrorCode: null },
      });
    });
    return this.get(auth);
  }

  async update(auth: AuthContext, input: UpdateAiSettingsRequest): Promise<AiSettings> {
    const scope = scopeOf(auth);
    const start = await this.prisma.tenant(scope, async (tx) => {
      const current = await tx.aiSettings.findUnique({ where: { workspaceId: scope.workspaceId } });
      const provider = input.provider === undefined ? (current?.provider ?? null) : input.provider;
      const categorization =
        provider === null
          ? false
          : (input.categorizationEnabled ?? current?.categorizationEnabled ?? false);
      if (provider && !(await this.hasCredential(tx, scope.workspaceId, provider))) {
        throw new ApiException('AI_NOT_CONFIGURED');
      }
      if (input.categorizationEnabled && !provider) throw new ApiException('AI_NOT_CONFIGURED');
      const fields = {
        provider,
        categorizationEnabled: categorization,
        categorizationErrorCode: null,
      };
      await tx.aiSettings.upsert({
        where: { workspaceId: scope.workspaceId },
        create: { workspaceId: scope.workspaceId, ...fields },
        update: fields,
      });
      return categorization && !current?.categorizationEnabled;
    });
    // Turning it on covers what is already uncategorized, without waiting for the next sync.
    if (start) this.insights.categorizeWithLlm(scope.workspaceId);
    return this.get(auth);
  }

  async listModels(auth: AuthContext, provider: AiProvider): Promise<AiModelsResponse> {
    const apiKey = await this.savedKey(auth, provider);
    if (!apiKey) throw new ApiException('AI_NOT_CONFIGURED');
    const models = await this.clientFor(provider, apiKey)
      .listModels()
      .catch((error: unknown) => {
        throw toApiError(error);
      });
    return { models: [...models].sort() };
  }

  /** The household's working client, or AI_NOT_CONFIGURED. */
  async active(auth: AuthContext): Promise<ActiveProvider> {
    const scope = scopeOf(auth);
    const row = await this.prisma.tenant(scope, async (tx) => {
      const settings = await tx.aiSettings.findUnique({
        where: { workspaceId: scope.workspaceId },
      });
      if (!settings?.provider) return null;
      return tx.aiCredential.findUnique({
        where: {
          workspaceId_provider: { workspaceId: scope.workspaceId, provider: settings.provider },
        },
      });
    });
    const secret = this.config.AI_KEY_SECRET;
    if (!row || !secret) throw new ApiException('AI_NOT_CONFIGURED');
    return {
      provider: row.provider,
      model: row.model,
      client: this.clientFor(
        row.provider,
        this.open(row.sealedKey, scope.workspaceId, row.provider),
      ),
    };
  }

  private async savedKey(auth: AuthContext, provider: AiProvider): Promise<string | null> {
    const secret = this.requireSecret();
    const scope = scopeOf(auth);
    const row = await this.prisma.tenant(scope, (tx) =>
      tx.aiCredential.findUnique({
        where: { workspaceId_provider: { workspaceId: scope.workspaceId, provider } },
      }),
    );
    return row && secret ? this.open(row.sealedKey, scope.workspaceId, provider) : null;
  }

  /** A key sealed under a previous secret reads as "no key": it has to be entered again. */
  private open(sealed: string, workspaceId: string, provider: AiProvider): string {
    try {
      return openSecret(sealed, this.requireSecret(), keyContext(workspaceId, provider));
    } catch {
      throw new ApiException('AI_NOT_CONFIGURED');
    }
  }

  private requireSecret(): string {
    const secret = this.config.AI_KEY_SECRET;
    if (!secret) throw new ApiException('AI_NOT_CONFIGURED');
    return secret;
  }

  private async hasCredential(tx: Tx, workspaceId: string, provider: AiProvider): Promise<boolean> {
    const count = await tx.aiCredential.count({ where: { workspaceId, provider } });
    return count > 0;
  }
}
