import { describe, expect, it, vi } from 'vitest';
import { sleep } from './problem';

describe('sleep', () => {
  it('resolves after the pause and takes its abort listener away', async () => {
    const ctl = new AbortController();
    const add = vi.spyOn(ctl.signal, 'addEventListener');
    const remove = vi.spyOn(ctl.signal, 'removeEventListener');
    await expect(sleep(5, ctl.signal)).resolves.toBeUndefined();
    expect(add).toHaveBeenCalledWith('abort', expect.any(Function), { once: true });
    expect(remove).toHaveBeenCalledWith('abort', add.mock.calls[0]![1]);
    ctl.abort(); // after the pause: nothing left to reject
  });

  it('ends at once with an AbortError when the signal aborts during the pause', async () => {
    const ctl = new AbortController();
    const started = Date.now();
    const pause = sleep(5_000, ctl.signal);
    setTimeout(() => ctl.abort(), 10);
    await expect(pause).rejects.toMatchObject({ name: 'AbortError' });
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it('without a signal it is a plain pause', async () => {
    await expect(sleep(1)).resolves.toBeUndefined();
  });
});
