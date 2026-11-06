import type { CardDetail, CardsOverview } from '@facilitu/contracts';
import { Controller, Get, Header, Param, ParseUUIDPipe } from '@nestjs/common';

import { type AuthContext, CurrentAuth, MinRole } from '../auth/auth.context.js';
import { CardsService } from './cards.service.js';

@Controller('cards')
export class CardsController {
  constructor(private readonly cards: CardsService) {}

  @Get()
  @MinRole('VIEWER')
  @Header('Cache-Control', 'no-store')
  overview(@CurrentAuth() auth: AuthContext): Promise<CardsOverview> {
    return this.cards.overview(auth);
  }

  @Get(':accountId')
  @MinRole('VIEWER')
  @Header('Cache-Control', 'no-store')
  detail(
    @CurrentAuth() auth: AuthContext,
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
  ): Promise<CardDetail> {
    return this.cards.detail(auth, accountId);
  }
}
