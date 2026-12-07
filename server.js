const crypto = require('crypto');
const express = require('express');
const cors = require('cors');
const nodemailer = require('nodemailer');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');
const { createClient } = require('@supabase/supabase-js');
const { OAuth2Client } = require('google-auth-library');
require('dotenv').config();

// Telegram bot is handled in telegramReport.js (skip live polling/webhook setup in test mode)
let { sendMonthlyReport, bot } = process.env.NODE_ENV === 'test'
    ? { sendMonthlyReport: async () => {}, bot: { processUpdate: () => {} } }
    : require('./telegramReport');

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '100kb' }));
app.use(cors({
    origin: function(origin, callback) {
        const allowed = [
            'http://localhost:3000',
            'http://localhost:5500',       // Live Server (VS Code)
            'http://127.0.0.1:5500',
            'https://smart-canteengo.netlify.app',
            'https://www.smart-canteengo.netlify.app',
            'https://canteengo-admin.netlify.app'   // Admin panel
        ];
        // Allow requests with no origin (mobile apps, Postman, etc.)
        if (!origin || allowed.includes(origin)) {
            callback(null, true);
        } else {
            callback(new Error('Not allowed by CORS'));
        }
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key'],
    credentials: true
}));
const PORT = process.env.PORT || 3000;

// ── JWT Secret ──
let JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
    if (process.env.NODE_ENV === 'production') {
        console.error('FATAL: JWT_SECRET environment variable is required in production.');
        process.exit(1);
    }
    JWT_SECRET = crypto.randomBytes(32).toString('hex');
    console.warn('⚠️ JWT_SECRET not set in .env — using ephemeral dev secret (tokens invalidate on restart).');
}

// ── Security Helpers & Middleware ──
const SENTINEL_PASSWORDS = new Set(['google-oauth', 'local']);

function isBcryptHash(value) {
    return typeof value === 'string' && /^\$2[aby]\$\d{2}\$/.test(value);
}

function timingSafeEqualString(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string') return false;
    const hashA = crypto.createHash('sha256').update(a).digest();
    const hashB = crypto.createHash('sha256').update(b).digest();
    return crypto.timingSafeEqual(hashA, hashB);
}

function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function signStudentToken(user) {
    return jwt.sign(
        { sub: user.id, email: String(user.email).toLowerCase(), role: 'student' },
        JWT_SECRET,
        { expiresIn: '2h' }
    );
}

function signAdminToken(username) {
    return jwt.sign(
        { sub: 'admin', username, role: 'admin' },
        JWT_SECRET,
        { expiresIn: '2h' }
    );
}

function requireAuth(req, res, next) {
    const header = req.headers.authorization || '';
    if (!header.startsWith('Bearer ')) {
        return res.status(401).json({ message: 'Authentication required.' });
    }
    const token = header.slice(7).trim();
    try {
        req.user = jwt.verify(token, JWT_SECRET);
        next();
    } catch (err) {
        return res.status(401).json({ message: 'Invalid or expired session token.' });
    }
}

function requireRole(role) {
    return (req, res, next) => {
        if (!req.user || req.user.role !== role) {
            return res.status(403).json({ message: 'Forbidden: insufficient permissions.' });
        }
        next();
    };
}

const requireStudent = [requireAuth, requireRole('student')];
const requireAdmin = [requireAuth, requireRole('admin')];

// ── Rate Limiters ──
const apiLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 120,
    standardHeaders: true,
    legacyHeaders: false,
    message: { message: 'Too many requests, please slow down.' }
});
const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 15,
    standardHeaders: true,
    legacyHeaders: false,
    message: { message: 'Too many authentication attempts. Please try again later.' }
});
const otpLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 8,
    standardHeaders: true,
    legacyHeaders: false,
    message: { message: 'Too many OTP requests. Please try again later.' }
});
const aiLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 25,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: { message: 'AI chat rate limit exceeded. Please wait a few minutes.' } }
});

app.use('/api', apiLimiter);

// ── Supabase ──
let supabase = (process.env.SUPABASE_URL && process.env.SUPABASE_KEY)
    ? createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY)
    : null;

// ── Nodemailer ──
let transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
        user: process.env.GMAIL_USER,
        pass: process.env.GMAIL_PASS
    }
});

// ── Google Auth ──
let googleClient = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);
let fetchFn = globalThis.fetch;

function setDependencies(deps = {}) {
    if (deps.supabase) supabase = deps.supabase;
    if (deps.transporter) transporter = deps.transporter;
    if (deps.googleClient) googleClient = deps.googleClient;
    if (deps.bot) bot = deps.bot;
    if (deps.sendMonthlyReport) sendMonthlyReport = deps.sendMonthlyReport;
    if (deps.fetchFn) fetchFn = deps.fetchFn;
}

// ==========================================
// TEST ROUTE — remove after testing
// ==========================================
app.get('/test-report', ...requireAdmin, async (req, res) => {
    await sendMonthlyReport();
    res.send('✅ Monthly report sent to Telegram! Check your bot.');
});

// ==========================================
// CONFIG ROUTE — sends Google Client ID to frontend
// ==========================================
app.get('/api/config', (req, res) => {
    res.json({ googleClientId: process.env.GOOGLE_CLIENT_ID });
});

