import test from 'node:test';
import assert from 'node:assert/strict';
import {
  dismissToastItem,
  enqueueToastItem,
  getDefaultToastDurationMs,
  MAX_VISIBLE_TOASTS,
  type ToastItem,
} from './toastQueue.ts';

test('enqueueToastItem trims empty messages and deduplicates identical active toasts', () => {
  const empty = enqueueToastItem([], { message: '   ', tone: 'info' }, 1000);
  assert.equal(empty.length, 0);

  let queue: ToastItem[] = [];
  queue = enqueueToastItem(queue, { message: 'Saved highlight', tone: 'success' }, 1000);
  queue = enqueueToastItem(queue, { message: '  Saved highlight ', tone: 'success' }, 2000);
  assert.equal(queue.length, 1);
  assert.equal(queue[0].createdAt, 2000);
  assert.equal(queue[0].durationMs, getDefaultToastDurationMs('success'));
});

test('enqueueToastItem enforces bounded MAX_VISIBLE_TOASTS FIFO queue and dismiss removes by id', () => {
  let queue: ToastItem[] = [];
  for (let i = 1; i <= MAX_VISIBLE_TOASTS + 2; i++) {
    queue = enqueueToastItem(
      queue,
      { id: `t${i}`, message: `Notice ${i}`, tone: i === 4 ? 'error' : 'info' },
      1000 + i
    );
  }
  assert.equal(queue.length, MAX_VISIBLE_TOASTS);
  assert.deepEqual(
    queue.map((t) => t.id),
    ['t3', 't4', 't5']
  );

  const dismissed = dismissToastItem(queue, 't4');
  assert.deepEqual(
    dismissed.map((t) => t.id),
    ['t3', 't5']
  );
});
