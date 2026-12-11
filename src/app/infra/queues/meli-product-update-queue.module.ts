import { Module } from '@nestjs/common';
import { InternalApiKeyGuard } from 'src/app/guards/InternalApiKeyGuard';
import { GetProductsDetailModule } from 'src/app/modules/products/get/GetProductsDetail.Module';
import { MeliProductUpdateQueueController } from './meli-product-update-queue.controller';
import { MeliProductUpdateQueueService } from './meli-product-update-queue.service';
import { MeliProductUpdateWorkerService } from './meli-product-update-worker.service';

@Module({
  imports: [GetProductsDetailModule],
  controllers: [MeliProductUpdateQueueController],
  providers: [
    MeliProductUpdateQueueService,
    MeliProductUpdateWorkerService,
    InternalApiKeyGuard,
  ],
  exports: [MeliProductUpdateQueueService],
})
export class MeliProductUpdateQueueModule {}
