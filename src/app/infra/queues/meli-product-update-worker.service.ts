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
import {
  MELI_PRODUCT_UPDATE_SUMMARY_INTERVAL_MS,
  MeliProductUpdateSummary,
} from './meli-product-update-summary';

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
  // Un log por ventana con los contadores, no uno por ítem
  private readonly summary = new MeliProductUpdateSummary();
  private summaryTimer: NodeJS.Timeout | null = null;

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

      // Sin log por ítem exitoso: solo suma al resumen. El detalle de cada
      // job queda en Bull Board (los últimos completados)
      worker.on('completed', (job, result) => {
        this.summary.recordCompleted(
          appKey,
          job.data.batchId,
          Object.keys(result?.applied ?? {}).length > 0,
        );
      });

      // Los fallos sí, uno por uno: son pocos y son los que hay que mirar
      worker.on('failed', (job, error) => {
        // Las pausas por 429 no pasan por acá: no son fallos
        const final = !job || job.attemptsMade >= (job.opts.attempts ?? 1);
        this.summary.recordFailed(appKey, job?.data.batchId, final);
        this.logger.error(`Failed to update Meli item ${job?.data.itemId}`, {
          itemId: job?.data.itemId,
          jobId: job?.id,
          batchId: job?.data.batchId,
          appKey,
          attemptsMade: job?.attemptsMade,
          final,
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

    this.summaryTimer = setInterval(
      () => this.logSummary(),
      MELI_PRODUCT_UPDATE_SUMMARY_INTERVAL_MS,
    );
    this.summaryTimer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.summaryTimer) clearInterval(this.summaryTimer);
    await Promise.all(this.workers.map((worker) => worker.close()));
    // Lo que quedó de la última ventana
    this.logSummary();
  }

  private logSummary(): void {
    const summary = this.summary.flush();
    if (!summary) return;
    this.logger.log('Meli product updates summary', summary);
  }
}