// ==========================================
// AUTO-SEED MENU (runs once if table is empty)
// ==========================================
async function seedMenuItems() {
    const { count, error } = await supabase
        .from('menu_items')
        .select('*', { count: 'exact', head: true });

    if (error) { console.error('Seed check failed:', error.message); return; }
    if (count > 0) { console.log('✅ Menu already seeded.'); return; }

    console.log('Loading default menu items...');
    const initialMenu = [
        { name: "Masala Dosa",          description: "Crispy dosa with spiced potato filling",         price: 50,  time: 8,  veg: true,  category: "Breakfast", popular: true,  icon: "🥞" },
        { name: "Idli Sambar",           description: "Soft steamed idlis with hot sambar",              price: 35,  time: 5,  veg: true,  category: "Breakfast", popular: false, icon: "🍛" },
        { name: "Veg Fried Rice",        description: "Wok-tossed rice with fresh vegetables",          price: 60,  time: 10, veg: true,  category: "Lunch",     popular: true,  icon: "🍚" },
        { name: "Masala Chai",           description: "Spiced ginger tea brewed with milk",              price: 15,  time: 3,  veg: true,  category: "Drinks",    popular: true,  icon: "☕" },
        { name: "Paneer Butter Masala",  description: "Creamy tomato gravy with soft paneer cubes",     price: 90,  time: 10, veg: true,  category: "Lunch",     popular: false, icon: "🧀" },
        { name: "Cold Coffee",           description: "Blended chilled coffee with milk and ice cream",  price: 50,  time: 5,  veg: true,  category: "Drinks",    popular: true,  icon: "🧋" },
        { name: "Vada Pav",              description: "Spicy potato patty in a soft bun",               price: 30,  time: 3,  veg: true,  category: "Snacks",    popular: true,  icon: "🍔" },
        { name: "Samosa (2 pcs)",        description: "Golden crispy pastry with spiced peas",          price: 25,  time: 2,  veg: true,  category: "Snacks",    popular: false, icon: "🥙" },
        { name: "Egg Puff",              description: "Flaky pastry filled with spiced boiled egg",     price: 30,  time: 3,  veg: false, category: "Snacks",    popular: false, icon: "🥚" },
        { name: "Lemon Rice",            description: "Tangy lemon seasoned rice",                      price: 50,  time: 5,  veg: true,  category: "Lunch",     popular: false, icon: "🍋" },
        { name: "Fresh Lime Soda",       description: "Refreshing lime soda with mint",                 price: 25,  time: 2,  veg: true,  category: "Drinks",    popular: false, icon: "🥤" },
        { name: "Curd Rice",             description: "Chilled rice mixed with fresh curd",             price: 45,  time: 3,  veg: true,  category: "Lunch",     popular: false, icon: "🥣" },
        { name: "Lassi",                 description: "Chilled creamy yogurt drink",                    price: 30,  time: 2,  veg: true,  category: "Drinks",    popular: false, icon: "🥛" },
        { name: "Noodles",               description: "Stir-fried noodles with veggies",                price: 60,  time: 8,  veg: true,  category: "Snacks",    popular: false, icon: "🍜" },
        { name: "Aloo Paratha",          description: "Whole wheat flatbread stuffed with potatoes",   price: 55,  time: 6,  veg: true,  category: "Breakfast", popular: false, icon: "🫓" },
        { name: "Chicken Biryani",       description: "Made with pure quality fresh chicken",           price: 150, time: 6,  veg: false, category: "Non-veg",   popular: true,  icon: "🍲" }
    ];

    const { error: insertError } = await supabase.from('menu_items').insert(initialMenu);
    if (insertError) console.error('Seeding failed:', insertError.message);
    else console.log('✅ Menu seeded successfully!');
}

// ==========================================
// MENU ROUTES
// ==========================================

app.get('/api/menu', async (req, res) => {
    const { data, error } = await supabase
        .from('menu_items').select('*').order('id', { ascending: true });
    if (error) return res.status(500).json({ message: 'Error fetching menu' });
    const mapped = data.map(item => ({
        id: item.id, name: item.name, desc: item.description,
        price: item.price, time: item.time, veg: item.veg,
        category: item.category, popular: item.popular,
        icon: item.icon, inStock: item.in_stock
    }));
    res.json(mapped);
});

app.post('/api/menu', ...requireAdmin, async (req, res) => {
    const { name, desc, price, time, veg, category, popular, icon } = req.body;
    if (!name || price === undefined || price === null || !category)
        return res.status(400).json({ message: 'name, price and category are required.' });
    const numPrice = Number(price);
    if (!Number.isFinite(numPrice) || numPrice < 0)
        return res.status(400).json({ message: 'Valid non-negative price is required.' });
    const { data, error } = await supabase.from('menu_items').insert([{
        name: String(name).trim(), description: String(desc || ''), price: numPrice,
        time: Number(time) || 5, veg: veg !== undefined ? Boolean(veg) : true,
        category: String(category), popular: Boolean(popular), icon: String(icon || '🍽️'), in_stock: true
    }]).select().single();
    if (error) return res.status(500).json({ message: 'Error adding item: ' + error.message });
    res.status(201).json({ message: 'Menu item added successfully!', item: { ...data, desc: data.description, inStock: data.in_stock } });
});

app.patch('/api/menu/:id/toggle-stock', ...requireAdmin, async (req, res) => {
    const hasExplicit = req.body && req.body.inStock !== undefined;
    if (hasExplicit) {
        if (typeof req.body.inStock !== 'boolean') {
            return res.status(400).json({ message: 'inStock must be a boolean.' });
        }
        const { data, error } = await supabase.from('menu_items')
            .update({ in_stock: req.body.inStock }).eq('id', req.params.id).select().maybeSingle();
        if (error) return res.status(500).json({ message: 'Error updating stock' });
        if (!data) return res.status(404).json({ message: 'Item not found' });
        return res.json({ message: 'Stock updated successfully', inStock: data.in_stock });
    }

    const { data: item, error: fetchError } = await supabase
        .from('menu_items').select('in_stock').eq('id', req.params.id).single();
    if (fetchError || !item) return res.status(404).json({ message: 'Item not found' });
    const { data, error } = await supabase.from('menu_items')
        .update({ in_stock: !item.in_stock }).eq('id', req.params.id).select().single();
    if (error) return res.status(500).json({ message: 'Error updating stock' });
    res.json({ message: 'Stock updated successfully', inStock: data.in_stock });
});

