import {
  MELI_PRODUCT_UPDATE_SUMMARY_MAX_BATCHES,
  MeliProductUpdateSummary,
} from './meli-product-update-summary';

const clock = () => {
  let current = new Date('2026-12-22T10:00:00.000Z');
  return {
    now: () => current,
    advance: (ms: number) => {
      current = new Date(current.getTime() + ms);
    },
  };
};

describe('MeliProductUpdateSummary', () => {
  it('cuenta por batch y en total: aplicados, ya aplicados, fallidos y reintentos', () => {
    const time = clock();
    const summary = new MeliProductUpdateSummary(time.now);

    summary.recordCompleted('default', 'b1', true);
    summary.recordCompleted('default', 'b1', true);
    summary.recordCompleted('default', 'b1', false);
    summary.recordFailed('default', 'b1', false);
    summary.recordFailed('default', 'b1', true);
    summary.recordCompleted('promotions-engine-api', 'b2', true);
    time.advance(60_000);

    expect(summary.flush()).toEqual({
      windowStartedAt: '2026-12-22T10:00:00.000Z',
      windowEndedAt: '2026-12-22T10:01:00.000Z',
      totals: {
        completed: 4,
        applied: 3,
        alreadyApplied: 1,
        failed: 1,
        retrying: 1,
      },
      batches: [
        {
          batchId: 'b1',
          appKey: 'default',
          completed: 3,
          applied: 2,
          alreadyApplied: 1,
          failed: 1,
          retrying: 1,
        },
        {
          batchId: 'b2',
          appKey: 'promotions-engine-api',
          completed: 1,
          applied: 1,
          alreadyApplied: 0,
          failed: 0,
          retrying: 0,
        },
      ],
      batchesOmitted: 0,
    });
  });

  it('flush arranca una ventana nueva y sin actividad devuelve null', () => {
    const time = clock();
    const summary = new MeliProductUpdateSummary(time.now);
    summary.recordCompleted('default', 'b1', true);
    time.advance(60_000);
    summary.flush();

    time.advance(60_000);
    expect(summary.flush()).toBeNull();

    summary.recordCompleted('default', 'b3', true);
    time.advance(30_000);
    const next = summary.flush();
    expect(next?.windowStartedAt).toBe('2026-12-22T10:02:00.000Z');
    expect(next?.totals.completed).toBe(1);
    expect(next?.batches.map((batch) => batch.batchId)).toEqual(['b3']);
  });

  it('pasado el tope de batches los cuenta en totals y batchesOmitted', () => {
    const summary = new MeliProductUpdateSummary();
    const total = MELI_PRODUCT_UPDATE_SUMMARY_MAX_BATCHES + 5;
    for (let i = 0; i < total; i += 1) {
      summary.recordCompleted('default', `b${i}`, true);
    }

    const result = summary.flush();

    expect(result?.batches).toHaveLength(
      MELI_PRODUCT_UPDATE_SUMMARY_MAX_BATCHES,
    );
    expect(result?.batchesOmitted).toBe(5);
    expect(result?.totals.completed).toBe(total);
  });

  it('un job sin batchId suma igual', () => {
    const summary = new MeliProductUpdateSummary();
    summary.recordFailed('default', undefined, true);

    expect(summary.flush()?.batches[0]).toMatchObject({
      batchId: 'sin-batch',
      failed: 1,
    });
  });
});
