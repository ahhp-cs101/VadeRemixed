import test from 'node:test';
import assert from 'node:assert/strict';
import { base64ToUint8Array, isNativeAndroid, uint8ArrayToBase64 } from './nativeSafBridge';

test('uint8ArrayToBase64 and base64ToUint8Array round-trip binary PDF chunks losslessly', () => {
  const sample = new Uint8Array(70_000);
  for (let i = 0; i < sample.length; i++) {
    sample[i] = (i * 31 + 7) & 0xff;
  }
  const encoded = uint8ArrayToBase64(sample);
  const decoded = base64ToUint8Array(encoded);
  assert.equal(decoded.byteLength, sample.byteLength);
  assert.equal(decoded[0], sample[0]);
  assert.equal(decoded[32_768], sample[32_768]);
  assert.equal(decoded[sample.length - 1], sample[sample.length - 1]);
});

test('isNativeAndroid returns false cleanly in Node/Web runtime', () => {
  assert.equal(isNativeAndroid(), false);
});