app.put('/api/menu/:id', ...requireAdmin, async (req, res) => {
    const { name, desc, price, time, veg, category, popular, icon } = req.body;
    if (!name || price === undefined || price === null || !category)
        return res.status(400).json({ message: 'name, price and category are required.' });
    const numPrice = Number(price);
    if (!Number.isFinite(numPrice) || numPrice < 0)
        return res.status(400).json({ message: 'Valid non-negative price is required.' });
    const { data, error } = await supabase.from('menu_items').update({
        name: String(name).trim(), description: String(desc || ''), price: numPrice,
        time: Number(time) || 5, veg: Boolean(veg), category: String(category), popular: Boolean(popular), icon: String(icon || '🍽️')
    }).eq('id', req.params.id).select().single();
    if (error) return res.status(500).json({ message: 'Error updating item: ' + error.message });
    res.json({ message: 'Item updated successfully!', item: { ...data, desc: data.description, inStock: data.in_stock } });
});

app.delete('/api/menu/:id', ...requireAdmin, async (req, res) => {
    const { error } = await supabase.from('menu_items').delete().eq('id', req.params.id);
    if (error) return res.status(500).json({ message: 'Error deleting item: ' + error.message });
    res.json({ message: 'Item deleted successfully!' });
});

// ==========================================
// AI CHAT PROXY
// ==========================================

function buildCanteenBotSystemPrompt(menuItems) {
    const menuList = (menuItems || []).map((item, idx) =>
        `${idx + 1}. ${item.name} Rs${item.price} ${item.time}min ${item.veg ? 'Veg' : 'NonVeg'} ${item.category}${item.popular ? ' Popular' : ''}${item.in_stock === false ? ' [OUT OF STOCK]' : ''}`
    ).join('\n');

    return 'You are CanteenBot, a friendly AI assistant for CanteenGo - a student canteen ordering app.\n' +
        'CANTEEN: Open Lunch 12-2PM weekdays. Avg wait 5 min.\n\n' +
        'CURRENT MENU:\n' + menuList + '\n\n' +
        'YOU HAVE ONE SPECIAL POWER — use it by returning a JSON action:\n\n' +
        'ADD TO CART:\n' +
        'If the user asks to add items to their cart (e.g. \'add 2 masala dosa\', \'I want vada pav\', \'add chai for me\'), respond with ONLY this JSON (no extra text):\n' +
        '{"action":"add_to_cart","items":["Masala Dosa","Masala Chai"],"quantities":[2,1]}\n\n' +
        'IMPORTANT RULES:\n' +
        '- For add_to_cart, return ONLY the raw JSON, nothing else.\n' +
        '- You CANNOT add, edit, or delete menu items. Only canteen admins can manage the menu.\n' +
        '- You can ONLY add items to the cart. You CANNOT place, submit or confirm orders. If the user asks to place/submit/confirm an order, tell them to click the \'My Order\' button themselves.\n' +
        '- For all other questions (menu info, recommendations, how to order, etc.), reply normally in friendly text with emojis.\n' +
        '- Keep normal answers short and helpful.';
}

function validateClientChatMessages(messages) {
    if (!Array.isArray(messages) || messages.length === 0) {
        return { error: 'Valid messages array required.' };
    }
    if (messages.length > 20) {
        return { error: 'Conversation history too long (max 20 messages).' };
    }
    const sanitized = [];
    for (const msg of messages) {
        if (!msg || typeof msg !== 'object') {
            return { error: 'Each message must be an object.' };
        }
        const role = msg.role;
        if (role !== 'user' && role !== 'assistant') {
            return { error: 'Only user and assistant message roles are permitted.' };
        }
        if (typeof msg.content !== 'string' || !msg.content.trim() || msg.content.length > 2000) {
            return { error: 'Message content must be a non-empty string up to 2000 characters.' };
        }
        sanitized.push({ role, content: msg.content.trim() });
    }
    return { messages: sanitized };
}

app.post('/api/ai/chat', aiLimiter, ...requireStudent, async (req, res) => {
    const validated = validateClientChatMessages(req.body && req.body.messages);
    if (validated.error) {
        return res.status(400).json({ error: { message: validated.error } });
    }

    const { data: menuData, error: menuError } = await supabase
        .from('menu_items')
        .select('id, name, price, time, veg, category, popular, in_stock')
        .order('id', { ascending: true });
    if (menuError) {
        return res.status(503).json({ error: { message: 'Menu service temporarily unavailable.' } });
    }

    const fullMessages = [
        { role: 'system', content: buildCanteenBotSystemPrompt(menuData || []) },
        ...validated.messages
    ];

    try {
        const response = await fetchFn('https://api.groq.com/openai/v1/chat/completions', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + process.env.GROQ_API_KEY
            },
            body: JSON.stringify({
                model: 'llama-3.3-70b-versatile',
                max_tokens: 500,
                messages: fullMessages
            }),
            signal: AbortSignal.timeout(15000)
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            return res.status(response.status).json({
                error: { message: (data && data.error && data.error.message) || 'AI service error' }
            });
        }
        res.json(data);
    } catch (err) {
        if (err && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
            return res.status(504).json({ error: { message: 'AI service timed out. Please try again.' } });
        }
        console.error('Groq proxy error:', err.message);
        res.status(502).json({ error: { message: 'AI service error' } });
    }
});

// ==========================================
// ADMIN LOGIN
// ==========================================

app.post('/api/admin/login', authLimiter, (req, res) => {
    const { username, password } = req.body;
    if (!process.env.ADMIN_USERNAME || !process.env.ADMIN_PASSWORD) {
        return res.status(500).json({ success: false, message: 'Admin credentials not configured.' });
    }
    const userOk = timingSafeEqualString(username, process.env.ADMIN_USERNAME);
    const passOk = timingSafeEqualString(password, process.env.ADMIN_PASSWORD);
    if (userOk && passOk) {
        const token = signAdminToken(process.env.ADMIN_USERNAME);
        return res.json({ success: true, token });
    }
    res.status(401).json({ success: false, message: 'Invalid credentials' });
});

