import { beforeEach, describe, expect, it, vi } from 'vitest';
import { writeWholeFile } from './wholeFile';

const write = vi.hoisted(() => vi.fn());
vi.mock('write-file-atomic', () => ({ default: write }));

const refused = (code: string) => Object.assign(new Error(code), { code });

beforeEach(() => {
  write.mockReset();
});

describe('writeWholeFile', () => {
  it('writes once the program that held the file lets go', async () => {
    write
      .mockRejectedValueOnce(refused('EPERM'))
      .mockRejectedValueOnce(refused('EBUSY'))
      .mockResolvedValue(undefined);
    await writeWholeFile('state.json', 'saved');
    expect(write).toHaveBeenCalledTimes(3);
    expect(write).toHaveBeenLastCalledWith('state.json', 'saved');
  });

  it('gives up on a file that stays held', async () => {
    write.mockRejectedValue(refused('EPERM'));
    await expect(writeWholeFile('state.json', 'saved')).rejects.toThrow(
      'EPERM',
    );
    expect(write).toHaveBeenCalledTimes(8);
  });

  it('reports any other failure at once', async () => {
    write.mockRejectedValue(refused('ENOSPC'));
    await expect(writeWholeFile('state.json', 'saved')).rejects.toThrow(
      'ENOSPC',
    );
    expect(write).toHaveBeenCalledTimes(1);
  });
});
