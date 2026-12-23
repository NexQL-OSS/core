/** Plan node fields added by `EXPLAIN (ANALYZE, IO)` on PostgreSQL 19; absent on other plans. */
export const EXPLAIN_IO_FIELDS = [
  'Average Prefetch Distance',
  'Max Prefetch Distance',
  'Prefetch Capacity',
  'I/O Count',
  'I/O Waits',
  'Average I/O Size',
  'Average I/Os In Progress',
] as const;