// ==========================================
// ADMIN ORDERS
// ==========================================

function parseCursorPaginationParams(query) {
    const rawLimit = query.limit !== undefined ? Number(query.limit) : 200;
    if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 500) {
        return { error: 'limit must be an integer between 1 and 500.' };
    }

    const hasCreatedAt = query.cursorCreatedAt !== undefined && String(query.cursorCreatedAt).trim() !== '';
    const hasId = query.cursorId !== undefined && String(query.cursorId).trim() !== '';
    if (hasCreatedAt !== hasId) {
        return { error: 'Both cursorCreatedAt and cursorId are required together.' };
    }

    if (!hasCreatedAt) {
        return { limit: rawLimit, cursorCreatedAt: null, cursorId: null };
    }

    const cursorCreatedAt = String(query.cursorCreatedAt).trim();
    const cursorId = String(query.cursorId).trim();
    if (Number.isNaN(Date.parse(cursorCreatedAt))) {
        return { error: 'cursorCreatedAt must be a valid ISO timestamp.' };
    }
    if (!/^[a-zA-Z0-9_-]{1,100}$/.test(cursorId)) {
        return { error: 'cursorId contains invalid characters.' };
    }

    return { limit: rawLimit, cursorCreatedAt, cursorId };
}

function applyCursorPagination(qb, { limit, cursorCreatedAt, cursorId }) {
    let query = qb.order('created_at', { ascending: false }).order('id', { ascending: false });
    if (cursorCreatedAt && cursorId) {
        query = query.or(
            `created_at.lt.${cursorCreatedAt},and(created_at.eq.${cursorCreatedAt},id.lt.${cursorId})`
        );
    }
    return query.limit(limit);
}

app.get('/api/admin/orders', ...requireAdmin, async (req, res) => {
    const pagination = parseCursorPaginationParams(req.query || {});
    if (pagination.error) return res.status(400).json({ message: pagination.error });
    const { data, error } = await applyCursorPagination(
        supabase.from('orders').select('*'),
        pagination
    );
    if (error) return res.status(500).json({ message: 'Error fetching orders' });
    res.json(data);
});

// ==========================================
// GOOGLE AUTH
// ==========================================

app.post('/api/google-auth', authLimiter, async (req, res) => {
    const { credential } = req.body;
    if (!credential) return res.status(400).json({ message: 'Google credential is required.' });
    try {
        const ticket = await googleClient.verifyIdToken({
            idToken: credential,
            audience: process.env.GOOGLE_CLIENT_ID
        });
        const payload = ticket.getPayload();
        const email = String(payload.email || '').trim().toLowerCase();
        const name  = String(payload.name || '').trim();

        if (!email.endsWith('@gmail.com'))
            return res.status(403).json({ message: 'Only Gmail accounts are allowed.' });

        let { data: user } = await supabase.from('users').select('*').ilike('email', email).maybeSingle();
        if (!user) {
            const { data: newUser, error } = await supabase
                .from('users').insert([{ name, email, password: 'google-oauth' }]).select().single();
            if (error) return res.status(500).json({ message: 'Failed to create user.' });
            user = newUser;
        }
        const token = signStudentToken(user);
        res.status(200).json({
            message: 'Google sign-in successful!',
            token,
            email: user.email,
            name: user.name,
            studentRegNum: user.student_reg_num || null
        });
    } catch (err) {
        console.error('Google auth error:', err.message);
        res.status(401).json({ message: 'Invalid Google token.' });
    }
});

// ==========================================
// FORGOT PASSWORD — OTP
// ==========================================

// ── In-Memory Stores & Config ──
const otpStore = {};
const MAX_OTP_ATTEMPTS = 5;
const MAX_LOGIN_ATTEMPTS = 3;
const LOCKOUT_DURATION_MS = 3 * 60 * 1000; // 3 minutes
const loginAttempts = {}; // { email: { count, lockedUntil } }

function pruneExpiredAuthStores(now = Date.now()) {
    for (const key of Object.keys(otpStore)) {
        if (now > otpStore[key].expiresAt) delete otpStore[key];
    }
    for (const key of Object.keys(loginAttempts)) {
        const rec = loginAttempts[key];
        if (rec.lockedUntil && now >= rec.lockedUntil) delete loginAttempts[key];
    }
}

app.post('/api/forgot-password', otpLimiter, async (req, res) => {
    pruneExpiredAuthStores();
    const emailKey = String(req.body.email || '').trim().toLowerCase();
    if (!emailKey || !emailKey.endsWith('@gmail.com'))
        return res.status(400).json({ message: 'A valid Gmail address is required.' });

    const { data: user, error: dbError } = await supabase.from('users').select('id, email').ilike('email', emailKey).maybeSingle();
    if (dbError) return res.status(500).json({ message: 'Database error while looking up account.' });
    if (!user) return res.status(404).json({ message: 'No account found with this email.' });

    const otp = crypto.randomInt(100000, 1000000).toString();
    otpStore[emailKey] = { otp, expiresAt: Date.now() + 10 * 60 * 1000, attempts: 0, verified: false };

    try {
        await transporter.sendMail({
            from: `"CanteenGo" <${process.env.GMAIL_USER}>`,
            to: user.email,
            subject: 'CanteenGo — Your OTP for Password Reset',
            html: `
                <div style="font-family:Segoe UI,sans-serif;max-width:480px;margin:auto;background:#f9f9f9;border-radius:12px;overflow:hidden;">
                    <div style="background:#ff5722;padding:24px;text-align:center">
                        <h1 style="color:white;margin:0;font-size:24px">🍽️ CanteenGo</h1>
                    </div>
                    <div style="padding:32px;background:#fff">
                        <h2 style="color:#2f3640;margin-bottom:8px">Password Reset OTP</h2>
                        <p style="color:#636e72;margin-bottom:24px">Use the OTP below to reset your password. It expires in <strong>10 minutes</strong>.</p>
                        <div style="background:#f1f2f6;border-radius:12px;padding:20px;text-align:center;letter-spacing:12px;font-size:36px;font-weight:700;color:#ff5722">${otp}</div>
                        <p style="color:#b2bec3;font-size:12px;margin-top:20px">If you didn't request this, ignore this email.</p>
                    </div>
                </div>
            `
        });
        res.status(200).json({ message: 'OTP sent successfully!' });
    } catch (err) {
        delete otpStore[emailKey];
        console.error('Email send error:', err.message);
        res.status(500).json({ message: 'Failed to send OTP email.' });
    }
});

