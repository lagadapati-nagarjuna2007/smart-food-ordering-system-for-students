// ============================================================
// CanteenGo — Admin Panel Script
// ============================================================

const SERVER = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1'
    ? 'http://localhost:3000'
    : 'https://smart-food-ordering-system-for-students-sm2n.onrender.com';

function escapeHtml(str) {
    return String(str == null ? '' : str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function forceAdminLogout() {
    sessionStorage.removeItem('adminToken');
    document.getElementById('admin-layout').style.display = 'none';
    document.getElementById('login-screen').style.display = 'flex';
}

async function adminFetch(url, options) {
    var opts = options ? Object.assign({}, options) : {};
    var token = sessionStorage.getItem('adminToken');
    if (!token) {
        forceAdminLogout();
        throw new Error('Admin not authenticated');
    }
    opts.headers = Object.assign({}, opts.headers || {}, {
        'Authorization': 'Bearer ' + token
    });
    var res = await fetch(url, opts);
    if (res.status === 401 || res.status === 403) {
        forceAdminLogout();
        showToast('Admin session expired. Please log in again.', 'error');
        throw new Error('Admin session expired');
    }
    return res;
}

// Wake up Render server on page load (prevents cold-start delay)
fetch(SERVER + '/api/config').catch(() => {});

// Admin credentials verified server-side

// State
var allMenuItems  = [];
var allOrders     = [];
var editingItemId = null;   // null = adding new, number = editing existing
var deletingItemId = null;

// Auto icon state (per modal open)
var iconAutoState = {
    lastAppliedIcon: null
};

// Modal controllers (focus trap, Escape close, focus restore)
var a11y = window.CanteenA11y || null;
var itemModalCtrl = a11y ? a11y.createModalController({ overlay: document.getElementById('item-modal'), closeOnEscape: true, closeOnBackdrop: true }) : null;
var orderModalCtrl = a11y ? a11y.createModalController({ overlay: document.getElementById('order-modal'), closeOnEscape: true, closeOnBackdrop: true }) : null;
var deleteModalCtrl = a11y ? a11y.createModalController({ overlay: document.getElementById('delete-modal'), closeOnEscape: true, closeOnBackdrop: true }) : null;

function guessIconFromName(name) {
    var text = (name || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!text) return '🍽️';

    var rules = [
        { test: /\b(biryani|biriyani|pulav|pulao)\b/, icon: '🍛' },
        { test: /\b(mutton|lamb|goat)\b/, icon: '🍖' },
        { test: /\b(chicken)\b/, icon: '🍗' },
        { test: /\b(fish|prawn|shrimp)\b/, icon: '🐟' },
        { test: /\b(egg)\b/, icon: '🥚' },
        { test: /\b(dosa)\b/, icon: '🥞' },
        { test: /\b(idli)\b/, icon: '🍚' },
        { test: /\b(noodle|noodles|ramen|chowmein)\b/, icon: '🍜' },
        { test: /\b(fried rice|rice)\b/, icon: '🍚' },
        { test: /\b(paneer|cheese)\b/, icon: '🧀' },
        { test: /\b(paratha|roti|chapati|naan)\b/, icon: '🫓' },
        { test: /\b(burger|sandwich)\b/, icon: '🍔' },
        { test: /\b(pizza)\b/, icon: '🍕' },
        { test: /\b(samosa|puff|pakoda|bajji|vada)\b/, icon: '🥟' },
        { test: /\b(chai|tea)\b/, icon: '☕' },
        { test: /\b(cold coffee|coffee|milkshake|lassi|smoothie|shake)\b/, icon: '🧋' },
        { test: /\b(soda|lime|lemon)\b/, icon: '🥤' },
        { test: /\b(ice cream)\b/, icon: '🍨' },
        { test: /\b(cake|pastry)\b/, icon: '🍰' },
        { test: /\b(salad)\b/, icon: '🥗' }
    ];

    for (var i = 0; i < rules.length; i++) {
        if (rules[i].test.test(text)) return rules[i].icon;
    }
    return '🍽️';
}

function parseRupees(value) {
    if (typeof value === 'number' && isFinite(value)) return value;
    if (typeof value !== 'string') return 0;
    var match = value.replace(/,/g, '').match(/-?\d+(?:\.\d+)?/);
    if (!match) return 0;
    var num = Number(match[0]);
    return isFinite(num) ? num : 0;
}

function formatRupees(amount) {
    var n = Number(amount);
    if (!isFinite(n)) n = 0;
    // Keep it simple: show as integer rupees
    var rounded = Math.round(n);
    return '₹' + rounded.toLocaleString('en-IN');
}

function maybeAutoFillIcon() {
    var nameInput = document.getElementById('f-name');
    var iconInput = document.getElementById('f-icon');
    if (!nameInput || !iconInput) return;

    var name = nameInput.value.trim();
    var guessed = guessIconFromName(name);
    var currentIcon = (iconInput.value || '').trim();
    var treatAsAuto = !currentIcon || (iconAutoState.lastAppliedIcon && currentIcon === iconAutoState.lastAppliedIcon);

    if (name && treatAsAuto) {
        iconInput.value = guessed;
        iconAutoState.lastAppliedIcon = guessed;
    }
}

// ============================================================
// 1. LOGIN
// ============================================================
document.getElementById('admin-login-btn').addEventListener('click', handleLogin);
document.getElementById('admin-pass').addEventListener('keypress', function(e) {
    if (e.key === 'Enter') handleLogin();
});

async function handleLogin() {
    var user = document.getElementById('admin-user').value.trim();
    var pass = document.getElementById('admin-pass').value;
    var err  = document.getElementById('login-error');
    var btn  = document.getElementById('admin-login-btn');

    if (!user || !pass) {
        err.style.display = 'block';
        document.getElementById(!user ? 'admin-user' : 'admin-pass').focus();
        return;
    }

    btn.textContent = 'Logging in...';
    btn.disabled = true;

    try {
        var res = await fetch(SERVER + '/api/admin/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: user, password: pass })
        });
        var data = await res.json();
        if (res.ok && data.success && data.token) {
            sessionStorage.setItem('adminToken', data.token);
            document.getElementById('login-screen').style.display = 'none';
            document.getElementById('admin-layout').style.display = 'flex';
            err.style.display = 'none';
            initAdmin();
        } else {
            err.style.display = 'block';
            document.getElementById('admin-pass').value = '';
        }
    } catch (e) {
        err.style.display = 'block';
    }

    btn.textContent = 'Login';
    btn.disabled = false;
}

// Auto-login if session exists
if (sessionStorage.getItem('adminToken')) {
    document.getElementById('login-screen').style.display  = 'none';
    document.getElementById('admin-layout').style.display  = 'flex';
    initAdmin();
}

document.getElementById('admin-logout-btn').addEventListener('click', function() {
    sessionStorage.removeItem('adminToken');
    location.reload();
});

// ============================================================
// 2. TAB NAVIGATION
// ============================================================
document.querySelectorAll('.nav-item').forEach(function(item) {
    item.addEventListener('click', function() {
        switchTab(this.getAttribute('data-tab'));
    });
});

function switchTab(tab) {
    document.querySelectorAll('.nav-item').forEach(function(n) { n.classList.remove('active'); });
    document.querySelectorAll('.tab-page').forEach(function(p) { p.classList.remove('active'); });

    document.querySelector('[data-tab="' + tab + '"]').classList.add('active');
    document.getElementById('tab-' + tab).classList.add('active');

    if (tab === 'menu')      loadMenuItems();
    if (tab === 'orders')    loadOrders();
    if (tab === 'tokens')    loadTokens();
    if (tab === 'dashboard') loadDashboard();
}

// ============================================================
// 3. INIT
// ============================================================
function initAdmin() {
    loadDashboard().then(function() {
        renderMenuTable(allMenuItems);
    });
}

// ============================================================
// 4. DASHBOARD
// ============================================================
async function loadDashboard() {
    try {
        // Load menu count
        var menuRes = await fetch(SERVER + '/api/menu');
        var menuData = await menuRes.json();
        if (!menuRes.ok || !Array.isArray(menuData)) throw new Error('Failed to fetch menu');
        allMenuItems = menuData;
        document.getElementById('stat-menu-count').textContent = menuData.length;

        // Load orders (cursor-paginated)
        var ordersRes = await adminFetch(SERVER + '/api/admin/orders?limit=200');
        var ordersData = await ordersRes.json();
        if (!ordersRes.ok || !Array.isArray(ordersData)) throw new Error('Failed to fetch orders');
        allOrders = ordersData;

        document.getElementById('stat-total-orders').textContent   = ordersData.length;
        document.getElementById('stat-pending-orders').textContent = ordersData.filter(o => o.status === 'Pending').length;
        var paidOrders = ordersData.filter(o => o.status === 'Paid' || o.status === 'Collected');
        document.getElementById('stat-paid-orders').textContent    = paidOrders.length;

        var incomeEl = document.getElementById('stat-total-income');
        if (incomeEl) {
            var totalIncome = paidOrders.reduce(function(sum, o) {
                return sum + parseRupees(o.total);
            }, 0);
            incomeEl.textContent = formatRupees(totalIncome);
        }

        // Recent orders removed from dashboard

    } catch (err) {
        console.error('Dashboard load error:', err);
        showToast('Could not connect to server', 'error');
    }
}

// ============================================================
// 5. MENU MANAGEMENT
// ============================================================
async function loadMenuItems() {
    document.getElementById('menu-table-body').innerHTML =
        '<tr class="loading-row"><td colspan="8"><i class="fas fa-spinner fa-spin"></i> Loading...</td></tr>';
    try {
        var res  = await fetch(SERVER + '/api/menu');
        var data = await res.json();
        if (!res.ok || !Array.isArray(data)) throw new Error('Failed to load menu');
        allMenuItems = data;
        renderMenuTable(allMenuItems);
    } catch (err) {
        document.getElementById('menu-table-body').innerHTML =
            '<tr class="empty-row"><td colspan="8">❌ Failed to load menu. Is the server running?</td></tr>';
    }
}

function renderMenuTable(items) {
    document.getElementById('menu-count-label').textContent = items.length + ' Items';
    var tbody = document.getElementById('menu-table-body');
    if (items.length === 0) {
        tbody.innerHTML = '<tr class="empty-row"><td colspan="8">No items found.</td></tr>';
        return;
    }
    tbody.innerHTML = items.map(function(item) {
        var safeId = Number(item.id);
        return '<tr>' +
            '<td class="item-icon-cell">' + escapeHtml(item.icon) + '</td>' +
            '<td><span class="item-name">' + escapeHtml(item.name) + '</span></td>' +
            '<td><span class="badge badge-cat">' + escapeHtml(item.category) + '</span></td>' +
            '<td><strong style="color:#c0caf5">₹' + escapeHtml(item.price) + '</strong></td>' +
            '<td>' + escapeHtml(item.time) + ' min</td>' +
            '<td><span class="badge ' + (item.veg ? 'badge-veg' : 'badge-nonveg') + '">' +
                (item.veg ? '🌿 Veg' : '🍗 Non-Veg') + '</span></td>' +
            '<td>' +
                '<label class="toggle-switch">' +
                    '<input type="checkbox" class="js-toggle-stock" data-id="' + safeId + '" ' + (item.inStock ? 'checked' : '') + '>' +
                    '<span class="toggle-slider"></span>' +
                '</label>' +
            '</td>' +
            '<td>' +
                '<div class="actions-cell">' +
                    '<button class="btn-edit" data-action="edit" data-id="' + safeId + '" aria-label="Edit ' + escapeHtml(item.name) + '"><i class="fas fa-pen" aria-hidden="true"></i> Edit</button>' +
                    '<button class="btn-danger" data-action="delete" data-id="' + safeId + '" aria-label="Delete ' + escapeHtml(item.name) + '"><i class="fas fa-trash" aria-hidden="true"></i></button>' +
                '</div>' +
            '</td>' +
        '</tr>';
    }).join('');
}

document.getElementById('menu-table-body').addEventListener('change', function(e) {
    var checkbox = e.target.closest('.js-toggle-stock');
    if (!checkbox) return;
    toggleStock(Number(checkbox.getAttribute('data-id')), checkbox);
});

document.getElementById('menu-table-body').addEventListener('click', function(e) {
    var btn = e.target.closest('button[data-action]');
    if (!btn) return;
    var itemId = Number(btn.getAttribute('data-id'));
    var action = btn.getAttribute('data-action');
    if (action === 'edit') openEditModal(itemId, btn);
    if (action === 'delete') openDeleteModal(itemId, btn);
});

// Toggle stock directly from table
async function toggleStock(itemId, checkbox) {
    try {
        var res = await adminFetch(SERVER + '/api/menu/' + itemId + '/toggle-stock', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ inStock: Boolean(checkbox.checked) })
        });
        var data = await res.json();
        if (!res.ok) throw new Error(data.message || 'Failed to update stock');
        checkbox.checked = Boolean(data.inStock);
        showToast(data.inStock ? '✅ Item marked In Stock' : '🔴 Item marked Out of Stock', 'success');
    } catch (err) {
        checkbox.checked = !checkbox.checked; // revert on failure
        showToast('Failed to update stock', 'error');
    }
}

