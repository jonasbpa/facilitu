import {
  type AiAction,
  type AiConversation,
  type AiConversationDetail,
  type AiModelsResponse,
  type AiProvider,
  aiProviderSchema,
  type AiSettings,
  type AiStreamEvent,
  type SaveAiCredentialRequest,
  saveAiCredentialRequestSchema,
  type SendAiMessageRequest,
  sendAiMessageRequestSchema,
  type UpdateAiSettingsRequest,
  updateAiSettingsRequestSchema,
  type ConfirmAiActionRequest,
  confirmAiActionRequestSchema,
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
  Put,
  Res,
} from '@nestjs/common';

import { type AuthContext, CurrentAuth, MinRole } from '../auth/auth.context.js';
import { ZodValidationPipe } from '../errors/zod-validation.pipe.js';
import { AssistantActionsService } from './assistant-actions.service.js';
import { AssistantSettingsService } from './assistant-settings.service.js';
import { AssistantService } from './assistant.service.js';

/** Keeps idle proxies from closing the stream while the model thinks. */
const HEARTBEAT_MS = 15_000;

interface StreamResponse {
  status(code: number): StreamResponse;
  setHeader(name: string, value: string): unknown;
  flushHeaders(): void;
  write(chunk: string): boolean;
  end(): void;
  on(event: 'close', listener: () => void): unknown;
}

const providerPipe = new ZodValidationPipe(aiProviderSchema);

@Controller('assistant')
export class AssistantController {
  constructor(
    private readonly assistant: AssistantService,
    private readonly settings: AssistantSettingsService,
    private readonly actions: AssistantActionsService,
  ) {}

  @Get('settings')
  @MinRole('VIEWER')
  @Header('Cache-Control', 'no-store')
  getSettings(@CurrentAuth() auth: AuthContext): Promise<AiSettings> {
    return this.settings.get(auth);
  }

  @Patch('settings')
  @MinRole('ADMIN')
  updateSettings(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(updateAiSettingsRequestSchema)) body: UpdateAiSettingsRequest,
  ): Promise<AiSettings> {
    return this.settings.update(auth, body);
  }

  @Put('credentials/:provider')
  @MinRole('ADMIN')
  saveCredential(
    @CurrentAuth() auth: AuthContext,
    @Param('provider', providerPipe) provider: AiProvider,
    @Body(new ZodValidationPipe(saveAiCredentialRequestSchema)) body: SaveAiCredentialRequest,
  ): Promise<AiSettings> {
    return this.settings.saveCredential(auth, provider, body);
  }

  @Delete('credentials/:provider')
  @MinRole('ADMIN')
  removeCredential(
    @CurrentAuth() auth: AuthContext,
    @Param('provider', providerPipe) provider: AiProvider,
  ): Promise<AiSettings> {
    return this.settings.removeCredential(auth, provider);
  }

  @Get('credentials/:provider/models')
  @MinRole('ADMIN')
  @Header('Cache-Control', 'no-store')
  listModels(
    @CurrentAuth() auth: AuthContext,
    @Param('provider', providerPipe) provider: AiProvider,
  ): Promise<AiModelsResponse> {
    return this.settings.listModels(auth, provider);
  }

  @Get('conversations')
  @MinRole('MEMBER')
  @Header('Cache-Control', 'no-store')
  conversations(@CurrentAuth() auth: AuthContext): Promise<AiConversation[]> {
    return this.assistant.conversations(auth);
  }

  @Get('conversations/:id')
  @MinRole('MEMBER')
  @Header('Cache-Control', 'no-store')
  conversation(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<AiConversationDetail> {
    return this.assistant.conversation(auth, id);
  }

  @Delete('conversations/:id')
  @MinRole('MEMBER')
  @HttpCode(HttpStatus.NO_CONTENT)
  removeConversation(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    return this.assistant.removeConversation(auth, id);
  }

  /**
   * Applies a change the assistant proposed, as the member who asked it (only they can). The
   * result carries the new status; a change that could not be applied comes back FAILED.
   */
  @Post('actions/:id/confirm')
  @MinRole('MEMBER')
  @HttpCode(HttpStatus.OK)
  confirmAction(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(confirmAiActionRequestSchema)) body: ConfirmAiActionRequest,
  ): Promise<AiAction> {
    return this.actions.confirm(auth, id, body);
  }

  @Post('actions/:id/discard')
  @MinRole('MEMBER')
  @HttpCode(HttpStatus.OK)
  discardAction(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<AiAction> {
    return this.actions.discard(auth, id);
  }

  /** Puts back what an applied change replaced, within a week and while nothing changed since. */
  @Post('actions/:id/undo')
  @MinRole('MEMBER')
  @HttpCode(HttpStatus.OK)
  undoAction(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<AiAction> {
    return this.actions.undo(auth, id);
  }

  /**
   * Asks a question; the answer streams as server-sent events (`aiStreamEventSchema`). Viewers read
   * but do not spend the household's tokens. Refusals before the stream are normal JSON errors.
   */
  @Post('messages')
  @MinRole('MEMBER')
  async send(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(sendAiMessageRequestSchema)) body: SendAiMessageRequest,
    @Res() response: StreamResponse,
  ): Promise<void> {
    const prepared = await this.assistant.prepare(auth, body);

    response.status(HttpStatus.OK);
    response.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    response.setHeader('Cache-Control', 'no-store');
    // nginx would otherwise hold the whole answer back until it ends.
    response.setHeader('X-Accel-Buffering', 'no');
    response.flushHeaders();

    const abort = new AbortController();
    response.on('close', () => {
      abort.abort();
    });
    const heartbeat = setInterval(() => {
      response.write(': ping\n\n');
    }, HEARTBEAT_MS);
    const emit = (event: AiStreamEvent) => {
      if (!abort.signal.aborted) response.write(`data: ${JSON.stringify(event)}\n\n`);
    };
    try {
      await this.assistant.run(prepared, emit, abort.signal);
    } catch {
      // Headers are gone: all that is left is to say it failed inside the stream.
      emit({ type: 'error', code: 'INTERNAL_ERROR' });
    } finally {
      clearInterval(heartbeat);
      response.end();
    }
  }
}
