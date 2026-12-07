const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

// Configure isolated test environment BEFORE importing server.js
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-only-jwt-secret-key-32-chars!!';
process.env.ADMIN_USERNAME = 'test-admin';
process.env.ADMIN_PASSWORD = 'test-admin-password';
process.env.TELEGRAM_BOT_TOKEN = 'test-bot-token';
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_KEY;

const {
    app,
    setDependencies,
    isBcryptHash,
    timingSafeEqualString,
    escapeHtml,
    signStudentToken,
    signAdminToken
} = require('../server');

// Lightweight in-memory Supabase mock (zero production DB access)
function createMockSupabase(initialDb) {
    const db = initialDb;

    function clone(val) {
        return JSON.parse(JSON.stringify(val));
    }

    return {
        from(table) {
            const state = {
                op: 'select',
                filters: [],
                payload: null,
                countMode: null,
                headOnly: false,
                singleMode: null,
                rangeBounds: null
            };

            const builder = {
                select(_cols, opts) {
                    if (state.op === 'select') state.op = 'select';
                    if (opts && opts.count) state.countMode = opts.count;
                    if (opts && opts.head) state.headOnly = true;
                    return builder;
                },
                insert(rows) {
                    state.op = 'insert';
                    state.payload = Array.isArray(rows) ? rows : [rows];
                    return builder;
                },
                update(patch) {
                    state.op = 'update';
                    state.payload = patch;
                    return builder;
                },
                delete() {
                    state.op = 'delete';
                    return builder;
                },
                eq(col, val) {
                    state.filters.push(r => String(r[col]) === String(val));
                    return builder;
                },
                ilike(col, val) {
                    state.filters.push(r => String(r[col] || '').toLowerCase() === String(val || '').toLowerCase());
                    return builder;
                },
                in(col, vals) {
                    state.filters.push(r => vals.includes(r[col]));
                    return builder;
                },
                order() {
                    return builder;
                },
                limit() {
                    return builder;
                },
                range(from, to) {
                    state.rangeBounds = [from, to];
                    return builder;
                },
                single() {
                    state.singleMode = 'single';
                    return builder;
                },
                maybeSingle() {
                    state.singleMode = 'maybeSingle';
                    return builder;
                },
                then(resolve, reject) {
                    try {
                        const rows = db[table] || [];
                        const match = r => state.filters.every(fn => fn(r));

                        if (state.op === 'insert') {
                            const inserted = state.payload.map((row, idx) => {
                                const id = row.id || `${table}-${rows.length + idx + 1}`;
                                const full = { created_at: new Date().toISOString(), ...clone(row), id };
                                rows.push(full);
                                return clone(full);
                            });
                            if (state.singleMode) {
                                return resolve({ data: inserted[0], error: null });
                            }
                            return resolve({ data: inserted, error: null });
                        }

                        if (state.op === 'update') {
                            const updated = [];
                            for (const r of rows) {
                                if (match(r)) {
                                    Object.assign(r, clone(state.payload));
                                    updated.push(clone(r));
                                }
                            }
                            if (state.singleMode) {
                                if (updated.length === 0) return resolve({ data: null, error: { message: 'Not found' } });
                                return resolve({ data: updated[0], error: null });
                            }
                            return resolve({ data: updated, error: null });
                        }

                        if (state.op === 'delete') {
                            db[table] = rows.filter(r => !match(r));
                            return resolve({ data: null, error: null });
                        }

                        // select
                        let matched = rows.filter(match).map(clone);
                        if (state.rangeBounds) {
                            const [from, to] = state.rangeBounds;
                            matched = matched.slice(from, to + 1);
                        }
                        if (state.headOnly) {
                            return resolve({ data: null, count: matched.length, error: null });
                        }
                        if (state.singleMode === 'single') {
                            if (matched.length === 0) return resolve({ data: null, error: { message: 'Not found' } });
                            return resolve({ data: matched[0], error: null });
                        }
                        if (state.singleMode === 'maybeSingle') {
                            return resolve({ data: matched[0] || null, error: null });
                        }
                        return resolve({ data: matched, error: null });
                    } catch (err) {
                        if (reject) reject(err);
                    }
                }
            };
            return builder;
        }
    };
}

