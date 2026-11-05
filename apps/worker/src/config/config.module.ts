import { type DynamicModule, Global, Module } from '@nestjs/common';

import type { Env } from './env.js';

/** Injection token for the validated environment. */
export const WORKER_CONFIG = Symbol('WORKER_CONFIG');

@Global()
@Module({})
export class WorkerConfigModule {
  static forRoot(env: Env): DynamicModule {
    return {
      module: WorkerConfigModule,
      providers: [{ provide: WORKER_CONFIG, useValue: env }],
      exports: [WORKER_CONFIG],
    };
  }
}