// ── ADD ITEM MODAL ──
document.getElementById('add-item-btn').addEventListener('click', function() {
    editingItemId = null;
    clearForm();
    iconAutoState.lastAppliedIcon = null;
    document.getElementById('modal-title').textContent = 'Add New Item';
    document.getElementById('save-item-btn').innerHTML = '<i class="fas fa-plus"></i> Add Item';
    if (itemModalCtrl) itemModalCtrl.open(this);
    else document.getElementById('item-modal').classList.add('open');
});

document.getElementById('close-item-modal').addEventListener('click', closeItemModal);
document.getElementById('cancel-item-btn').addEventListener('click', closeItemModal);
function closeItemModal() {
    if (itemModalCtrl) itemModalCtrl.close();
    else document.getElementById('item-modal').classList.remove('open');
}

// ── EDIT ITEM MODAL ──
function openEditModal(itemId, triggerEl) {
    var item = allMenuItems.find(function(i) { return i.id === itemId; });
    if (!item) return;
    editingItemId = itemId;

    document.getElementById('f-name').value     = item.name;
    document.getElementById('f-icon').value     = item.icon;
    document.getElementById('f-desc').value     = item.desc || '';
    document.getElementById('f-price').value    = item.price;
    document.getElementById('f-time').value     = item.time;
    document.getElementById('f-category').value = item.category;
    document.getElementById('f-veg').value      = String(item.veg);
    document.getElementById('f-popular').value  = String(item.popular);

    document.getElementById('modal-title').textContent    = 'Edit Item';
    document.getElementById('save-item-btn').innerHTML    = '<i class="fas fa-save"></i> Save Changes';
    if (itemModalCtrl) itemModalCtrl.open(triggerEl);
    else document.getElementById('item-modal').classList.add('open');

    // Only treat existing icon as auto if it matches the current guess.
    var guessed = guessIconFromName(item.name);
    var existingIcon = (item.icon || '').trim();
    iconAutoState.lastAppliedIcon = existingIcon && existingIcon === guessed ? existingIcon : null;
}

