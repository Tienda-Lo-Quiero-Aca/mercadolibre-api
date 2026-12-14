import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { Job, JobsOptions, Queue } from 'bullmq';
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

const WAITING_STATES = [
  'waiting',
  'delayed',
  'prioritized',
  'waiting-children',
];

/**
 * Job que va a escribir el cambio. Con deduplicación, addBulk devuelve el job
 * que ya tenía el ítem:
 * - esperando: ese job lee el valor nuevo al procesarse, es el que aplica
 *   (waitingJob: true, para actualizarle jobData.changes).
 * - corriendo (o terminó recién): BullMQ guarda el nuestro para cuando
 *   termine y lo crea con el jobId que pedimos, así que el que aplica es ese.
 *   Si llega otro cambio del ítem antes de que termine, BullMQ se queda con
 *   el job del último pedido (que también escribe este valor) y este id no
 *   llega a existir.
 */
export const resolveApplyingJob = async (
  job: Pick<Job<UpdateMeliProductJobData>, 'id' | 'getState'>,
  requestedJobId: string,
): Promise<{ jobId: string; waitingJob: boolean }> => {
  const jobId = String(job.id);
  if (jobId === requestedJobId) {
    return { jobId, waitingJob: false };
  }

  const state = await job.getState();
  return WAITING_STATES.includes(state)
    ? { jobId, waitingJob: true }
    : { jobId: requestedJobId, waitingJob: false };
};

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

    // Para jobData.changes: lo que el ítem tiene pendiente en total, que puede
    // incluir campos de pedidos anteriores todavía sin aplicar
    const pendingBefore = await this.readPending(appKey, items);

    const queue = this.getQueue(appKey);
    const jobs = await queue.addBulk(
      items.map((item, index) => ({
        name: 'update-meli-product',
        data: {
          itemId: item.itemId,
          appKey,
          batchId,
          changes: pendingBefore[index],
        },
        opts: {
          jobId: `${batchId}-${item.itemId}`,
          // Un job por ítem: si ya hay uno esperando no se crea otro (ese
          // leerá el valor nuevo); si hay uno corriendo, BullMQ crea uno
          // solo para cuando termine. Nunca corren dos del mismo ítem a la vez
          deduplication: { id: item.itemId, keepLastIfActive: true },
        },
      })),
    );

    const applying = await Promise.all(
      jobs.map((job, index) =>
        resolveApplyingJob(job, `${batchId}-${items[index].itemId}`),
      ),
    );

    await Promise.all(
      applying
        .map(({ jobId, waitingJob }, index) => ({
          jobId,
          waitingJob,
          itemId: items[index].itemId,
        }))
        .filter(({ waitingJob }) => waitingJob)
        .map(({ jobId, itemId }) =>
          this.refreshJobChanges(queue, jobId, appKey, itemId),
        ),
    );

    return {
      batchId,
      queued: items.length,
      appKey,
      jobs: items.map((item, index) => ({
        itemId: item.itemId,
        jobId: applying[index].jobId,
        changes: item.changes,
      })),
    };
  }

  private readPending(
    appKey: MeliProductUpdateAppKey,
    items: ParsedBulkUpdate['items'],
  ): Promise<MeliProductChanges[]> {
    return Promise.all(
      items.map((item) => this.state.getPending(appKey, item.itemId)),
    );
  }

  /**
   * jobData.changes del job que ya esperaba: pasa a mostrar todo lo pendiente
   * del ítem. Es solo visual; si el job ya no está o arrancó, no importa (el
   * processor lo pisa con lo que lee al arrancar).
   */
  private async refreshJobChanges(
    queue: Queue<UpdateMeliProductJobData>,
    jobId: string,
    appKey: MeliProductUpdateAppKey,
    itemId: string,
  ): Promise<void> {
    try {
      const job = await queue.getJob(jobId);
      if (!job) return;
      const changes = await this.state.getPending(appKey, itemId);
      await job.updateData({ ...job.data, changes });
    } catch {
      // Visual: un fallo acá no tiene que romper el pedido
    }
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