app.post('/api/verify-otp', otpLimiter, async (req, res) => {
    const emailKey = String(req.body.email || '').trim().toLowerCase();
    const otp = String(req.body.otp || '').trim();
    const record = otpStore[emailKey];
    if (!record) return res.status(400).json({ message: 'No OTP request found. Please request a new OTP.' });
    if (Date.now() > record.expiresAt) {
        delete otpStore[emailKey];
        return res.status(400).json({ message: 'OTP has expired. Please request a new one.' });
    }
    if (record.otp !== otp) {
        record.attempts += 1;
        if (record.attempts >= MAX_OTP_ATTEMPTS) {
            delete otpStore[emailKey];
            return res.status(429).json({ message: 'Too many incorrect OTP attempts. Please request a new OTP.' });
        }
        const remaining = MAX_OTP_ATTEMPTS - record.attempts;
        return res.status(400).json({ message: `Incorrect OTP. ${remaining} attempt${remaining > 1 ? 's' : ''} remaining.` });
    }
    record.verified = true;
    res.status(200).json({ message: 'OTP verified!' });
});

app.post('/api/reset-password', otpLimiter, async (req, res) => {
    const emailKey = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    const record = otpStore[emailKey];
    if (!record || !record.verified)
        return res.status(403).json({ message: 'OTP not verified. Please complete verification first.' });
    if (Date.now() > record.expiresAt) {
        delete otpStore[emailKey];
        return res.status(400).json({ message: 'OTP has expired. Please request a new one.' });
    }
    if (password.length < 6)
        return res.status(400).json({ message: 'Password must be at least 6 characters.' });

    const hashedPassword = await bcrypt.hash(password, 10);
    const { error } = await supabase.from('users').update({ password: hashedPassword }).ilike('email', emailKey);
    if (error) return res.status(500).json({ message: 'Failed to reset password.' });
    delete otpStore[emailKey];
    delete loginAttempts[emailKey];
    res.status(200).json({ message: 'Password reset successfully!' });
});

// ==========================================
// AUTH ROUTES
// ==========================================

app.post('/api/signup', authLimiter, async (req, res) => {
    const name = String(req.body.name || '').trim();
    const emailKey = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');

    if (!name || !emailKey || !password)
        return res.status(400).json({ message: 'Name, email, and password are required.' });
    if (!emailKey.endsWith('@gmail.com'))
        return res.status(400).json({ message: 'Only Gmail addresses (@gmail.com) are allowed.' });
    if (password.length < 6)
        return res.status(400).json({ message: 'Password must be at least 6 characters.' });

    const { data: existing, error: lookupError } = await supabase.from('users').select('id').ilike('email', emailKey).maybeSingle();
    if (lookupError) return res.status(503).json({ message: 'Database temporarily unavailable. Please try again.' });
    if (existing) return res.status(400).json({ message: 'Email already registered!' });

    const hashedPassword = await bcrypt.hash(password, 10);
    const { error } = await supabase.from('users').insert([{ name, email: emailKey, password: hashedPassword }]);
    if (error) return res.status(500).json({ message: 'Server error: ' + error.message });
    res.status(201).json({ message: 'Registration successful!' });
});

app.post('/api/login', authLimiter, async (req, res) => {
    pruneExpiredAuthStores();
    const emailKey = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');

    if (!emailKey || !password)
        return res.status(400).json({ message: 'Email and password are required.' });

    // Initialize attempt record if not present
    if (!loginAttempts[emailKey]) {
        loginAttempts[emailKey] = { count: 0, lockedUntil: null };
    }
    const record = loginAttempts[emailKey];

    // Check if account is currently locked out
    if (record.lockedUntil && Date.now() < record.lockedUntil) {
        const remainingMs = record.lockedUntil - Date.now();
        const remainingMinutes = Math.ceil(remainingMs / 60000);
        return res.status(429).json({
            message: `Too many failed attempts. Try again after ${remainingMinutes} minute${remainingMinutes > 1 ? 's' : ''}.`,
            locked: true,
            lockedUntil: record.lockedUntil,
            remainingAttempts: 0
        });
    }

    // If lockout has expired, reset
    if (record.lockedUntil && Date.now() >= record.lockedUntil) {
        record.count = 0;
        record.lockedUntil = null;
    }

    const { data: user, error } = await supabase.from('users').select('*').ilike('email', emailKey).maybeSingle();
    if (error) {
        return res.status(503).json({ message: 'Database temporarily unavailable. Please try again.' });
    }

    let passwordValid = false;
    if (user && user.password && !SENTINEL_PASSWORDS.has(user.password)) {
        if (isBcryptHash(user.password)) {
            passwordValid = await bcrypt.compare(password, user.password);
        } else {
            // Safe lazy migration for legacy plaintext passwords (excluding sentinel values)
            passwordValid = (user.password === password);
            if (passwordValid) {
                const hashedPassword = await bcrypt.hash(password, 10);
                await supabase.from('users').update({ password: hashedPassword }).eq('id', user.id);
            }
        }
    }

    if (!passwordValid) {
        record.count += 1;
        const attemptsLeft = MAX_LOGIN_ATTEMPTS - record.count;

        if (attemptsLeft <= 0) {
            record.lockedUntil = Date.now() + LOCKOUT_DURATION_MS;
            return res.status(429).json({
                message: 'Account locked! Too many wrong attempts. Try again after 3 minutes.',
                locked: true,
                lockedUntil: record.lockedUntil,
                remainingAttempts: 0
            });
        }

        const customMsg = (user && user.password === 'google-oauth')
            ? 'This account uses Google Sign-In. Please sign in with Google or reset your password.'
            : `Invalid email or password! ${attemptsLeft} attempt${attemptsLeft > 1 ? 's' : ''} remaining.`;

        return res.status(401).json({
            message: customMsg,
            locked: false,
            remainingAttempts: attemptsLeft
        });
    }

    // Successful login — clear attempts & issue JWT
    delete loginAttempts[emailKey];
    const token = signStudentToken(user);
    res.status(200).json({
        message: 'Login successful!',
        token,
        email: user.email,
        name: user.name,
        studentRegNum: user.student_reg_num || null
    });
});