function clearForm() {
    ['f-name','f-icon','f-desc','f-price','f-time'].forEach(function(id) {
        document.getElementById(id).value = '';
    });
    document.getElementById('f-category').value = 'Breakfast';
    document.getElementById('f-veg').value       = 'true';
    document.getElementById('f-popular').value   = 'false';
}

// Auto-pick icon while typing name (does not override manual icon edits)
(function wireAutoIcon() {
    var nameInput = document.getElementById('f-name');
    var iconInput = document.getElementById('f-icon');
    if (!nameInput || !iconInput) return;

    nameInput.addEventListener('input', maybeAutoFillIcon);
    nameInput.addEventListener('blur', maybeAutoFillIcon);

    iconInput.addEventListener('input', function() {
        var current = (iconInput.value || '').trim();
        if (!current) {
            iconAutoState.lastAppliedIcon = null;
            // If icon was cleared, refill immediately (if name exists)
            maybeAutoFillIcon();
        }
    });
})();

// ── SAVE ITEM (Add or Edit) ──
document.getElementById('save-item-btn').addEventListener('click', async function() {
    var name     = document.getElementById('f-name').value.trim();
    var icon     = document.getElementById('f-icon').value.trim();
    var desc     = document.getElementById('f-desc').value.trim();
    var price    = document.getElementById('f-price').value;
    var time     = document.getElementById('f-time').value;
    var category = document.getElementById('f-category').value;
    var veg      = document.getElementById('f-veg').value === 'true';
    var popular  = document.getElementById('f-popular').value === 'true';

    if (!name || !price || !category) {
        showToast('Name, price and category are required', 'error');
        document.getElementById(!name ? 'f-name' : (!price ? 'f-price' : 'f-category')).focus();
        return;
    }

    var payload = { name, desc, price: Number(price), time: Number(time) || 5, veg, category, popular, icon: icon || guessIconFromName(name) || '🍽️' };
    var btn = document.getElementById('save-item-btn');
    btn.disabled = true;
    btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Saving...';

    try {
        var res, data;
        if (editingItemId !== null) {
            // EDIT existing item
            res  = await adminFetch(SERVER + '/api/menu/' + editingItemId, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
        } else {
            // ADD new item
            res  = await adminFetch(SERVER + '/api/menu', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
        }
        data = await res.json();
        if (res.ok) {
            showToast(editingItemId !== null ? '✅ Item updated!' : '✅ Item added!', 'success');
            closeItemModal();
            loadMenuItems();
            loadDashboard();
        } else {
            showToast(data.message || 'Something went wrong', 'error');
        }
    } catch (err) {
        showToast('Server error', 'error');
    }

    btn.disabled = false;
    btn.innerHTML = '<i class="fas fa-save"></i> Save Item';
});

// ── DELETE ITEM ──
function openDeleteModal(itemId, triggerEl) {
    var item = allMenuItems.find(function(i) { return i.id === itemId; });
    deletingItemId = itemId;
    document.getElementById('delete-item-name').textContent = item ? item.name : '';
    if (deleteModalCtrl) deleteModalCtrl.open(triggerEl);
    else document.getElementById('delete-modal').classList.add('open');
}
document.getElementById('cancel-delete-btn').addEventListener('click', function() {
    if (deleteModalCtrl) deleteModalCtrl.close();
    else document.getElementById('delete-modal').classList.remove('open');
});
document.getElementById('confirm-delete-btn').addEventListener('click', async function() {
    if (!deletingItemId) return;
    try {
        var res = await adminFetch(SERVER + '/api/menu/' + deletingItemId, { method: 'DELETE' });
        var data = await res.json();
        if (res.ok) {
            showToast('🗑️ Item deleted!', 'success');
            if (deleteModalCtrl) deleteModalCtrl.close();
            else document.getElementById('delete-modal').classList.remove('open');
            loadMenuItems();
            loadDashboard();
        } else {
            showToast(data.message || 'Delete failed', 'error');
        }
    } catch (err) {
        showToast('Server error', 'error');
    }
});

// ============================================================
// 6. ORDERS
// ============================================================
var ADMIN_PAGE_LIMIT = 200;

function buildCursorQuery(limit, existingRows) {
    var qs = '?limit=' + limit;
    if (existingRows && existingRows.length > 0) {
        var last = existingRows[existingRows.length - 1];
        if (last && last.created_at && last.id) {
            qs += '&cursorCreatedAt=' + encodeURIComponent(last.created_at) + '&cursorId=' + encodeURIComponent(last.id);
        }
    }
    return qs;
}

function appendUniqueById(existing, incoming) {
    var seen = {};
    existing.forEach(function(item) { seen[item.id] = true; });
    return existing.concat(incoming.filter(function(item) { return !seen[item.id]; }));
}

async function loadOrders(append) {
    if (!append) {
        document.getElementById('orders-table-body').innerHTML =
            '<tr class="loading-row"><td colspan="7"><i class="fas fa-spinner fa-spin"></i> Loading...</td></tr>';
    }
    try {
        var qs = append ? buildCursorQuery(ADMIN_PAGE_LIMIT, allOrders) : ('?limit=' + ADMIN_PAGE_LIMIT);
        var res = await adminFetch(SERVER + '/api/admin/orders' + qs);
        var data = await res.json();
        if (!res.ok || !Array.isArray(data)) throw new Error('Failed to load orders');
        allOrders = append ? appendUniqueById(allOrders, data) : data;
        applyOrderFilter();
        renderLoadMoreRow('orders-table-body', 7, data.length === ADMIN_PAGE_LIMIT, function() { loadOrders(true); });
    } catch (err) {
        document.getElementById('orders-table-body').innerHTML =
            '<tr class="empty-row"><td colspan="7">❌ Failed to load orders.</td></tr>';
    }
}

function renderLoadMoreRow(tbodyId, colSpan, hasMore, onLoadMore) {
    if (!hasMore) return;
    var tbody = document.getElementById(tbodyId);
    var tr = document.createElement('tr');
    var td = document.createElement('td');
    td.colSpan = colSpan;
    td.style.textAlign = 'center';
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn-secondary';
    btn.textContent = 'Load More';
    btn.addEventListener('click', onLoadMore);
    td.appendChild(btn);
    tr.appendChild(td);
    tbody.appendChild(tr);
}

document.getElementById('order-filter').addEventListener('change', applyOrderFilter);
document.getElementById('refresh-orders-btn').addEventListener('click', function() { loadOrders(false); });

function applyOrderFilter() {
    var filter = document.getElementById('order-filter').value;
    var filtered = filter === 'all' ? allOrders : allOrders.filter(function(o) { return o.status === filter; });
    renderOrdersTable(filtered, 'orders-table-body', false);
}

function renderOrdersTable(orders, tbodyId, compact) {
    var tbody = document.getElementById(tbodyId);
    var colCount = compact ? 5 : 7;
    if (!orders || orders.length === 0) {
        tbody.innerHTML = '<tr class="empty-row"><td colspan="' + colCount + '">No orders found.</td></tr>';
        return;
    }
    tbody.innerHTML = orders.map(function(order) {
        var itemSummary = Array.isArray(order.items)
            ? order.items.map(function(i) { return i.qty + 'x ' + i.name; }).join(', ')
            : '—';
        var shortSummary = itemSummary.length > 35 ? itemSummary.substring(0, 35) + '…' : itemSummary;
        var time = order.created_at ? new Date(order.created_at).toLocaleString('en-IN', { dateStyle: 'short', timeStyle: 'short' }) : '—';
        var safeOrderId = escapeHtml(order.id);
        var safeStatus = escapeHtml(order.status);

        var actionButtons = '';
        if (!compact) {
            if (order.status === 'Pending') {
                actionButtons =
                    '<button class="btn-accept" data-action="status" data-order-id="' + safeOrderId + '" data-status="Approved"><i class="fas fa-check"></i> Accept</button> ' +
                    '<button class="btn-reject" data-action="status" data-order-id="' + safeOrderId + '" data-status="Rejected"><i class="fas fa-times"></i> Reject</button>';
            } else {
                actionButtons = '<span style="color:#565f89;font-size:12px;">—</span>';
            }
        }

        var row = '<tr style="cursor:pointer" tabindex="0" data-order-id="' + safeOrderId + '">' +
            '<td>' + escapeHtml(order.student_email || '—') + '</td>' +
            '<td>' + escapeHtml(order.student_reg_num || '—') + '</td>';

        if (!compact) {
            row += '<td title="' + escapeHtml(itemSummary) + '">' + escapeHtml(shortSummary) + '</td>';
        }

        row +=
            '<td><strong style="color:#c0caf5">' + escapeHtml(order.total || '—') + '</strong></td>' +
            '<td><span class="status-badge status-' + safeStatus + '">' + safeStatus + '</span></td>' +
            '<td>' + escapeHtml(time) + '</td>';

        if (!compact) {
            row += '<td class="orders-actions-cell">' + actionButtons + '</td>';
        }

        row += '</tr>';
        return row;
    }).join('');
}

document.getElementById('orders-table-body').addEventListener('click', function(e) {
    var statusBtn = e.target.closest('button[data-action="status"]');
    if (statusBtn) {
        e.stopPropagation();
        updateOrderStatus(
            statusBtn.getAttribute('data-order-id'),
            statusBtn.getAttribute('data-status'),
            e
        );
        return;
    }
    if (e.target.closest('.orders-actions-cell')) return;
    var row = e.target.closest('tr[data-order-id]');
    if (row) openOrderModal(row.getAttribute('data-order-id'), row);
});

document.getElementById('orders-table-body').addEventListener('keydown', function(e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    var row = e.target.closest('tr[data-order-id]');
    if (!row || e.target.closest('button')) return;
    e.preventDefault();
    openOrderModal(row.getAttribute('data-order-id'), row);
});

function openOrderModal(orderId, triggerEl) {
    var order = allOrders.find(function(o) { return o.id === orderId; });
    if (!order) return;
    var itemsList = Array.isArray(order.items)
        ? order.items.map(function(i) {
            return '<li><span>' + escapeHtml(i.qty) + 'x ' + escapeHtml(i.name) + '</span><span>₹' + escapeHtml(i.price * i.qty) + '</span></li>';
          }).join('')
        : '<li>No items</li>';
    var safeStatus = escapeHtml(order.status);

    document.getElementById('order-modal-content').innerHTML =
        '<p style="font-size:13px;color:#9aa5ce;margin-bottom:4px">Student</p>' +
        '<p style="color:#c0caf5;margin-bottom:16px">' + escapeHtml(order.student_email) + '</p>' +
        '<p style="font-size:13px;color:#9aa5ce;margin-bottom:4px">Reg No</p>' +
        '<p style="color:#c0caf5;margin-bottom:16px">' + escapeHtml(order.student_reg_num || '—') + '</p>' +
        '<p style="font-size:13px;color:#9aa5ce;margin-bottom:8px">Items Ordered</p>' +
        '<ul class="order-items-list">' + itemsList + '</ul>' +
        '<div style="display:flex;justify-content:space-between;margin-top:16px;padding-top:12px;border-top:1px solid #292e42">' +
            '<strong style="color:#c0caf5">Total</strong>' +
            '<strong style="color:#ff5722;font-size:16px">' + escapeHtml(order.total) + '</strong>' +
        '</div>' +
        '<div style="margin-top:16px;text-align:center">' +
            '<span class="status-badge status-' + safeStatus + '" style="font-size:14px;padding:6px 16px">' + safeStatus + '</span>' +
        '</div>';

    if (orderModalCtrl) orderModalCtrl.open(triggerEl);
    else document.getElementById('order-modal').classList.add('open');
}

document.getElementById('close-order-modal').addEventListener('click', function() {
    if (orderModalCtrl) orderModalCtrl.close();
    else document.getElementById('order-modal').classList.remove('open');
});

// ── ACCEPT / REJECT ORDER ──
async function updateOrderStatus(orderId, newStatus, event) {
    if (event) event.stopPropagation();
    try {
        var res = await adminFetch(SERVER + '/api/orders/' + orderId + '/status', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ status: newStatus })
        });
        var data = await res.json();
        if (res.ok) {
            showToast(newStatus === 'Approved' ? '✅ Order Accepted!' : '❌ Order Rejected!', 'success');
            loadOrders();
            loadDashboard();
        } else {
            showToast(data.message || 'Failed to update order', 'error');
        }
    } catch (err) {
        showToast('Server error', 'error');
    }
}

