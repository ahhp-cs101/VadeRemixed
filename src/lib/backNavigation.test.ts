import test from 'node:test';
import assert from 'node:assert/strict';
import { BackNavigationStack } from './backNavigation';

test('BackNavigationStack invokes handlers in LIFO order and stops when consumed', () => {
  const stack = new BackNavigationStack();
  const calls: string[] = [];

  const unregApp = stack.register(() => {
    calls.push('app');
    return true;
  });
  const unregReader = stack.register(() => {
    calls.push('reader');
    return true;
  });
  const unregMenu = stack.register(() => {
    calls.push('menu');
    return true;
  });

  assert.equal(stack.size(), 3);
  assert.equal(stack.handleBack(), true);
  assert.deepEqual(calls, ['menu']);

  unregMenu();
  assert.equal(stack.handleBack(), true);
  assert.deepEqual(calls, ['menu', 'reader']);

  unregReader();
  assert.equal(stack.handleBack(), true);
  assert.deepEqual(calls, ['menu', 'reader', 'app']);

  unregApp();
  assert.equal(stack.size(), 0);
  assert.equal(stack.handleBack(), false);
});

test('BackNavigationStack falls through when top handler returns false', () => {
  const stack = new BackNavigationStack();
  const calls: string[] = [];

  stack.register(() => {
    calls.push('base-tab');
    return true;
  });
  stack.register(() => {
    calls.push('closed-modal');
    return false;
  });

  assert.equal(stack.handleBack(), true);
  assert.deepEqual(calls, ['closed-modal', 'base-tab']);
});

test('BackNavigationStack returns false when no handler consumes back', () => {
  const stack = new BackNavigationStack();
  stack.register(() => false);
  assert.equal(stack.handleBack(), false);
});

test('BackNavigationStack handleEscape invokes only dismissOnEscape handlers in LIFO order', () => {
  const stack = new BackNavigationStack();
  const calls: string[] = [];

  stack.register(
    () => {
      calls.push('reader-mode');
      return true;
    },
    { dismissOnEscape: true }
  );
  stack.register(() => {
    calls.push('non-escape-view');
    return true;
  });
  const unregModal = stack.register(
    () => {
      calls.push('top-modal');
      return true;
    },
    { dismissOnEscape: true }
  );

  assert.equal(stack.handleEscape(), true);
  assert.deepEqual(calls, ['top-modal']);

  unregModal();
  assert.equal(stack.handleEscape(), true);
  assert.deepEqual(calls, ['top-modal', 'reader-mode']);
});