let server;
let baseUrl;
let db;

async function request(path, options = {}) {
    const res = await fetch(`${baseUrl}${path}`, options);
    const text = await res.text();
    let body;
    try { body = JSON.parse(text); } catch { body = text; }
    return { status: res.status, body };
}

before(async () => {
    await new Promise(resolve => {
        server = app.listen(0, '127.0.0.1', () => {
            const addr = server.address();
            baseUrl = `http://127.0.0.1:${addr.port}`;
            resolve();
        });
    });
});

after(async () => {
    await new Promise(resolve => server.close(resolve));
});

beforeEach(() => {
    db = {
        users: [
            { id: 'u1', name: 'Alice', email: 'alice@gmail.com', password: 'legacyPlaintextPassword', student_reg_num: '2023CS0001' },
            { id: 'u2', name: 'Bob', email: 'bob@gmail.com', password: 'google-oauth', student_reg_num: '2023CS0002' },
            { id: 'u3', name: 'Charlie', email: 'charlie@gmail.com', password: 'local', student_reg_num: '2023CS0003' }
        ],
        menu_items: [
            { id: 1, name: 'Masala Dosa', description: 'Crispy', price: 50, time: 8, veg: true, category: 'Breakfast', popular: true, icon: '🥞', in_stock: true },
            { id: 2, name: 'Cold Coffee', description: 'Chilled', price: 50, time: 5, veg: true, category: 'Drinks', popular: true, icon: '🧋', in_stock: false }
        ],
        orders: [
            {
                id: 'ord-pending',
                student_email: 'alice@gmail.com',
                student_reg_num: '2023CS0001',
                items: [{ id: 1, name: 'Masala Dosa', price: 50, qty: 2 }],
                total: '₹100',
                status: 'Pending'
            },
            {
                id: 'ord-approved',
                student_email: 'alice@gmail.com',
                student_reg_num: '2023CS0001',
                items: [{ id: 1, name: 'Masala Dosa', price: 50, qty: 1 }],
                total: '₹50',
                status: 'Approved'
            }
        ]
    };

    setDependencies({
        supabase: createMockSupabase(db),
        transporter: { sendMail: (_opts, cb) => { if (cb) cb(null, {}); return Promise.resolve({}); } }
    });
});

describe('Security Helpers', () => {
    it('escapeHtml neutralizes XSS payloads', () => {
        const input = `<img src=x onerror="alert('xss')">&`;
        assert.equal(
            escapeHtml(input),
            '&lt;img src=x onerror=&quot;alert(&#39;xss&#39;)&quot;&gt;&amp;'
        );
    });

    it('timingSafeEqualString compares strings safely', () => {
        assert.equal(timingSafeEqualString('secret123', 'secret123'), true);
        assert.equal(timingSafeEqualString('secret123', 'secret124'), false);
        assert.equal(timingSafeEqualString('short', 'much-longer-string'), false);
    });
});

