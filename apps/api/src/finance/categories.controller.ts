import {
  type Category,
  type CategoryRule,
  createCategoryRequestSchema,
  createCategoryRuleRequestSchema,
  updateCategoryRequestSchema,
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
import { CategoriesService } from './categories.service.js';

const uuid = new ParseUUIDPipe();

@Controller('categories')
export class CategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  @Get()
  @MinRole('VIEWER')
  @Header('Cache-Control', 'no-store')
  list(@CurrentAuth() auth: AuthContext): Promise<Category[]> {
    return this.categories.list(auth);
  }

  @Post()
  @MinRole('MEMBER')
  create(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(createCategoryRequestSchema))
    body: z.infer<typeof createCategoryRequestSchema>,
  ): Promise<Category> {
    return this.categories.create(auth, body);
  }

  @Patch(':id')
  @MinRole('MEMBER')
  update(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid) id: string,
    @Body(new ZodValidationPipe(updateCategoryRequestSchema))
    body: z.infer<typeof updateCategoryRequestSchema>,
  ): Promise<Category> {
    return this.categories.update(auth, id, body);
  }
}

@Controller('category-rules')
export class CategoryRulesController {
  constructor(private readonly categories: CategoriesService) {}

  @Get()
  @MinRole('VIEWER')
  @Header('Cache-Control', 'no-store')
  list(@CurrentAuth() auth: AuthContext): Promise<CategoryRule[]> {
    return this.categories.listRules(auth);
  }

  @Post()
  @MinRole('MEMBER')
  create(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(createCategoryRuleRequestSchema))
    body: z.infer<typeof createCategoryRuleRequestSchema>,
  ): Promise<{ rule: CategoryRule; updatedTransactions: number }> {
    return this.categories.createRule(auth, body);
  }

  @Delete(':id')
  @MinRole('MEMBER')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@CurrentAuth() auth: AuthContext, @Param('id', uuid) id: string): Promise<void> {
    return this.categories.deleteRule(auth, id);
  }
}
