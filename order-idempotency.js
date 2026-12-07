(function(root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.CanteenIdempotency = factory();
    }
})(typeof globalThis !== 'undefined' ? globalThis : this, function() {
    var STORAGE_KEY = 'canteenCheckoutIdempotency';
    var IDEMPOTENCY_TTL_MS = 10 * 60 * 1000; // Matches backend 10-minute TTL

    function getCartSignature(cart) {
        if (!cart || typeof cart !== 'object') return '[]';
        var entries = Object.keys(cart)
            .filter(function(k) { return Number(cart[k]) > 0; })
            .sort()
            .map(function(k) { return [String(k), Number(cart[k])]; });
        return JSON.stringify(entries);
    }

    function defaultGenerateKey() {
        if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
            return crypto.randomUUID();
        }
        return 'ord-' + Date.now() + '-' + Math.random().toString(36).slice(2);
    }

    function getOrCreateCheckoutIdempotencyKey(storage, cart, now, generateKey) {
        var currentTime = typeof now === 'number' ? now : Date.now();
        var gen = typeof generateKey === 'function' ? generateKey : defaultGenerateKey;
        var signature = getCartSignature(cart);

        if (storage && typeof storage.getItem === 'function') {
            try {
                var raw = storage.getItem(STORAGE_KEY);
                if (raw) {
                    var parsed = JSON.parse(raw);
                    if (
                        parsed &&
                        typeof parsed.key === 'string' &&
                        parsed.key.length > 0 &&
                        parsed.cartSignature === signature &&
                        typeof parsed.expiresAt === 'number' &&
                        currentTime < parsed.expiresAt
                    ) {
                        return parsed.key;
                    }
                }
            } catch (e) {
                // Ignore corrupt storage and issue a fresh key
            }
        }

        var freshKey = gen();
        if (storage && typeof storage.setItem === 'function') {
            try {
                storage.setItem(STORAGE_KEY, JSON.stringify({
                    key: freshKey,
                    cartSignature: signature,
                    expiresAt: currentTime + IDEMPOTENCY_TTL_MS
                }));
            } catch (e) {
                // Ignore storage quota errors
            }
        }
        return freshKey;
    }

    function clearCheckoutIdempotencyKey(storage) {
        if (storage && typeof storage.removeItem === 'function') {
            storage.removeItem(STORAGE_KEY);
        }
    }

    return {
        STORAGE_KEY: STORAGE_KEY,
        IDEMPOTENCY_TTL_MS: IDEMPOTENCY_TTL_MS,
        getCartSignature: getCartSignature,
        getOrCreateCheckoutIdempotencyKey: getOrCreateCheckoutIdempotencyKey,
        clearCheckoutIdempotencyKey: clearCheckoutIdempotencyKey
    };
});
