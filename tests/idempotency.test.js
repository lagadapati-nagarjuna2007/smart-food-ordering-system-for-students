const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
    IDEMPOTENCY_TTL_MS,
    getOrCreateCheckoutIdempotencyKey,
    clearCheckoutIdempotencyKey
} = require('../order-idempotency');

function createMemoryStorage() {
    const store = new Map();
    return {
        getItem(k) { return store.has(k) ? store.get(k) : null; },
        setItem(k, v) { store.set(k, String(v)); },
        removeItem(k) { store.delete(k); }
    };
}

describe('Persistent Order Idempotency Key (order-idempotency.js)', () => {
    it('reuses the same key across network failure and retry for identical cart', () => {
        const storage = createMemoryStorage();
        const cart = { 1: 2, 3: 1 };
        let seq = 0;
        const gen = () => `key-${++seq}`;

        const attempt1Key = getOrCreateCheckoutIdempotencyKey(storage, cart, 1000, gen);
        // Simulate network error (key is NOT cleared) -> student retries
        const attempt2Key = getOrCreateCheckoutIdempotencyKey(storage, cart, 5000, gen);

        assert.equal(attempt1Key, 'key-1');
        assert.equal(attempt2Key, 'key-1');
    });

    it('persists key across simulated page refresh and retries with the same key', () => {
        const sharedLocalStorage = createMemoryStorage();
        let seq = 0;
        const gen = () => `key-${++seq}`;

        const beforeRefreshKey = getOrCreateCheckoutIdempotencyKey(sharedLocalStorage, { 1: 1 }, 1000, gen);
        // Page refreshes (only localStorage survives)
        const afterRefreshKey = getOrCreateCheckoutIdempotencyKey(sharedLocalStorage, { 1: 1 }, 60000, gen);

        assert.equal(beforeRefreshKey, afterRefreshKey);
    });

    it('generates a new key when cart contents are modified or 10-minute TTL expires', () => {
        const storage = createMemoryStorage();
        let seq = 0;
        const gen = () => `key-${++seq}`;

        const k1 = getOrCreateCheckoutIdempotencyKey(storage, { 1: 1 }, 1000, gen);
        // Cart quantity changed -> new key
        const k2 = getOrCreateCheckoutIdempotencyKey(storage, { 1: 2 }, 2000, gen);
        assert.notEqual(k1, k2);

        // TTL expired (>= 10 minutes) -> new key even with identical cart
        const k3 = getOrCreateCheckoutIdempotencyKey(storage, { 1: 2 }, 2000 + IDEMPOTENCY_TTL_MS, gen);
        assert.notEqual(k2, k3);
    });

    it('clears stored key after successful order so a new checkout gets a fresh key', () => {
        const storage = createMemoryStorage();
        const cart = { 1: 1 };
        let seq = 0;
        const gen = () => `key-${++seq}`;

        const firstOrderKey = getOrCreateCheckoutIdempotencyKey(storage, cart, 1000, gen);
        clearCheckoutIdempotencyKey(storage);
        const nextCheckoutKey = getOrCreateCheckoutIdempotencyKey(storage, cart, 2000, gen);

        assert.equal(firstOrderKey, 'key-1');
        assert.equal(nextCheckoutKey, 'key-2');
    });
});