describe('Password Hashing & Legacy Migration', () => {
    it('signup hashes password with bcrypt', async () => {
        const res = await request('/api/signup', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: 'New Student', email: 'newstudent@gmail.com', password: 'strongPassword1' })
        });
        assert.equal(res.status, 201);
        const created = db.users.find(u => u.email === 'newstudent@gmail.com');
        assert.ok(created);
        assert.equal(isBcryptHash(created.password), true);
        assert.notEqual(created.password, 'strongPassword1');
        assert.equal(bcrypt.compareSync('strongPassword1', created.password), true);
    });

    it('legacy plaintext password logs in and migrates to bcrypt', async () => {
        const res = await request('/api/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: 'alice@gmail.com', password: 'legacyPlaintextPassword' })
        });
        assert.equal(res.status, 200);
        assert.ok(res.body.token);
        const alice = db.users.find(u => u.email === 'alice@gmail.com');
        assert.equal(isBcryptHash(alice.password), true);

        // Subsequent login works against the migrated bcrypt hash
        const res2 = await request('/api/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: 'alice@gmail.com', password: 'legacyPlaintextPassword' })
        });
        assert.equal(res2.status, 200);
    });

    it('rejects sentinel passwords google-oauth and local', async () => {
        const resGoogle = await request('/api/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: 'bob@gmail.com', password: 'google-oauth' })
        });
        assert.equal(resGoogle.status, 401);

        const resLocal = await request('/api/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: 'charlie@gmail.com', password: 'local' })
        });
        assert.equal(resLocal.status, 401);
    });
});

