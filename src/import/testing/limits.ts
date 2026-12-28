/**
 * Time limits for tests that guard against input that is slow to read.
 *
 * Such input takes many times longer than the limit, so the limit need not be
 * exact. GitHub's shared machines are slower than a desk computer, and one can
 * be half as fast as the next, so they get more room.
 */
export const allowedMs = (ms: number): number => (process.env.CI ? ms * 4 : ms);
