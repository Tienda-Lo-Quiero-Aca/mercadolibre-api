import { resolveApplyingJob } from './meli-product-update-queue.service';

const jobIn = (id: string, state: string) => ({
  id,
  getState: jest.fn(() => Promise.resolve(state)),
});

describe('resolveApplyingJob', () => {
  it('is the requested id when BullMQ created our job', async () => {
    const job = jobIn('batch-MLA1', 'waiting');

    await expect(
      resolveApplyingJob(job as never, 'batch-MLA1'),
    ).resolves.toEqual({ jobId: 'batch-MLA1', waitingJob: false });
    expect(job.getState).not.toHaveBeenCalled();
  });

  it.each(['waiting', 'delayed', 'prioritized'])(
    'is the existing job when it is %s: that job reads the new value',
    async (state) => {
      await expect(
        resolveApplyingJob(jobIn('old-MLA1', state) as never, 'batch-MLA1'),
      ).resolves.toEqual({ jobId: 'old-MLA1', waitingJob: true });
    },
  );

  it.each(['active', 'completed', 'failed', 'unknown'])(
    'is the requested id when the existing job is %s: BullMQ adds ours after it',
    async (state) => {
      await expect(
        resolveApplyingJob(jobIn('old-MLA1', state) as never, 'batch-MLA1'),
      ).resolves.toEqual({ jobId: 'batch-MLA1', waitingJob: false });
    },
  );
});
