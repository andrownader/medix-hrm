/**
 * One steady day for the tests. Their made-up people have a few weeks of attendance behind
 * today, and a test that needs «a late day this month» finds none on the 1st. So the clock
 * of every process a test starts is moved to the same day, and runs on from there.
 *
 * scripts/test-all.mjs loads this. TEST_DAY=2027-03-01 tries another day, TEST_DAY=real the
 * computer's own: that is how a fault of the program itself on a certain date is found.
 * Cloudflare's engine keeps the real clock, so the files that start it are left alone.
 */
const day = process.env.TEST_DAY || '2026-12-30';
// Loaded twice in one process, it would move the clock twice.
if (day !== 'real' && !globalThis.Date.steady) {
  const Real = Date;
  // Set once and handed on, so a server and the test that started it agree.
  const by = Number(process.env.TEST_CLOCK_MOVED ??= String(new Real(`${day}T09:00:00Z`).getTime() - Real.now()));
  globalThis.Date = class extends Real {
    static steady = true;

    constructor(...args) {
      if (args.length) super(...args);
      else super(Real.now() + by);
    }

    static now() {
      return Real.now() + by;
    }
  };
}
