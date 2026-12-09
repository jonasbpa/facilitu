import {
  BILL_STATUS_HEADER,
  BILL_STATUS_VERSION,
  type CardDetail,
  type CardsOverview,
} from '@facilitu/contracts';
import { Controller, Get, Header, Headers, Param, ParseUUIDPipe } from '@nestjs/common';

import { type AuthContext, CurrentAuth, MinRole } from '../auth/auth.context.js';
import { CardsService } from './cards.service.js';

@Controller('cards')
export class CardsController {
  constructor(private readonly cards: CardsService) {}

  @Get()
  @MinRole('VIEWER')
  @Header('Cache-Control', 'no-store')
  overview(
    @CurrentAuth() auth: AuthContext,
    @Headers(BILL_STATUS_HEADER) version?: string,
  ): Promise<CardsOverview> {
    return this.cards.overview(auth, version === BILL_STATUS_VERSION);
  }

  @Get(':accountId')
  @MinRole('VIEWER')
  @Header('Cache-Control', 'no-store')
  detail(
    @CurrentAuth() auth: AuthContext,
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
    @Headers(BILL_STATUS_HEADER) version?: string,
  ): Promise<CardDetail> {
    return this.cards.detail(auth, accountId, version === BILL_STATUS_VERSION);
  }
}
