import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FIRST_RUN_SETUP_STORAGE_KEY,
  loadFirstRunSetupCompleted,
  saveFirstRunSetupCompleted,
  shouldShowFirstRunSetup,
} from './firstRunSetup';

function createMemoryStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
    removeItem(key: string) {
      map.delete(key);
    },
  };
}

test('shouldShowFirstRunSetup returns true only on fresh empty install before completion', () => {
  assert.equal(
    shouldShowFirstRunSetup({
      existingBooksCount: 0,
      existingCardsCount: 0,
      existingAnnotationsCount: 0,
      setupCompletedFlag: false,
    }),
    true
  );

  assert.equal(
    shouldShowFirstRunSetup({
      existingBooksCount: 0,
      existingCardsCount: 0,
      existingAnnotationsCount: 0,
      setupCompletedFlag: true,
    }),
    false
  );
});

test('shouldShowFirstRunSetup bypasses onboarding when upgrading an existing library', () => {
  assert.equal(
    shouldShowFirstRunSetup({
      existingBooksCount: 2,
      existingCardsCount: 0,
      existingAnnotationsCount: 0,
      setupCompletedFlag: false,
    }),
    false
  );

  assert.equal(
    shouldShowFirstRunSetup({
      existingBooksCount: 0,
      existingCardsCount: 5,
      existingAnnotationsCount: 0,
      setupCompletedFlag: false,
    }),
    false
  );

  assert.equal(
    shouldShowFirstRunSetup({
      existingBooksCount: 0,
      existingCardsCount: 0,
      existingAnnotationsCount: 3,
      setupCompletedFlag: false,
    }),
    false
  );
});

test('loadFirstRunSetupCompleted and saveFirstRunSetupCompleted persist and clear reliably', () => {
  const storage = createMemoryStorage();
  assert.equal(loadFirstRunSetupCompleted(storage), false);

  saveFirstRunSetupCompleted(true, storage, 1700000000000);
  assert.equal(loadFirstRunSetupCompleted(storage), true);
  assert.match(storage.getItem(FIRST_RUN_SETUP_STORAGE_KEY) ?? '', /1700000000000/);

  saveFirstRunSetupCompleted(false, storage);
  assert.equal(loadFirstRunSetupCompleted(storage), false);
});

test('loadFirstRunSetupCompleted handles legacy boolean strings and malformed JSON safely', () => {
  assert.equal(
    loadFirstRunSetupCompleted(createMemoryStorage({ [FIRST_RUN_SETUP_STORAGE_KEY]: 'true' })),
    true
  );
  assert.equal(
    loadFirstRunSetupCompleted(createMemoryStorage({ [FIRST_RUN_SETUP_STORAGE_KEY]: '{bad-json' })),
    false
  );
});
