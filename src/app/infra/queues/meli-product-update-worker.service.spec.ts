import { Logger } from '@nestjs/common';
import { UnrecoverableError } from 'bullmq';
import { GetMeliProductDetailService } from 'src/app/services/products/get/GetMeliProductDetailService';
import { MeliProductUpdateQueueService } from './meli-product-update-queue.service';
import { MeliProductUpdateWorkerService } from './meli-product-update-worker.service';

type Handler = (...args: unknown[]) => void;
const mockHandlers: Record<string, Handler>[] = [];

jest.mock('./redis-connection', () => ({
  createRedisConnection: () => ({}),
}));

// Sin Redis: solo se guardan los handlers para disparar los eventos a mano
jest.mock('bullmq', () => ({
  ...jest.requireActual<typeof import('bullmq')>('bullmq'),
  Worker: class {
    private readonly handlers: Record<string, Handler> = {};
    constructor() {
      mockHandlers.push(this.handlers);
    }
    on(event: string, handler: Handler) {
      this.handlers[event] = handler;
    }
    close() {
      return Promise.resolve();
    }
  },
}));

const job = (attemptsMade: number) => ({
  id: 'b1-MLA1',
  data: { itemId: 'MLA1', batchId: 'b1' },
  opts: { attempts: 5 },
  attemptsMade,
});

describe('MeliProductUpdateWorkerService: evento failed', () => {
  let service: MeliProductUpdateWorkerService;
  let errorLog: jest.SpyInstance;
  let infoLog: jest.SpyInstance;

  beforeEach(() => {
    mockHandlers.length = 0;
    errorLog = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    infoLog = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    service = new MeliProductUpdateWorkerService(
      {} as GetMeliProductDetailService,
      { getState: () => ({}) } as unknown as MeliProductUpdateQueueService,
    );
    service.onModuleInit();
  });

  afterEach(() => jest.restoreAllMocks());

  const namedError = new Error('Meli item MLA1 not found');
  namedError.name = 'UnrecoverableError';

  it.each([
    [
      'UnrecoverableError en el primer intento',
      job(1),
      new UnrecoverableError('Meli item MLA1 not found'),
      true,
    ],
    ['error con ese nombre pero de otra clase', job(1), namedError, true],
    ['error común con intentos restantes', job(1), new Error('502'), false],
    ['error común en el último intento', job(5), new Error('502'), true],
    ['sin job', undefined, new Error('stalled'), true],
  ])('%s', async (_name, failedJob, error, final) => {
    mockHandlers[0].failed(failedJob, error);
    await service.onModuleDestroy();

    expect(errorLog).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ final, message: error.message }),
    );
    expect(infoLog).toHaveBeenCalledWith(
      'Meli product updates summary',
      expect.objectContaining({
        totals: {
          completed: 0,
          applied: 0,
          alreadyApplied: 0,
          failed: final ? 1 : 0,
          retrying: final ? 0 : 1,
        },
      }),
    );
  });
});