// ============================================================
// 7. TOKENS
// ============================================================
var allTokens = [];

async function loadTokens(append) {
    var searchBox = document.getElementById('token-search');
    if (!append && searchBox) searchBox.value = '';
    if (!append) {
        document.getElementById('tokens-table-body').innerHTML =
            '<tr class="loading-row"><td colspan="7"><i class="fas fa-spinner fa-spin"></i> Loading...</td></tr>';
    }
    try {
        var qs = append ? buildCursorQuery(ADMIN_PAGE_LIMIT, allTokens) : ('?limit=' + ADMIN_PAGE_LIMIT);
        var res = await adminFetch(SERVER + '/api/admin/tokens' + qs);
        var data = await res.json();
        if (!res.ok || !Array.isArray(data)) throw new Error('Failed to load tokens');
        allTokens = append ? appendUniqueById(allTokens, data) : data;
        renderTokensTable(allTokens);
        renderLoadMoreRow('tokens-table-body', 7, data.length === ADMIN_PAGE_LIMIT, function() { loadTokens(true); });
    } catch (err) {
        document.getElementById('tokens-table-body').innerHTML =
            '<tr class="empty-row"><td colspan="7">❌ Failed to load tokens.</td></tr>';
    }
}

document.getElementById('refresh-tokens-btn').addEventListener('click', function() { loadTokens(false); });

