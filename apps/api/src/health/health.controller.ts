import type { HealthResponse, ReadinessResponse } from '@facilitoo/contracts';
import { Controller, Get, Header, HttpStatus, Res } from '@nestjs/common';

import { Public } from '../auth/auth.context.js';
import { HealthService } from './health.service.js';

/** The part of the Express response used here, so the controller does not need Express types. */
interface StatusResponse {
  status(code: number): unknown;
}

@Public()
@Controller('health')
export class HealthController {
  constructor(private readonly health: HealthService) {}

  /** Liveness: the process is up. Never touches a dependency, so it cannot cascade failures. */
  @Get()
  @Header('Cache-Control', 'no-store')
  liveness(): HealthResponse {
    return this.health.liveness();
  }

  /** Readiness: PostgreSQL and Redis answer. 503 with the same body when one does not. */
  @Get('ready')
  @Header('Cache-Control', 'no-store')
  async readiness(
    @Res({ passthrough: true }) response: StatusResponse,
  ): Promise<ReadinessResponse> {
    const report = await this.health.readiness();
    if (report.status !== 'ready') {
      response.status(HttpStatus.SERVICE_UNAVAILABLE);
    }
    return report;
  }
}
