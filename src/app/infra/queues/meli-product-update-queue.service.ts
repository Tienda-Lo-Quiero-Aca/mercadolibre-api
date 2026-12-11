import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { JobsOptions, Queue } from 'bullmq';
import { randomUUID } from 'node:crypto';
import { createRedisConnection } from './redis-connection';
import {
  MELI_PRODUCT_UPDATE_APP_KEYS,
  meliProductUpdateQueueName,
  MeliProductChanges,
  MeliProductUpdateAppKey,
  UpdateMeliProductJobData,
} from './meli-product-update.queue';
import {
  IMeliProductUpdateState,
  MeliProductUpdateRedis,
  RedisMeliProductUpdateState,
} from './meli-product-update-state';
import { ParsedBulkUpdate } from './meli-product-update-request';

export interface EnqueueUpdateMeliProductsResult {
  batchId: string;
  queued: number;
  appKey: MeliProductUpdateAppKey;
  jobs: {
    itemId: string;
    jobId: string;
    changes: MeliProductChanges;
  }[];
}

@Injectable()
export class MeliProductUpdateQueueService implements OnModuleDestroy {
  private readonly queues = new Map<
    MeliProductUpdateAppKey,
    Queue<UpdateMeliProductJobData>
  >(
    MELI_PRODUCT_UPDATE_APP_KEYS.map((appKey) => [
      appKey,
      new Queue<UpdateMeliProductJobData>(meliProductUpdateQueueName(appKey), {
        connection: createRedisConnection(),
        defaultJobOptions: MeliProductUpdateQueueService.defaultJobOptions(),
      }),
    ]),
  );

  private readonly state: IMeliProductUpdateState =
    new RedisMeliProductUpdateState(
      // Cualquier cola sirve: todas usan el mismo Redis
      () =>
        this.getQueue('default')
          .client as unknown as Promise<MeliProductUpdateRedis>,
    );

  async enqueueBulkUpdate(
    request: ParsedBulkUpdate,
  ): Promise<EnqueueUpdateMeliProductsResult> {
    const { appKey, items } = request;
    const batchId = randomUUID();

    // Primero el valor y después el job: un job del ítem que ya esté en la
    // cola lee el valor nuevo al procesarse
    await Promise.all(
      items.map((item) =>
        this.state.setPending(appKey, item.itemId, item.changes),
      ),
    );

    const jobs = await this.getQueue(appKey).addBulk(
      items.map((item) => ({
        name: 'update-meli-product',
        data: { itemId: item.itemId, appKey, batchId },
        opts: {
          jobId: `${batchId}-${item.itemId}`,
          // Un job por ítem: si ya hay uno esperando no se crea otro (ese
          // leerá el valor nuevo); si hay uno corriendo, BullMQ crea uno
          // solo para cuando termine. Nunca corren dos del mismo ítem a la vez
          deduplication: { id: item.itemId, keepLastIfActive: true },
        },
      })),
    );

    return {
      batchId,
      queued: items.length,
      appKey,
      jobs: items.map((item, index) => ({
        itemId: item.itemId,
        // Si el ítem ya tenía un job pendiente, es el id de ese job
        jobId: String(jobs[index].id),
        changes: item.changes,
      })),
    };
  }

  getQueue(appKey: MeliProductUpdateAppKey): Queue<UpdateMeliProductJobData> {
    return this.queues.get(appKey)!;
  }

  getQueues(): Queue<UpdateMeliProductJobData>[] {
    return [...this.queues.values()];
  }

  getState(): IMeliProductUpdateState {
    return this.state;
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.all(this.getQueues().map((queue) => queue.close()));
  }

  private static defaultJobOptions(): JobsOptions {
    return {
      // Los 429 no gastan intentos (la cola se pausa); estos son para 5xx y red
      attempts: 5,
      backoff: {
        type: 'exponential',
        delay: 10_000,
      },
      removeOnComplete: {
        age: 7 * 24 * 60 * 60,
        count: 5000,
      },
      removeOnFail: {
        age: 14 * 24 * 60 * 60,
        count: 5000,
      },
    };
  }
}