app.post('/api/verify-id', ...requireStudent, async (req, res) => {
    const studentRegNum = String(req.body.studentRegNum || '').trim();
    if (studentRegNum.length !== 10) {
        return res.status(400).json({ message: 'Registration number must be exactly 10 characters.' });
    }
    const { error } = await supabase.from('users').update({ student_reg_num: studentRegNum }).ilike('email', req.user.email);
    if (error) return res.status(500).json({ message: 'Server error: ' + error.message });
    res.status(200).json({ message: 'ID Verified!' });
});

// ==========================================
// ORDER ROUTES
// ==========================================

// NOTE: In-memory idempotency cache prevents duplicate orders within a single server process.
// It does not deduplicate across server restarts or multiple horizontal instances.
const ORDER_IDEMPOTENCY_TTL_MS = 10 * 60 * 1000;
const MAX_IDEMPOTENCY_ENTRIES = 1000;
const orderIdempotencyCache = new Map();

function pruneIdempotencyCache(now = Date.now()) {
    for (const [k, entry] of orderIdempotencyCache.entries()) {
        if (now > entry.expiresAt) orderIdempotencyCache.delete(k);
    }
    while (orderIdempotencyCache.size >= MAX_IDEMPOTENCY_ENTRIES) {
        const oldestKey = orderIdempotencyCache.keys().next().value;
        if (!oldestKey) break;
        orderIdempotencyCache.delete(oldestKey);
    }
}

const ALLOWED_STATUS_TRANSITIONS = {
    Pending: ['Approved', 'Rejected'],
    Approved: ['Rejected']
};

app.post('/api/orders', ...requireStudent, async (req, res) => {
    const studentEmail = req.user.email;
    const { studentRegNum, items } = req.body;

    if (!Array.isArray(items) || items.length === 0) {
        return res.status(400).json({ message: 'Order must contain at least one item.' });
    }

    const rawIdemKey = String(req.headers['idempotency-key'] || '').trim();
    const hasIdemKey = rawIdemKey.length > 0;
    const cacheKey = hasIdemKey ? `${studentEmail}::${rawIdemKey}` : null;
    const payloadHash = hasIdemKey
        ? crypto.createHash('sha256').update(JSON.stringify({ studentRegNum: studentRegNum || null, items })).digest('hex')
        : null;

    if (cacheKey) {
        pruneIdempotencyCache();
        const existingEntry = orderIdempotencyCache.get(cacheKey);
        if (existingEntry) {
            if (existingEntry.payloadHash !== payloadHash) {
                return res.status(409).json({ message: 'Idempotency-Key cannot be reused with a different order payload.' });
            }
            if (existingEntry.promise) {
                const resolved = await existingEntry.promise;
                return res.status(resolved.status).json(resolved.body);
            }
            return res.status(existingEntry.result.status).json(existingEntry.result.body);
        }
    }

    const createOrderWork = (async () => {
        // Fetch authoritative menu items from database (never trust client prices)
        const { data: menuData, error: menuError } = await supabase.from('menu_items').select('id, name, price, in_stock');
        if (menuError || !menuData) {
            return { status: 500, body: { message: 'Failed to validate menu items.' }, cacheable: false };
        }

        const verifiedItems = [];
        let computedTotal = 0;

        for (const reqItem of items) {
            const qty = Number(reqItem.qty);
            if (!Number.isInteger(qty) || qty <= 0 || qty > 50) {
                return { status: 400, body: { message: 'Invalid item quantity.' }, cacheable: false };
            }
            const dbItem = reqItem.id !== undefined
                ? menuData.find(m => m.id === Number(reqItem.id))
                : menuData.find(m => m.name === reqItem.name);

            if (!dbItem) {
                return { status: 400, body: { message: 'One or more menu items do not exist.' }, cacheable: false };
            }
            if (dbItem.in_stock === false) {
                return { status: 400, body: { message: `${dbItem.name} is currently out of stock.` }, cacheable: false };
            }
            verifiedItems.push({ id: dbItem.id, name: dbItem.name, price: dbItem.price, qty });
            computedTotal += dbItem.price * qty;
        }

        const { data: existingUser } = await supabase
            .from('users').select('id, student_reg_num').ilike('email', studentEmail).maybeSingle();

        const regNum = String(studentRegNum || existingUser?.student_reg_num || 'Not Verified').trim();
        const totalDisplay = '\u20B9' + computedTotal;

        const { data: order, error } = await supabase
            .from('orders')
            .insert([{ student_email: studentEmail, student_reg_num: regNum, items: verifiedItems, total: totalDisplay, status: 'Pending' }])
            .select().single();

        if (error) return { status: 500, body: { message: 'Server error: ' + error.message }, cacheable: false };
        return { status: 200, body: { message: 'Order placed!', orderId: order.id, total: totalDisplay }, cacheable: true };
    })();

    if (cacheKey) {
        orderIdempotencyCache.set(cacheKey, {
            payloadHash,
            expiresAt: Date.now() + ORDER_IDEMPOTENCY_TTL_MS,
            promise: createOrderWork,
            result: null
        });
    }

    const result = await createOrderWork;
    if (cacheKey) {
        if (result.cacheable) {
            orderIdempotencyCache.set(cacheKey, {
                payloadHash,
                expiresAt: Date.now() + ORDER_IDEMPOTENCY_TTL_MS,
                promise: null,
                result: { status: result.status, body: result.body }
            });
        } else {
            orderIdempotencyCache.delete(cacheKey);
        }
    }

    res.status(result.status).json(result.body);
});

