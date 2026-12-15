import assert from 'node:assert/strict';
import test from 'node:test';
import { PiModelDiscoveryCache } from '../runner/pi-model-cache.js';

const model = { providerId: 'anthropic', id: 'model-one', name: 'Model One', contextWindow: 128000, reasoning: true, input: ['text'] };

test('Pi model discovery cache is scoped to credential identity and supports refresh/invalidation', async () => {
  const cache = new PiModelDiscoveryCache({ ttlMs: 60_000 });
  const firstCredential = { type: 'api_key' as const, key: 'secret-one' };
  const secondCredential = { type: 'api_key' as const, key: 'secret-two' };
  let loads = 0;
  const load = async () => {
    loads += 1;
    return [{ ...model, name: `Model ${loads}` }];
  };

  assert.equal((await cache.get('anthropic', firstCredential, load))[0].name, 'Model 1');
  assert.equal((await cache.get('anthropic', firstCredential, load))[0].name, 'Model 1');
  assert.equal((await cache.get('anthropic', secondCredential, load))[0].name, 'Model 2');
  assert.equal((await cache.get('anthropic', firstCredential, load, { force: true }))[0].name, 'Model 3');
  cache.invalidateProvider('anthropic');
  assert.equal((await cache.get('anthropic', firstCredential, load))[0].name, 'Model 4');
  assert.equal(loads, 4);
});
