import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Worker } from 'bullmq';
import { GetMeliProductDetailService } from 'src/app/services/products/get/GetMeliProductDetailService';
import { createRedisConnection } from './redis-connection';
import {
  MELI_PRODUCT_UPDATE_APP_KEYS,
  meliProductUpdateQueueName,
  UpdateMeliProductJobData,
  UpdateMeliProductJobResult,
} from './meli-product-update.queue';
import { MeliProductUpdateProcessor } from './meli-product-update.processor';
import { MeliProductUpdateQueueService } from './meli-product-update-queue.service';

const readPositiveInt = (name: string, defaultValue: number): number => {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value > 0 ? value : defaultValue;
};

@Injectable()
export class MeliProductUpdateWorkerService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(MeliProductUpdateWorkerService.name);
  private readonly workers: Worker<
    UpdateMeliProductJobData,
    UpdateMeliProductJobResult
  >[] = [];

  constructor(
    private readonly productDetailService: GetMeliProductDetailService,
    private readonly queueService: MeliProductUpdateQueueService,
  ) {}

  onModuleInit(): void {
    const processor = new MeliProductUpdateProcessor(
      this.queueService.getState(),
      this.productDetailService,
    );
    const concurrency = readPositiveInt('MELI_PRODUCT_UPDATE_CONCURRENCY', 5);
    // Límite por appKey, global entre réplicas: BullMQ lo lleva en Redis
    const limiter = {
      max: readPositiveInt('MELI_PRODUCT_UPDATE_RATE_LIMIT_MAX', 10),
      duration: readPositiveInt(
        'MELI_PRODUCT_UPDATE_RATE_LIMIT_DURATION_MS',
        1000,
      ),
    };

    for (const appKey of MELI_PRODUCT_UPDATE_APP_KEYS) {
      const worker = new Worker<
        UpdateMeliProductJobData,
        UpdateMeliProductJobResult
      >(
        meliProductUpdateQueueName(appKey),
        async (job) =>
          processor.process({
            job,
            rateLimit: async (delayMs) => {
              this.logger.warn(
                `Mercado Libre rate limit: pausing ${appKey} updates for ${delayMs} ms`,
                { appKey, itemId: job.data.itemId, delayMs },
              );
              await worker.rateLimit(delayMs);
            },
          }),
        {
          connection: createRedisConnection(),
          concurrency,
          limiter,
        },
      );

      worker.on('completed', (job, result) => {
        this.logger.log(`Updated Meli item ${job.data.itemId}`, {
          jobId: job.id,
          batchId: job.data.batchId,
          appKey,
          applied: result.applied,
        });
      });

      worker.on('failed', (job, error) => {
        // Las pausas por 429 no pasan por acá: no son fallos
        this.logger.error(`Failed to update Meli item ${job?.data.itemId}`, {
          jobId: job?.id,
          batchId: job?.data.batchId,
          appKey,
          attemptsMade: job?.attemptsMade,
          message: error.message,
        });
      });

      worker.on('error', (error) => {
        this.logger.error(`Meli product update worker error (${appKey})`, {
          message: error.message,
        });
      });

      this.workers.push(worker);
    }
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.all(this.workers.map((worker) => worker.close()));
  }
}