app.patch('/api/orders/:id/status', ...requireAdmin, async (req, res) => {
    const { status } = req.body;
    if (!status || !['Approved', 'Rejected'].includes(status))
        return res.status(400).json({ message: 'Invalid status value. Admin status updates only allow Approved or Rejected.' });

    const { data: existing, error: fetchError } = await supabase
        .from('orders').select('id, status').eq('id', req.params.id).maybeSingle();
    if (fetchError) return res.status(500).json({ message: 'Error looking up order.' });
    if (!existing) return res.status(404).json({ message: 'Order not found.' });

    const allowedNext = ALLOWED_STATUS_TRANSITIONS[existing.status] || [];
    if (!allowedNext.includes(status)) {
        return res.status(409).json({
            message: `Invalid status transition from "${existing.status}" to "${status}".`
        });
    }

    // Conditional update prevents concurrent admins from overwriting each other's changes
    const { data, error } = await supabase
        .from('orders').update({ status }).eq('id', req.params.id).eq('status', existing.status).select().maybeSingle();
    if (error) return res.status(500).json({ message: 'Error updating order status.' });
    if (!data) return res.status(409).json({ message: 'Order status was updated concurrently. Please refresh.' });
    res.json({ message: 'Order status updated to ' + status, order: data });
});

app.get('/api/orders/:id/status', ...requireStudent, async (req, res) => {
    const { data: order, error } = await supabase
        .from('orders').select('status, student_email').eq('id', req.params.id).single();
    if (error || !order) return res.status(404).json({ status: 'Not Found' });
    if (String(order.student_email || '').toLowerCase() !== req.user.email) {
        return res.status(403).json({ message: 'Forbidden: you do not own this order.' });
    }
    res.json({ status: order.status });
});

app.post('/api/orders/:id/payment-done', ...requireStudent, async (req, res) => {
    const { data: existingOrder, error: fetchErr } = await supabase
        .from('orders').select('*').eq('id', req.params.id).single();
    if (fetchErr || !existingOrder) return res.status(404).json({ message: 'Order not found' });

    if (String(existingOrder.student_email || '').toLowerCase() !== req.user.email) {
        return res.status(403).json({ message: 'Forbidden: you do not own this order.' });
    }
    if (existingOrder.status !== 'Approved') {
        return res.status(400).json({
            message: `Payment cannot be completed for an order with status "${existingOrder.status}". Order must be Approved first.`
        });
    }

    let tokenNumber = '';
    const { count: baseCount } = await supabase
        .from('orders').select('*', { count: 'exact', head: true });
    let attempts = 0;
    while (!tokenNumber && attempts < 20) {
        attempts++;
        const candidate = 'TKN-' + String((baseCount || 0) + attempts).padStart(4, '0');
        const { data: existing } = await supabase
            .from('orders').select('id').eq('token_number', candidate).maybeSingle();
        if (!existing) tokenNumber = candidate;
    }
    if (!tokenNumber) tokenNumber = 'TKN-' + Date.now().toString().slice(-6);

    const { data: order, error } = await supabase
        .from('orders').update({ status: 'Paid', token_number: tokenNumber })
        .eq('id', req.params.id).select().single();

    if (error || !order) return res.status(404).json({ message: 'Order not found' });

    const orderDetails = order.items.map(i =>
        `<tr>
            <td style="padding:8px 12px;border-bottom:1px solid #eee">${escapeHtml(i.qty)}x ${escapeHtml(i.name)}</td>
            <td style="padding:8px 12px;border-bottom:1px solid #eee;text-align:right">₹${escapeHtml(i.price * i.qty)}</td>
        </tr>`
    ).join('');

    transporter.sendMail({
        from: `"CanteenGo" <${process.env.GMAIL_USER}>`,
        to: order.student_email,
        subject: `✅ Demo Payment Confirmed — Your Token: ${tokenNumber}`,
        html: `
        <div style="font-family:Segoe UI,sans-serif;max-width:500px;margin:auto;background:#f9f9f9;border-radius:12px;overflow:hidden;">
            <div style="background:#ff5722;padding:24px;text-align:center">
                <h1 style="color:white;margin:0;font-size:26px">🍽️ CanteenGo</h1>
                <p style="color:#ffe0d6;margin:6px 0 0;font-size:14px">Simulated Demo Payment Confirmed</p>
            </div>
            <div style="padding:32px;background:#fff">
                <p style="color:#333;font-size:15px">Hi <strong>${escapeHtml(order.student_email)}</strong>,</p>
                <p style="color:#555">Your simulated demo payment was recorded. Show this token at the counter to collect your food.</p>
                <div style="background:#fff3e0;border:2px dashed #ff5722;border-radius:12px;padding:20px;text-align:center;margin:24px 0">
                    <p style="color:#888;font-size:12px;margin:0 0 6px;text-transform:uppercase;letter-spacing:1px">Your Token Number</p>
                    <h2 style="color:#ff5722;font-size:42px;margin:0;letter-spacing:6px;font-weight:900">${escapeHtml(tokenNumber)}</h2>
                </div>
                <p style="color:#555;font-weight:600;margin-bottom:8px">Items Ordered:</p>
                <table style="width:100%;border-collapse:collapse;background:#f9f9f9;border-radius:8px;overflow:hidden">
                    ${orderDetails}
                    <tr style="background:#fff3e0">
                        <td style="padding:10px 12px;font-weight:700;color:#333">Total (Simulated)</td>
                        <td style="padding:10px 12px;font-weight:700;color:#ff5722;text-align:right">${escapeHtml(order.total)}</td>
                    </tr>
                </table>
                <p style="color:#888;font-size:13px;margin-top:24px">📌 Walk up to the canteen counter and show your token number. The staff will hand you your food!</p>
                <p style="color:#b2bec3;font-size:11px;margin-top:16px">Reg No: ${escapeHtml(order.student_reg_num)}</p>
            </div>
        </div>
        `
    }, (err) => { if (err) console.error('Token email error:', err.message); });

    res.status(200).json({
        message: 'Simulated demo payment confirmed!',
        simulatedPayment: true,
        paymentMode: 'SIMULATED_DEMO',
        tokenNumber
    });
});

