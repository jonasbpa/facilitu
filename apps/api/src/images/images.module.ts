import { Global, Module } from '@nestjs/common';

import { ImagesController } from './images.controller.js';
import { ImagesService } from './images.service.js';

/** Photo storage, global so the profile and household endpoints can store uploads. */
@Global()
@Module({
  controllers: [ImagesController],
  providers: [ImagesService],
  exports: [ImagesService],
})
export class ImagesModule {}
