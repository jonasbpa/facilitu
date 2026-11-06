import {
  type CreateInviteResponse,
  createInviteRequestSchema,
  createWorkspaceRequestSchema,
  type InvitePreview,
  linkTokenSchema,
  MAX_IMAGE_BYTES,
  type MeResponse,
  updateMemberRequestSchema,
  updateWorkspaceRequestSchema,
  type WorkspaceDetail,
  type WorkspaceSummary,
  type WorkspacePhotoSlot,
  workspacePhotoSlots,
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
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { z } from 'zod';

import { type AuthContext, CurrentAuth, MinRole, Public } from '../auth/auth.context.js';
import type { CookieResponse } from '../auth/cookies.js';
import { SessionCookies } from '../auth/session-cookies.service.js';
import { ZodValidationPipe } from '../errors/zod-validation.pipe.js';
import type { UploadedImage } from '../images/images.service.js';
import { requireImage } from '../images/upload.js';
import { requireWorkspace, WorkspaceService } from './workspace.service.js';

/** The session's active workspace: details, members and invites. */
@Controller('workspace')
export class WorkspaceController {
  constructor(private readonly workspaces: WorkspaceService) {}

  @Get()
  @MinRole('VIEWER')
  @Header('Cache-Control', 'no-store')
  detail(@CurrentAuth() auth: AuthContext): Promise<WorkspaceDetail> {
    return this.workspaces.detail(requireWorkspace(auth));
  }

  @Patch()
  @MinRole('ADMIN')
  rename(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(updateWorkspaceRequestSchema))
    body: z.infer<typeof updateWorkspaceRequestSchema>,
  ): Promise<WorkspaceDetail> {
    return this.workspaces.rename(requireWorkspace(auth), body.name);
  }

  /** multipart/form-data: `file`, a photo up to MAX_IMAGE_BYTES. */
  @Post('photos/:slot')
  @MinRole('ADMIN')
  @HttpCode(HttpStatus.OK)
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_IMAGE_BYTES, files: 1, fields: 0 } }),
  )
  uploadPhoto(
    @CurrentAuth() auth: AuthContext,
    @Param('slot', new ZodValidationPipe(z.enum(workspacePhotoSlots))) slot: WorkspacePhotoSlot,
    @UploadedFile() file: UploadedImage | undefined,
  ): Promise<WorkspaceDetail> {
    return this.workspaces.setPhoto(requireWorkspace(auth), slot, requireImage(file));
  }

  @Delete('photos/:slot')
  @MinRole('ADMIN')
  removePhoto(
    @CurrentAuth() auth: AuthContext,
    @Param('slot', new ZodValidationPipe(z.enum(workspacePhotoSlots))) slot: WorkspacePhotoSlot,
  ): Promise<WorkspaceDetail> {
    return this.workspaces.setPhoto(requireWorkspace(auth), slot, null);
  }

  @Patch('members/:userId')
  @MinRole('ADMIN')
  @HttpCode(HttpStatus.NO_CONTENT)
  updateMember(
    @CurrentAuth() auth: AuthContext,
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Body(new ZodValidationPipe(updateMemberRequestSchema))
    body: z.infer<typeof updateMemberRequestSchema>,
  ): Promise<void> {
    return this.workspaces.updateMemberRole(requireWorkspace(auth), userId, body.role);
  }

  /** Admins remove others; anyone can remove themselves (leave). */
  @Delete('members/:userId')
  @MinRole('VIEWER')
  @HttpCode(HttpStatus.NO_CONTENT)
  removeMember(
    @CurrentAuth() auth: AuthContext,
    @Param('userId', new ParseUUIDPipe()) userId: string,
  ): Promise<void> {
    return this.workspaces.removeMember(requireWorkspace(auth), userId);
  }

  @Post('invites')
  @MinRole('ADMIN')
  createInvite(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(createInviteRequestSchema))
    body: z.infer<typeof createInviteRequestSchema>,
  ): Promise<CreateInviteResponse> {
    return this.workspaces.createInvite(requireWorkspace(auth), body.email, body.role);
  }

  @Delete('invites/:id')
  @MinRole('ADMIN')
  @HttpCode(HttpStatus.NO_CONTENT)
  revokeInvite(
    @CurrentAuth() auth: AuthContext,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    return this.workspaces.revokeInvite(requireWorkspace(auth), id);
  }
}

@Controller('workspaces')
export class WorkspacesController {
  constructor(private readonly workspaces: WorkspaceService) {}

  @Post()
  create(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(createWorkspaceRequestSchema))
    body: z.infer<typeof createWorkspaceRequestSchema>,
  ): Promise<WorkspaceSummary> {
    return this.workspaces.create(auth, body.name);
  }
}

/** Invite links: a public preview, and acceptance by the signed-in invitee. */
@Controller('invites')
export class InvitesController {
  constructor(
    private readonly workspaces: WorkspaceService,
    private readonly cookies: SessionCookies,
  ) {}

  @Public()
  @Get(':token')
  @Header('Cache-Control', 'no-store')
  preview(
    @Param('token', new ZodValidationPipe(linkTokenSchema)) token: string,
  ): Promise<InvitePreview> {
    return this.workspaces.previewInvite(token);
  }

  @Post(':token/accept')
  @HttpCode(HttpStatus.OK)
  async accept(
    @CurrentAuth() auth: AuthContext,
    @Param('token', new ZodValidationPipe(linkTokenSchema)) token: string,
    @Res({ passthrough: true }) response: CookieResponse,
  ): Promise<MeResponse> {
    const { me, access } = await this.workspaces.acceptInvite(auth, token);
    this.cookies.setAccess(response, access);
    return me;
  }
}