function filterTokens(query) {
    var q = query.toLowerCase().trim();
    if (!q) { renderTokensTable(allTokens); return; }
    var filtered = allTokens.filter(function(t) {
        return (t.token_number && t.token_number.toLowerCase().includes(q)) ||
               (t.student_email && t.student_email.toLowerCase().includes(q)) ||
               (t.student_reg_num && t.student_reg_num.toLowerCase().includes(q));
    });
    renderTokensTable(filtered);
}

function renderTokensTable(tokens) {
    var tbody = document.getElementById('tokens-table-body');
    var active = tokens.filter(function(t) { return t.status === 'Paid'; });
    var collected = tokens.filter(function(t) { return t.status === 'Collected'; });
    document.getElementById('tokens-count-label').textContent =
        active.length + ' Active Token' + (active.length !== 1 ? 's' : '') +
        (collected.length > 0 ? ' · ' + collected.length + ' Collected' : '');

    if (!tokens || tokens.length === 0) {
        tbody.innerHTML = '<tr class="empty-row"><td colspan="7">No tokens yet. Tokens appear after customers pay.</td></tr>';
        return;
    }

    // Sort: Paid first, then Collected
    var sorted = active.concat(collected);

    tbody.innerHTML = sorted.map(function(order) {
        var itemSummary = Array.isArray(order.items)
            ? order.items.map(function(i) { return i.qty + 'x ' + i.name; }).join(', ')
            : '—';
        var shortSummary = itemSummary.length > 40 ? itemSummary.substring(0, 40) + '…' : itemSummary;
        var time = order.created_at
            ? new Date(order.created_at).toLocaleString('en-IN', { dateStyle: 'short', timeStyle: 'short' })
            : '—';
        var tokenDisplay = order.token_number
            ? '<span class="token-badge">' + escapeHtml(order.token_number) + '</span>'
            : '<span style="color:#565f89">—</span>';
        var safeOrderId = escapeHtml(order.id);
        var actionBtn = order.status === 'Paid'
            ? '<button class="btn-collected" data-action="collect" data-order-id="' + safeOrderId + '"><i class="fas fa-check-double"></i> Mark Collected</button>'
            : '<span class="status-badge status-Collected">✔ Collected</span>';

        return '<tr>' +
            '<td>' + tokenDisplay + '</td>' +
            '<td>' + escapeHtml(order.student_email || '—') + '</td>' +
            '<td>' + escapeHtml(order.student_reg_num || '—') + '</td>' +
            '<td title="' + escapeHtml(itemSummary) + '">' + escapeHtml(shortSummary) + '</td>' +
            '<td><strong style="color:#c0caf5">' + escapeHtml(order.total || '—') + '</strong></td>' +
            '<td>' + escapeHtml(time) + '</td>' +
            '<td>' + actionBtn + '</td>' +
        '</tr>';
    }).join('');
}

document.getElementById('tokens-table-body').addEventListener('click', function(e) {
    var btn = e.target.closest('button[data-action="collect"]');
    if (!btn) return;
    markCollected(btn.getAttribute('data-order-id'), e);
});

async function markCollected(orderId, event) {
    if (event) event.stopPropagation();
    try {
        var res = await adminFetch(SERVER + '/api/orders/' + orderId + '/collected', { method: 'PATCH' });
        var data = await res.json();
        if (res.ok) {
            showToast('✅ Token marked as Collected!', 'success');
            loadTokens();
            loadDashboard();
        } else {
            showToast(data.message || 'Failed to update', 'error');
        }
    } catch (err) {
        showToast('Server error', 'error');
    }
}

// ============================================================
// 8. TOAST NOTIFICATIONS
// ============================================================
function showToast(message, type) {
    var toast = document.getElementById('toast');
    toast.textContent = message;
    toast.className = 'toast ' + type + ' show';
    setTimeout(function() { toast.className = 'toast'; }, 3000);
}