describe('JWT Authentication & Role Authorization', () => {
    it('rejects unauthenticated requests to protected endpoints', async () => {
        assert.equal((await request('/api/admin/orders')).status, 401);
        assert.equal((await request('/api/ai/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 401);
        assert.equal((await request('/api/orders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 401);
    });

    it('rejects expired or invalid JWTs', async () => {
        const expired = jwt.sign({ sub: 'u1', email: 'alice@gmail.com', role: 'student' }, process.env.JWT_SECRET, { expiresIn: -10 });
        const res = await request('/api/orders/ord-pending/status', {
            headers: { Authorization: `Bearer ${expired}` }
        });
        assert.equal(res.status, 401);
    });

    it('prevents students from accessing admin routes', async () => {
        const studentToken = signStudentToken({ id: 'u1', email: 'alice@gmail.com' });
        const resOrders = await request('/api/admin/orders', {
            headers: { Authorization: `Bearer ${studentToken}` }
        });
        assert.equal(resOrders.status, 403);

        const resAddMenu = await request('/api/menu', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${studentToken}` },
            body: JSON.stringify({ name: 'Free Pizza', price: 0, category: 'Snacks' })
        });
        assert.equal(resAddMenu.status, 403);
    });

    it('allows authenticated admin to access admin routes and prevents admin from placing student orders', async () => {
        const loginRes = await request('/api/admin/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: 'test-admin', password: 'test-admin-password' })
        });
        assert.equal(loginRes.status, 200);
        assert.ok(loginRes.body.token);

        const adminToken = loginRes.body.token;
        const ordersRes = await request('/api/admin/orders', {
            headers: { Authorization: `Bearer ${adminToken}` }
        });
        assert.equal(ordersRes.status, 200);
        assert.equal(ordersRes.body.length, 2);

        const studentOnlyRes = await request('/api/orders', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
            body: JSON.stringify({ items: [{ id: 1, qty: 1 }] })
        });
        assert.equal(studentOnlyRes.status, 403);
    });
});

describe('Order Pricing, Ownership & Status Transitions', () => {
    it('calculates order prices strictly from database menu_items and ignores client price/total', async () => {
        const studentToken = signStudentToken({ id: 'u1', email: 'alice@gmail.com' });
        const res = await request('/api/orders', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${studentToken}` },
            body: JSON.stringify({
                studentEmail: 'spoofed@gmail.com',
                items: [{ id: 1, name: 'Masala Dosa', price: 1, qty: 3 }],
                total: '₹3'
            })
        });
        assert.equal(res.status, 200);
        assert.equal(res.body.total, '₹150');
        const savedOrder = db.orders.find(o => o.id === res.body.orderId);
        assert.equal(savedOrder.student_email, 'alice@gmail.com');
        assert.equal(savedOrder.total, '₹150');
    });

    it('rejects out-of-stock items when placing an order', async () => {
        const studentToken = signStudentToken({ id: 'u1', email: 'alice@gmail.com' });
        const res = await request('/api/orders', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${studentToken}` },
            body: JSON.stringify({ items: [{ id: 2, qty: 1 }] })
        });
        assert.equal(res.status, 400);
    });

    it('blocks another student from reading or paying for someone else’s order', async () => {
        const bobToken = signStudentToken({ id: 'u2', email: 'bob@gmail.com' });
        const statusRes = await request('/api/orders/ord-approved/status', {
            headers: { Authorization: `Bearer ${bobToken}` }
        });
        assert.equal(statusRes.status, 403);

        const payRes = await request('/api/orders/ord-approved/payment-done', {
            method: 'POST',
            headers: { Authorization: `Bearer ${bobToken}` }
        });
        assert.equal(payRes.status, 403);
    });

    it('rejects payment on non-approved orders and invalid admin status transitions', async () => {
        const aliceToken = signStudentToken({ id: 'u1', email: 'alice@gmail.com' });
        const adminToken = signAdminToken('test-admin');

        const pendingPayRes = await request('/api/orders/ord-pending/payment-done', {
            method: 'POST',
            headers: { Authorization: `Bearer ${aliceToken}` }
        });
        assert.equal(pendingPayRes.status, 400);

        const badStatusRes = await request('/api/orders/ord-pending/status', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
            body: JSON.stringify({ status: 'Hacked' })
        });
        assert.equal(badStatusRes.status, 400);

        const approvedPayRes = await request('/api/orders/ord-approved/payment-done', {
            method: 'POST',
            headers: { Authorization: `Bearer ${aliceToken}` }
        });
        assert.equal(approvedPayRes.status, 200);
        assert.equal(approvedPayRes.body.simulatedPayment, true);
        assert.equal(approvedPayRes.body.paymentMode, 'SIMULATED_DEMO');
        assert.match(approvedPayRes.body.tokenNumber, /^TKN-/);
    });
});

describe('Telegram Webhook Security', () => {
    it('returns 503 in production when TELEGRAM_WEBHOOK_SECRET is missing', async () => {
        const prevEnv = process.env.NODE_ENV;
        const prevSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
        process.env.NODE_ENV = 'production';
        delete process.env.TELEGRAM_WEBHOOK_SECRET;
        try {
            const res = await request('/bottest-bot-token', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ update_id: 1 })
            });
            assert.equal(res.status, 503);
        } finally {
            process.env.NODE_ENV = prevEnv;
            if (prevSecret !== undefined) process.env.TELEGRAM_WEBHOOK_SECRET = prevSecret;
            else delete process.env.TELEGRAM_WEBHOOK_SECRET;
        }
    });

    it('returns 403 when supplied webhook secret is incorrect', async () => {
        const prevSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
        process.env.TELEGRAM_WEBHOOK_SECRET = 'expected-webhook-secret';
        try {
            const res = await request('/bottest-bot-token', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-telegram-bot-api-secret-token': 'wrong-secret'
                },
                body: JSON.stringify({ update_id: 2 })
            });
            assert.equal(res.status, 403);
        } finally {
            if (prevSecret !== undefined) process.env.TELEGRAM_WEBHOOK_SECRET = prevSecret;
            else delete process.env.TELEGRAM_WEBHOOK_SECRET;
        }
    });

    it('processes update and returns 200 when webhook secret matches', async () => {
        const prevSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
        process.env.TELEGRAM_WEBHOOK_SECRET = 'expected-webhook-secret';
        let receivedUpdate = null;
        setDependencies({
            bot: { processUpdate: (u) => { receivedUpdate = u; } }
        });
        try {
            const res = await request('/bottest-bot-token', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-telegram-bot-api-secret-token': 'expected-webhook-secret'
                },
                body: JSON.stringify({ update_id: 3, message: { text: 'hi' } })
            });
            assert.equal(res.status, 200);
            assert.deepEqual(receivedUpdate, { update_id: 3, message: { text: 'hi' } });
        } finally {
            if (prevSecret !== undefined) process.env.TELEGRAM_WEBHOOK_SECRET = prevSecret;
            else delete process.env.TELEGRAM_WEBHOOK_SECRET;
        }
    });
});