app.patch('/api/orders/:id/collected', ...requireAdmin, async (req, res) => {
    const { data: existing, error: fetchError } = await supabase
        .from('orders').select('id, status').eq('id', req.params.id).maybeSingle();
    if (fetchError) return res.status(500).json({ message: 'Error looking up order' });
    if (!existing) return res.status(404).json({ message: 'Order not found' });
    if (existing.status !== 'Paid') {
        return res.status(409).json({ message: `Only Paid orders can be marked as Collected (current status: ${existing.status}).` });
    }

    const { data, error } = await supabase
        .from('orders').update({ status: 'Collected' }).eq('id', req.params.id).eq('status', 'Paid').select().maybeSingle();
    if (error) return res.status(500).json({ message: 'Error marking order as collected' });
    if (!data) return res.status(409).json({ message: 'Order was updated concurrently. Please refresh.' });
    res.json({ message: 'Order marked as collected', order: data });
});

app.get('/api/admin/tokens', ...requireAdmin, async (req, res) => {
    const pagination = parseCursorPaginationParams(req.query || {});
    if (pagination.error) return res.status(400).json({ message: pagination.error });
    const { data, error } = await applyCursorPagination(
        supabase.from('orders').select('*').in('status', ['Paid', 'Collected']),
        pagination
    );
    if (error) return res.status(500).json({ message: 'Error fetching tokens' });
    res.json(data);
});
app.get('/ping', async (req, res) => {
    const { error } = await supabase.from('menu_items').select('id').limit(1);
    if (error) return res.status(503).json({ status: 'error', message: 'Database unavailable' });
    res.send('pong');
});
// ==========================================
// START SERVER & GRACEFUL SHUTDOWN
// ==========================================
function createGracefulShutdownHandler(httpServer, options = {}) {
    const exitFn = typeof options.exitFn === 'function' ? options.exitFn : process.exit;
    const logger = options.logger || console;
    const timeoutMs = typeof options.timeoutMs === 'number' ? options.timeoutMs : 10000;
    let shuttingDown = false;

    return function shutdown(signal, exitCode = 0) {
        if (shuttingDown) return;
        shuttingDown = true;
        const finalExitCode = Number.isInteger(exitCode) ? exitCode : 0;
        logger.log(`🛑 Received ${signal || 'shutdown'}. Closing HTTP server gracefully...`);

        const forceTimer = setTimeout(() => {
            logger.error('⏱️ Graceful shutdown timed out; forcing exit.');
            exitFn(1);
        }, timeoutMs);
        if (forceTimer && typeof forceTimer.unref === 'function') {
            forceTimer.unref();
        }

        if (!httpServer || typeof httpServer.close !== 'function') {
            clearTimeout(forceTimer);
            exitFn(finalExitCode);
            return;
        }

        httpServer.close((err) => {
            clearTimeout(forceTimer);
            if (err) {
                logger.error('❌ Error during server close:', err.message);
                exitFn(1);
                return;
            }
            logger.log('✅ HTTP server closed cleanly.');
            exitFn(finalExitCode);
        });
    };
}

async function startServer() {
    await seedMenuItems();
    const httpServer = app.listen(PORT, () => console.log(`🚀 Server running on http://localhost:${PORT}`));
    const shutdown = createGracefulShutdownHandler(httpServer);
    process.on('SIGTERM', () => shutdown('SIGTERM', 0));
    process.on('SIGINT', () => shutdown('SIGINT', 0));
    process.on('unhandledRejection', (err) => {
        console.error('❌ Unhandled promise rejection:', err && err.message ? err.message : 'Unknown error');
        shutdown('unhandledRejection', 1);
    });
    process.on('uncaughtException', (err) => {
        console.error('❌ Uncaught exception:', err && err.message ? err.message : 'Unknown error');
        shutdown('uncaughtException', 1);
    });
    return httpServer;
}
if (process.env.TELEGRAM_BOT_TOKEN) {
    app.post(`/bot${process.env.TELEGRAM_BOT_TOKEN}`, (req, res) => {
        const expectedSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
        if (!expectedSecret) {
            if (process.env.NODE_ENV === 'production') {
                return res.status(503).json({ message: 'Telegram webhook secret is not configured.' });
            }
        } else {
            const provided = String(req.headers['x-telegram-bot-api-secret-token'] || '');
            if (!timingSafeEqualString(provided, expectedSecret)) {
                return res.sendStatus(403);
            }
        }
        bot.processUpdate(req.body);
        res.sendStatus(200);
    });
}
if (require.main === module) {
    startServer();
}

module.exports = {
    app,
    startServer,
    setDependencies,
    createGracefulShutdownHandler,
    isBcryptHash,
    timingSafeEqualString,
    escapeHtml,
    signStudentToken,
    signAdminToken,
    SENTINEL_PASSWORDS
};