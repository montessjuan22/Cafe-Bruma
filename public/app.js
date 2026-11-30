(() => {
  const TOKEN_KEY = 'cafeteria_jwt_token';

  const state = {
    token: localStorage.getItem(TOKEN_KEY) || '',
    user: null,
    activeView: 'menu',
    products: [],
    allProducts: [],
    categories: [],
    allCategories: [],
    ingredients: [],
    lowStockCount: 0,
    recipeDraft: [],
    cashRegister: null,
    cashHistory: [],
    tables: [],
    allTables: [],
    modifiers: [],
    allModifiers: [],
    orders: [],
    kitchenOrders: [],
    cashiers: [],
    users: [],
    summary: null,
    activeCategory: 'Todo',
    orderStatusFilter: 'Todos',
    orderFilters: {
      date_from: '',
      date_to: '',
      cashier_id: 'Todos',
      order_type: 'Todas',
      payment_method: 'Todos',
    },
    pagination: { page: 1, limit: 12, total: 0, totalPages: 1 },
    searchQuery: '',
    soundEnabled: true,
    eventSource: null,
    // cartKey -> { cartKey, product, quantity, modifierIds, modifiers, note }
    cart: new Map(),
    paymentMethod: 'Efectivo',
    editingOrderId: null,
    editingOrderNumber: null,
    lastCreatedOrder: null,
    modalProduct: null,
    modalSelectedModIds: new Set(),
  };

  const copFormatter = new Intl.NumberFormat('es-CO', {
    style: 'currency',
    currency: 'COP',
    maximumFractionDigits: 0,
  });

  function formatCOP(value) {
    return copFormatter.format(Number(value) || 0);
  }

  function escapeHtml(text) {
    return String(text ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function isAdmin() {
    return state.user?.role === 'admin';
  }

  let toastTimer = null;
  function showToast(message, isError = false) {
    const el = document.getElementById('toast');
    el.textContent = message;
    el.className = `toast ${isError ? 'error' : ''}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 3400);
  }

  function showBoxError(id, msg) {
    const el = document.getElementById(id);
    if (!el) return;
    if (!msg) {
      el.classList.add('hidden');
      el.textContent = '';
    } else {
      el.textContent = msg;
      el.classList.remove('hidden');
    }
  }

  async function api(path, options = {}) {
    const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
    if (state.token) {
      headers.Authorization = `Bearer ${state.token}`;
    }

    const res = await fetch(path, { ...options, headers });
    const data = await res.json().catch(() => ({}));

    if (res.status === 401 && path !== '/api/auth/login') {
      logout(false);
    }

    if (!res.ok) {
      throw new Error(data.error || 'Ocurrió un error al procesar la solicitud.');
    }
    return data;
  }

  // ================= RELOJ =================
  function updateClock() {
    const now = new Date();
    document.getElementById('live-date').textContent = now.toLocaleDateString('es-CO', {
      weekday: 'short',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
    document.getElementById('live-clock').textContent = now.toLocaleTimeString('es-CO', {
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  // ================= AUTENTICACIÓN =================
  function applyRoleVisibility() {
    const admin = isAdmin();
    document.querySelectorAll('[data-admin-only="true"]').forEach((el) => {
      el.classList.toggle('hidden', !admin);
    });
    if (!admin && ['products', 'tables', 'users', 'inventory', 'reports'].includes(state.activeView)) {
      switchView('menu');
    }
  }

  function setAuthSession(token, user) {
    state.token = token;
    state.user = user;
    localStorage.setItem(TOKEN_KEY, token);
    renderUserHeader();
    applyRoleVisibility();
    document.getElementById('auth-view').classList.add('hidden');
    document.getElementById('app-view').classList.remove('hidden');
    if (window.location.pathname === '/cocina') {
      switchView('kitchen', false);
    }
    connectOrderStream();
    loadInitialData();
  }

  function logout(notify = true) {
    disconnectOrderStream();
    state.token = '';
    state.user = null;
    state.users = [];
    state.kitchenOrders = [];
    state.cart.clear();
    clearEditMode();
    localStorage.removeItem(TOKEN_KEY);
    document.getElementById('ready-alert-banner').classList.add('hidden');
    document.getElementById('app-view').classList.add('hidden');
    document.getElementById('auth-view').classList.remove('hidden');
    if (notify) showToast('Sesión cerrada correctamente.');
  }

  function renderUserHeader() {
    if (!state.user) return;
    document.getElementById('user-name').textContent = state.user.name;
    document.getElementById('user-role').textContent = state.user.role;
    const initials = state.user.name
      .split(/\s+/)
      .slice(0, 2)
      .map((p) => p[0]?.toUpperCase() || '')
      .join('');
    document.getElementById('user-avatar').textContent = initials || 'US';
  }

  async function bootstrapAuth() {
    if (!state.token) return;
    try {
      const { user } = await api('/api/auth/me');
      setAuthSession(state.token, user);
    } catch {
      logout(false);
    }
  }

  // ================= CARGA DE DATOS Y TIEMPO REAL (SSE) =================
  function playChime(type = 'new') {
    if (!state.soundEnabled) return;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    try {
      const ctx = new AudioCtx();
      const now = ctx.currentTime;
      const freqs = type === 'ready' ? [587.33, 880] : [523.25, 659.25];
      freqs.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.001, now + idx * 0.14);
        gain.gain.exponentialRampToValueAtTime(0.12, now + idx * 0.14 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.14 + 0.25);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + idx * 0.14);
        osc.stop(now + idx * 0.14 + 0.26);
      });
    } catch {
      // El navegador puede requerir interacción previa para audio
    }
  }

  function setSseStatus(online) {
    const pill = document.getElementById('sse-status-pill');
    if (!pill) return;
    pill.textContent = online ? '● En vivo (SSE conectado)' : '● Reconectando...';
    pill.classList.toggle('offline', !online);
  }

  function showReadyBanner(order) {
    if (!order) return;
    const banner = document.getElementById('ready-alert-banner');
    const text = document.getElementById('ready-alert-text');
    text.textContent = `🔔 ¡Pedido ${order.order_number} (${order.customer_name} · ${order.table_number}) está LISTO para entregar!`;
    banner.classList.remove('hidden');
  }

  function connectOrderStream() {
    disconnectOrderStream();
    if (!state.token || typeof EventSource === 'undefined') return;

    const es = new EventSource(`/api/orders/stream?token=${encodeURIComponent(state.token)}`);
    state.eventSource = es;

    es.addEventListener('connected', () => setSseStatus(true));
    es.onopen = () => setSseStatus(true);
    es.onerror = () => setSseStatus(false);

    es.addEventListener('order:created', (evt) => {
      const payload = JSON.parse(evt.data || '{}');
      loadOrders();
      loadKitchenOrders();
      loadCashRegister();
      if (isAdmin()) {
        loadIngredients();
        loadProducts();
      }
      if (state.activeView === 'kitchen') {
        playChime('new');
        showToast(`Nuevo pedido en cocina: ${payload.order?.order_number || ''}`);
      }
    });

    es.addEventListener('order:updated', () => {
      loadOrders();
      loadKitchenOrders();
      loadCashRegister();
      if (isAdmin()) {
        loadIngredients();
        loadProducts();
      }
    });

    es.addEventListener('order:status', (evt) => {
      const payload = JSON.parse(evt.data || '{}');
      loadOrders();
      loadKitchenOrders();
      loadCashRegister();
      if (isAdmin() && payload.new_status === 'Cancelado') {
        loadIngredients();
        loadProducts();
      }
      if (payload.new_status === 'Listo' && payload.order) {
        playChime('ready');
        showReadyBanner(payload.order);
        showToast(`Pedido ${payload.order.order_number} listo para entregar.`);
      }
    });
  }

  function disconnectOrderStream() {
    if (state.eventSource) {
      state.eventSource.close();
      state.eventSource = null;
    }
    setSseStatus(false);
  }

  async function loadInitialData() {
    const tasks = [
      loadCategories(),
      loadProducts(),
      loadTables(),
      loadModifiers(),
      loadCashiers(),
      loadOrders(),
      loadKitchenOrders(),
      loadCashRegister(),
    ];
    if (isAdmin()) tasks.push(loadUsers(), loadIngredients(), initReportDates());
    await Promise.all(tasks);
  }

  function getBogotaDateStr() {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date());
  }

  function initReportDates() {
    const today = getBogotaDateStr();
    const dDate = document.getElementById('dash-date');
    const rFrom = document.getElementById('rep-date-from');
    const rTo = document.getElementById('rep-date-to');
    if (dDate && !dDate.value) dDate.value = today;
    if (rFrom && !rFrom.value) rFrom.value = today;
    if (rTo && !rTo.value) rTo.value = today;
  }

  function renderSvgBarChart(containerId, items, labelFn, valueFn) {
    const wrap = document.getElementById(containerId);
    if (!wrap) return;
    if (!items || items.length === 0) {
      wrap.innerHTML = '<p class="modal-sub">Sin datos para graficar en este período.</p>';
      return;
    }

    const maxVal = Math.max(1, ...items.map((i) => Number(valueFn(i)) || 0));
    const barW = 24;
    const gap = 10;
    const leftPad = 14;
    const height = 160;
    const chartH = 115;
    const width = Math.max(420, leftPad * 2 + items.length * (barW + gap));

    const bars = items
      .map((item, idx) => {
        const val = Number(valueFn(item)) || 0;
        const barH = Math.round((val / maxVal) * chartH);
        const x = leftPad + idx * (barW + gap);
        const y = chartH - barH + 14;
        const lbl = escapeHtml(labelFn(item));
        const fill = val > 0 ? '#2563EB' : '#E2E8F0';
        return `
          <g>
            <title>${lbl}: ${formatCOP(val)}</title>
            <rect x="${x}" y="${y}" width="${barW}" height="${Math.max(2, barH)}" rx="4" fill="${fill}" />
            <text x="${x + barW / 2}" y="${height - 10}" text-anchor="middle" font-size="10" fill="#64748B">${lbl}</text>
          </g>`;
      })
      .join('');

    wrap.innerHTML = `<svg class="chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="Gráfica de ventas">${bars}</svg>`;
  }

  function renderTopProductsTable(containerId, list) {
    const wrap = document.getElementById(containerId);
    if (!wrap) return;
    if (!list || list.length === 0) {
      wrap.innerHTML = '<p class="modal-sub">No se registraron ventas de productos en este período.</p>';
      return;
    }
    wrap.innerHTML = `
      <table class="admin-table">
        <thead><tr><th>Producto</th><th>Unidades</th><th>Ingresos (COP)</th></tr></thead>
        <tbody>
          ${list
            .map(
              (p) => `<tr>
                <td><strong>${escapeHtml(p.product_name)}</strong></td>
                <td>${p.quantity_sold}</td>
                <td>${formatCOP(p.revenue)}</td>
              </tr>`
            )
            .join('')}
        </tbody>
      </table>`;
  }

  async function loadReportsDashboard() {
    if (!isAdmin()) return;
    initReportDates();
    const dateVal = document.getElementById('dash-date').value || getBogotaDateStr();
    const data = await api(`/api/reports/dashboard?date=${encodeURIComponent(dateVal)}`);

    document.getElementById('rep-day-sales').textContent = formatCOP(data.sales_total);
    document.getElementById('rep-day-orders').textContent = String(data.orders_count);
    document.getElementById('rep-day-ticket').textContent = formatCOP(data.avg_ticket);
    document.getElementById('rep-day-cancelled').textContent = String(data.cancelled_count);

    // Mostrar horas entre 06:00 y 22:00 o todas las que tengan movimiento
    const activeHours = data.sales_by_hour.filter(
      (h) => (h.hour >= 6 && h.hour <= 21) || h.sales_total > 0
    );
    renderSvgBarChart('chart-hourly', activeHours, (h) => String(h.hour).padStart(2, '0'), (h) => h.sales_total);

    const payWrap = document.getElementById('chart-payment-bars');
    const totalPay = Math.max(
      1,
      (data.sales_by_payment || []).reduce((acc, p) => acc + p.total, 0)
    );
    if (!data.sales_by_payment || data.sales_by_payment.length === 0) {
      payWrap.innerHTML = '<p class="modal-sub">Sin pagos registrados en esta fecha.</p>';
    } else {
      payWrap.innerHTML = `<div class="pay-bar-list">
        ${data.sales_by_payment
          .map(
            (p) => `<div class="pay-bar-row">
              <div class="pay-bar-head">
                <span>${escapeHtml(p.method)} (${p.orders_count} ped.)</span>
                <span>${formatCOP(p.total)}</span>
              </div>
              <progress class="pay-progress" value="${p.total}" max="${totalPay}"></progress>
            </div>`
          )
          .join('')}
      </div>`;
    }

    renderTopProductsTable('dash-top-products', data.top_products);
    await loadRangeReport();
  }

  async function loadRangeReport() {
    if (!isAdmin()) return;
    showBoxError('range-error', '');
    const from = document.getElementById('rep-date-from').value || getBogotaDateStr();
    const to = document.getElementById('rep-date-to').value || getBogotaDateStr();
    try {
      const rep = await api(
        `/api/reports/range?date_from=${encodeURIComponent(from)}&date_to=${encodeURIComponent(to)}`
      );
      document.getElementById('range-summary-text').textContent =
        `Del ${rep.date_from} al ${rep.date_to}: ${rep.orders_count} pedidos · Ventas ${formatCOP(rep.sales_total)} · Ticket promedio ${formatCOP(rep.avg_ticket)}`;
      renderSvgBarChart('chart-range-daily', rep.daily_sales, (d) => d.date.slice(5), (d) => d.sales_total);
      renderTopProductsTable('rep-top-products', rep.top_products);
    } catch (err) {
      showBoxError('range-error', err.message);
    }
  }

  async function downloadReport(format) {
    if (!isAdmin()) return;
    showBoxError('range-error', '');
    const from = document.getElementById('rep-date-from').value || getBogotaDateStr();
    const to = document.getElementById('rep-date-to').value || getBogotaDateStr();
    try {
      const res = await fetch(
        `/api/reports/export?date_from=${encodeURIComponent(from)}&date_to=${encodeURIComponent(to)}&format=${format}`,
        { headers: { Authorization: `Bearer ${state.token}` } }
      );
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || 'Error al exportar reporte.');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `reporte_cafe_bruma_${from}_${to}.${format === 'excel' ? 'xls' : 'csv'}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showToast(`Reporte ${format.toUpperCase()} descargado.`);
    } catch (err) {
      showBoxError('range-error', err.message);
    }
  }

  async function loadCategories() {
    const data = await api('/api/categories?includeInactive=true');
    state.allCategories = data.categories || [];
    state.categories = state.allCategories.filter((c) => c.active);
    renderCategories();
    renderProductCategorySelect();
    if (isAdmin()) renderAdminCategories();
  }

  async function loadIngredients() {
    const data = await api('/api/ingredients?includeInactive=true');
    state.ingredients = data.ingredients || [];
    state.lowStockCount = data.low_stock_count || 0;
    const badge = document.getElementById('nav-lowstock-badge');
    if (badge) {
      badge.textContent = String(state.lowStockCount);
      badge.classList.toggle('hidden', state.lowStockCount === 0);
    }
    if (isAdmin()) renderInventoryView();
  }

  async function loadCashRegister() {
    const [curData, histData] = await Promise.all([
      api('/api/cash-register/current'),
      api('/api/cash-register/history'),
    ]);
    state.cashRegister = curData.register || null;
    state.cashHistory = histData.history || [];
    renderCashView();
  }

  async function loadCashiers() {
    try {
      const data = await api('/api/orders/cashiers');
      state.cashiers = data.cashiers || [];
      const sel = document.getElementById('filter-cashier');
      if (!sel) return;
      const prev = sel.value;
      sel.innerHTML = `<option value="Todos">Todos</option>${state.cashiers
        .map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`)
        .join('')}`;
      if (state.cashiers.some((c) => String(c.id) === prev)) sel.value = prev;
    } catch {
      // Sin bloqueo si falla carga auxiliar
    }
  }

  async function loadKitchenOrders() {
    const data = await api('/api/orders/kitchen');
    state.kitchenOrders = data.orders || [];
    renderKitchenBoard();
  }

  async function loadProducts() {
    const data = await api('/api/products?includeUnavailable=true');
    state.allProducts = data.products || [];
    state.products = state.allProducts.filter((p) => p.available);
    renderCategories();
    renderProductGrid();
    if (isAdmin()) renderAdminProducts();
  }

  async function loadTables() {
    const data = await api('/api/tables?includeInactive=true');
    state.allTables = data.tables || [];
    state.tables = state.allTables.filter((t) => t.active);
    renderTableSelect();
    if (isAdmin()) renderAdminTables();
  }

  async function loadModifiers() {
    const data = await api('/api/modifiers?includeInactive=true');
    state.allModifiers = data.modifiers || [];
    state.modifiers = state.allModifiers.filter((m) => m.active);
    if (isAdmin()) renderAdminModifiers();
  }

  async function loadOrders() {
    const params = new URLSearchParams();
    params.set('page', String(state.pagination.page));
    params.set('limit', String(state.pagination.limit));
    if (state.orderStatusFilter && state.orderStatusFilter !== 'Todos') {
      params.set('status', state.orderStatusFilter);
    }
    if (state.searchQuery.trim()) {
      params.set('search', state.searchQuery.trim());
    }
    if (state.orderFilters.date_from) params.set('date_from', state.orderFilters.date_from);
    if (state.orderFilters.date_to) params.set('date_to', state.orderFilters.date_to);
    if (state.orderFilters.cashier_id !== 'Todos') {
      params.set('cashier_id', state.orderFilters.cashier_id);
    }
    if (state.orderFilters.order_type !== 'Todas') {
      params.set('order_type', state.orderFilters.order_type);
    }
    if (state.orderFilters.payment_method !== 'Todos') {
      params.set('payment_method', state.orderFilters.payment_method);
    }

    const data = await api(`/api/orders?${params.toString()}`);
    state.orders = data.orders || [];
    state.summary = data.summary || null;
    if (data.pagination) {
      state.pagination = data.pagination;
    }
    renderOrdersView();
    updateNavBadge();
  }

  async function loadUsers() {
    if (!isAdmin()) return;
    const data = await api('/api/users');
    state.users = data.users || [];
    renderAdminUsers();
  }

  function updateNavBadge() {
    if (state.summary) {
      const activeCount =
        (state.summary.pending_count || 0) +
        (state.summary.preparing_count || 0) +
        (state.summary.ready_count || 0);
      document.getElementById('nav-pending-badge').textContent = String(activeCount);
      return;
    }
    const activeCount = state.orders.filter((o) =>
      ['Pendiente', 'En preparación', 'Listo'].includes(o.status)
    ).length;
    document.getElementById('nav-pending-badge').textContent = String(activeCount);
  }

  function renderTableSelect() {
    const select = document.getElementById('table-number');
    const prev = select.value;
    select.innerHTML = state.tables
      .map((t) => `<option value="${escapeHtml(t.name)}">${escapeHtml(t.name)}</option>`)
      .join('');
    if (state.tables.some((t) => t.name === prev)) {
      select.value = prev;
    }
  }

  // ================= MENÚ, MODIFICADORES Y CARRITO =================
  function renderCategories() {
    const dynamicCats = state.categories.map((c) => c.name);
    const categories = ['Todo', ...dynamicCats];
    const bar = document.getElementById('category-bar');
    bar.innerHTML = categories
      .map((cat) => {
        const count =
          cat === 'Todo'
            ? state.products.length
            : state.products.filter((p) => p.category === cat).length;
        const active = state.activeCategory === cat ? 'active' : '';
        return `<button type="button" class="cat-pill ${active}" data-category="${escapeHtml(cat)}">
          <span>${escapeHtml(cat)}</span>
          <span>(${count})</span>
        </button>`;
      })
      .join('');
  }

  function renderProductCategorySelect() {
    const sel = document.getElementById('prod-category');
    if (!sel) return;
    const prev = sel.value;
    sel.innerHTML = state.categories
      .map((c) => `<option value="${escapeHtml(c.name)}">${escapeHtml(c.name)}</option>`)
      .join('');
    if (state.categories.some((c) => c.name === prev)) sel.value = prev;
  }

  function getProductCartCount(productId) {
    let total = 0;
    for (const entry of state.cart.values()) {
      if (entry.product.id === productId) total += entry.quantity;
    }
    return total;
  }

  function renderProductGrid() {
    const grid = document.getElementById('product-grid');
    const q = state.searchQuery.trim().toLowerCase();

    const filtered = state.products.filter((p) => {
      const catOk = state.activeCategory === 'Todo' || p.category === state.activeCategory;
      const searchOk =
        !q ||
        p.name.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q);
      return catOk && searchOk;
    });

    if (filtered.length === 0) {
      grid.innerHTML = `<div class="empty-cart full-span">
        <p>No se encontraron productos</p>
        <span>Prueba otra categoría o limpia el filtro de búsqueda.</span>
      </div>`;
      return;
    }

    grid.innerHTML = filtered
      .map((product) => {
        const qty = getProductCartCount(product.id);
        const photoUrl =
          (window.PRODUCT_PHOTOS && window.PRODUCT_PHOTOS[product.icon_key]) ||
          '/images/products/coffee.jpg';
        return `
          <article class="product-card" data-product-id="${product.id}">
            <div class="product-photo-wrap">
              <img class="product-photo" src="${escapeHtml(photoUrl)}" alt="${escapeHtml(product.name)}" loading="lazy" />
            </div>
            <div class="product-head-row">
              <div>
                <h3 class="product-title">${escapeHtml(product.name)}</h3>
                <span class="product-cat">${escapeHtml(product.category)}</span>
              </div>
              <div class="product-price">${formatCOP(product.price)}</div>
            </div>
            <p class="product-desc">${escapeHtml(product.description)}</p>
            <div class="product-actions">
              <button type="button" class="btn-custom" data-customize="${product.id}">Personalizar</button>
              <div class="stepper">
                <button type="button" class="step-btn minus" data-quick-step="-1" data-id="${product.id}" aria-label="Restar ${escapeHtml(product.name)}">−</button>
                <span class="step-qty">${qty}</span>
                <button type="button" class="step-btn plus" data-quick-step="1" data-id="${product.id}" aria-label="Agregar ${escapeHtml(product.name)}">+</button>
              </div>
            </div>
          </article>`;
      })
      .join('');
  }

  function buildCartKey(productId, modifierIds, note = '') {
    const sorted = [...modifierIds].sort((a, b) => a - b).join(',');
    return `${productId}::${sorted}::${note.trim()}`;
  }

  function addCartItem(product, quantity, modifierIds = [], note = '') {
    const mods = modifierIds
      .map((id) => state.modifiers.find((m) => m.id === id))
      .filter(Boolean);
    const key = buildCartKey(product.id, mods.map((m) => m.id), note);
    const existing = state.cart.get(key);
    if (existing) {
      existing.quantity += quantity;
    } else {
      state.cart.set(key, {
        cartKey: key,
        product,
        quantity,
        modifierIds: mods.map((m) => m.id),
        modifiers: mods,
        note: note.trim(),
      });
    }
    showBoxError('order-error', '');
    renderProductGrid();
    renderCart();
  }

  function updateQuickProduct(productId, delta) {
    const product = state.products.find((p) => p.id === productId);
    if (!product) return;

    if (delta > 0) {
      addCartItem(product, 1, [], '');
      return;
    }

    // Restar del ítem más reciente de ese producto
    const matchingKeys = [...state.cart.keys()].filter((k) => k.startsWith(`${productId}::`));
    if (matchingKeys.length === 0) return;
    const lastKey = matchingKeys[matchingKeys.length - 1];
    const entry = state.cart.get(lastKey);
    if (entry.quantity <= 1) {
      state.cart.delete(lastKey);
    } else {
      entry.quantity -= 1;
    }
    showBoxError('order-error', '');
    renderProductGrid();
    renderCart();
  }

  function updateCartEntryByKey(cartKey, delta) {
    const entry = state.cart.get(cartKey);
    if (!entry) return;
    entry.quantity += delta;
    if (entry.quantity <= 0) {
      state.cart.delete(cartKey);
    }
    showBoxError('order-error', '');
    renderProductGrid();
    renderCart();
  }

  function computeCartTotals() {
    let totalItems = 0;
    let itemsSubtotal = 0;
    for (const entry of state.cart.values()) {
      const modExtra = entry.modifiers.reduce((acc, m) => acc + m.extra_price, 0);
      totalItems += entry.quantity;
      itemsSubtotal += (entry.product.price + modExtra) * entry.quantity;
    }

    const discountType = document.getElementById('discount-type').value;
    const rawDiscountVal = Math.max(0, Math.round(Number(document.getElementById('discount-value').value) || 0));
    let discountAmount = 0;
    if (discountType === 'percent') {
      const pct = Math.min(100, rawDiscountVal);
      discountAmount = Math.round((itemsSubtotal * pct) / 100);
    } else if (discountType === 'fixed') {
      discountAmount = Math.min(itemsSubtotal, rawDiscountVal);
    }

    const tipAmount = Math.max(0, Math.round(Number(document.getElementById('tip-amount').value) || 0));
    const total = Math.max(0, itemsSubtotal - discountAmount + tipAmount);

    return { totalItems, itemsSubtotal, discountType, rawDiscountVal, discountAmount, tipAmount, total };
  }

  function updatePaymentUI(total) {
    const isMixed = state.paymentMethod === 'Mixto';
    document.getElementById('mixed-payment-box').classList.toggle('hidden', !isMixed);

    const mixCash = Math.max(0, Math.round(Number(document.getElementById('mix-cash').value) || 0));
    const mixCard = Math.max(0, Math.round(Number(document.getElementById('mix-card').value) || 0));
    const mixNequi = Math.max(0, Math.round(Number(document.getElementById('mix-nequi').value) || 0));
    const mixSum = mixCash + mixCard + mixNequi;

    if (isMixed) {
      const diff = total - mixSum;
      const hint = document.getElementById('mixed-sum-hint');
      hint.textContent =
        diff === 0
          ? `Suma mixta exacta: ${formatCOP(mixSum)}`
          : `Suma mixta: ${formatCOP(mixSum)} (faltan ${formatCOP(diff)})`;
    }

    const cashPortion = isMixed ? mixCash : state.paymentMethod === 'Efectivo' ? total : 0;
    const showCashBox = cashPortion > 0;
    document.getElementById('cash-change-box').classList.toggle('hidden', !showCashBox);

    if (showCashBox) {
      const rawCashRec = document.getElementById('cash-received').value;
      const cashReceived = rawCashRec === '' ? cashPortion : Math.round(Number(rawCashRec) || 0);
      const change = cashReceived - cashPortion;
      const disp = document.getElementById('cash-change-display');
      if (change < 0) {
        disp.textContent = `Faltan ${formatCOP(Math.abs(change))}`;
        disp.classList.add('short');
      } else {
        disp.textContent = formatCOP(change);
        disp.classList.remove('short');
      }
    }
  }

  function renderCart() {
    const listEl = document.getElementById('cart-items');

    if (state.cart.size === 0) {
      listEl.innerHTML = `<div class="empty-cart">
        <p>Aún no has agregado productos.</p>
        <span>Selecciona artículos del menú con <strong>+</strong> o <strong>Personalizar</strong>.</span>
      </div>`;
    } else {
      const rows = [];
      for (const entry of state.cart.values()) {
        const modExtra = entry.modifiers.reduce((acc, m) => acc + m.extra_price, 0);
        const unitTotal = entry.product.price + modExtra;
        const subtotal = unitTotal * entry.quantity;
        const modsLabel = entry.modifiers
          .map((m) => (m.extra_price > 0 ? `${m.name} (+${formatCOP(m.extra_price)})` : m.name))
          .join(' · ');

        rows.push(`
          <div class="cart-row">
            <div class="cart-row-info">
              <strong>${escapeHtml(entry.product.name)}</strong>
              <span>${formatCOP(unitTotal)} c/u</span>
              ${modsLabel ? `<span class="cart-mods">${escapeHtml(modsLabel)}</span>` : ''}
              ${entry.note ? `<span class="cart-mods">Nota: ${escapeHtml(entry.note)}</span>` : ''}
            </div>
            <div class="cart-row-right">
              <div class="stepper">
                <button type="button" class="step-btn" data-cart-key="${escapeHtml(entry.cartKey)}" data-cart-step="-1">−</button>
                <span class="step-qty">${entry.quantity}</span>
                <button type="button" class="step-btn plus" data-cart-key="${escapeHtml(entry.cartKey)}" data-cart-step="1">+</button>
              </div>
              <span class="cart-subtotal-line">${formatCOP(subtotal)}</span>
            </div>
          </div>`);
      }
      listEl.innerHTML = rows.join('');
    }

    const totals = computeCartTotals();
    document.getElementById('cart-count').textContent = String(totals.totalItems);
    document.getElementById('cart-subtotal').textContent = formatCOP(totals.itemsSubtotal);

    const discRow = document.getElementById('discount-row');
    discRow.classList.toggle('hidden', totals.discountAmount <= 0);
    document.getElementById('cart-discount').textContent = `- ${formatCOP(totals.discountAmount)}`;

    const tipRow = document.getElementById('tip-row');
    tipRow.classList.toggle('hidden', totals.tipAmount <= 0);
    document.getElementById('cart-tip').textContent = `+ ${formatCOP(totals.tipAmount)}`;

    document.getElementById('cart-total').textContent = formatCOP(totals.total);
    updatePaymentUI(totals.total);
  }

  // ================= MODAL PERSONALIZAR PRODUCTO =================
  function openModifierModal(productId) {
    const product = state.products.find((p) => p.id === productId);
    if (!product) return;

    state.modalProduct = product;
    state.modalSelectedModIds = new Set();
    document.getElementById('mod-modal-title').textContent = product.name;
    document.getElementById('mod-modal-sub').textContent = `Precio base: ${formatCOP(product.price)}`;
    document.getElementById('mod-item-qty').value = '1';
    document.getElementById('mod-item-note').value = '';

    const applicable = state.modifiers.filter(
      (m) => !m.applies_to_category || m.applies_to_category === product.category
    );

    const groups = new Map();
    for (const m of applicable) {
      if (!groups.has(m.group_name)) groups.set(m.group_name, []);
      groups.get(m.group_name).push(m);
    }

    const container = document.getElementById('mod-groups-container');
    if (groups.size === 0) {
      container.innerHTML = '<p class="modal-sub">Este producto no tiene modificadores adicionales.</p>';
    } else {
      container.innerHTML = [...groups.entries()]
        .map(
          ([groupName, mods]) => `
            <div>
              <p class="mod-group-title">${escapeHtml(groupName)}</p>
              <div class="mod-chips">
                ${mods
                  .map(
                    (m) => `<button type="button" class="mod-chip" data-mod-id="${m.id}">
                      ${escapeHtml(m.name)}${m.extra_price > 0 ? ` (+${formatCOP(m.extra_price)})` : ''}
                    </button>`
                  )
                  .join('')}
              </div>
            </div>`
        )
        .join('');
    }

    updateModifierPreview();
    document.getElementById('modifier-modal').classList.remove('hidden');
  }

  function updateModifierPreview() {
    if (!state.modalProduct) return;
    const qty = Math.max(1, Math.round(Number(document.getElementById('mod-item-qty').value) || 1));
    let extra = 0;
    for (const id of state.modalSelectedModIds) {
      const m = state.modifiers.find((x) => x.id === id);
      if (m) extra += m.extra_price;
    }
    document.getElementById('mod-total-preview').textContent = formatCOP(
      (state.modalProduct.price + extra) * qty
    );
  }

  function closeModifierModal() {
    state.modalProduct = null;
    document.getElementById('modifier-modal').classList.add('hidden');
  }

  // ================= EDICIÓN Y ENVÍO DE PEDIDO =================
  function clearEditMode() {
    state.editingOrderId = null;
    state.editingOrderNumber = null;
    document.getElementById('editing-banner').classList.add('hidden');
    document.getElementById('rail-title').textContent = 'Resumen del pedido';
    document.getElementById('place-order-btn').textContent = 'Registrar pedido';
  }

  function resetOrderForm() {
    state.cart.clear();
    clearEditMode();
    document.getElementById('customer-name').value = '';
    document.getElementById('discount-type').value = 'none';
    document.getElementById('discount-value').value = '0';
    document.getElementById('discount-value').disabled = true;
    document.getElementById('tip-amount').value = '0';
    document.getElementById('cash-received').value = '';
    document.getElementById('mix-cash').value = '0';
    document.getElementById('mix-card').value = '0';
    document.getElementById('mix-nequi').value = '0';
    selectPaymentMethod('Efectivo');
    renderProductGrid();
    renderCart();
  }

  function selectPaymentMethod(method) {
    state.paymentMethod = method;
    document.querySelectorAll('[data-payment]').forEach((b) => {
      b.classList.toggle('active', b.dataset.payment === method);
    });
    const totals = computeCartTotals();
    updatePaymentUI(totals.total);
  }

  function loadOrderIntoEditor(orderId) {
    const ord = state.orders.find((o) => o.id === orderId);
    if (!ord || ord.status !== 'Pendiente') {
      showToast('Solo se pueden editar pedidos en estado Pendiente.', true);
      return;
    }

    state.cart.clear();
    for (const it of ord.items || []) {
      const product = state.allProducts.find((p) => p.id === it.product_id);
      if (!product) continue;
      const mods = Array.isArray(it.modifiers) ? it.modifiers : [];
      const modIds = mods.map((m) => m.id);
      const key = buildCartKey(product.id, modIds, it.note || '');
      state.cart.set(key, {
        cartKey: key,
        product,
        quantity: it.quantity,
        modifierIds: modIds,
        modifiers: mods,
        note: it.note || '',
      });
    }

    state.editingOrderId = ord.id;
    state.editingOrderNumber = ord.order_number;
    document.getElementById('editing-order-num').textContent = ord.order_number;
    document.getElementById('editing-banner').classList.remove('hidden');
    document.getElementById('rail-title').textContent = `Editando ${ord.order_number}`;
    document.getElementById('place-order-btn').textContent = 'Guardar cambios';

    document.getElementById('customer-name').value = ord.customer_name;
    document.getElementById('table-number').value = ord.table_number;
    document.getElementById('order-type').value = ord.order_type;
    document.getElementById('discount-type').value = ord.discount_type || 'none';
    document.getElementById('discount-value').value = String(ord.discount_value || 0);
    document.getElementById('discount-value').disabled = (ord.discount_type || 'none') === 'none';
    document.getElementById('tip-amount').value = String(ord.tip_amount || 0);
    document.getElementById('cash-received').value =
      ord.cash_received !== null && ord.cash_received !== undefined ? String(ord.cash_received) : '';

    if (ord.payment_method === 'Mixto' && Array.isArray(ord.payments)) {
      const sumBy = (m) =>
        ord.payments.filter((p) => p.method === m).reduce((acc, p) => acc + p.amount, 0);
      document.getElementById('mix-cash').value = String(sumBy('Efectivo'));
      document.getElementById('mix-card').value = String(sumBy('Tarjeta'));
      document.getElementById('mix-nequi').value = String(sumBy('Nequi / QR'));
    }

    selectPaymentMethod(ord.payment_method || 'Efectivo');
    renderProductGrid();
    renderCart();
    switchView('menu');
  }

  async function submitOrder() {
    showBoxError('order-error', '');
    const customerName = document.getElementById('customer-name').value.trim();
    const tableNumber = document.getElementById('table-number').value;
    const orderType = document.getElementById('order-type').value;

    if (!customerName) {
      showBoxError('order-error', 'El nombre del cliente es obligatorio.');
      document.getElementById('customer-name').focus();
      return;
    }

    if (state.cart.size === 0) {
      showBoxError('order-error', 'Cada pedido debe contener al menos un producto.');
      return;
    }

    const totals = computeCartTotals();
    if (totals.discountType === 'percent' && totals.rawDiscountVal > 100) {
      showBoxError('order-error', 'El descuento porcentual no puede superar el 100%.');
      return;
    }
    if (totals.discountType === 'fixed' && totals.rawDiscountVal > totals.itemsSubtotal) {
      showBoxError('order-error', 'El descuento fijo no puede superar el subtotal del pedido.');
      return;
    }

    const payload = {
      customer_name: customerName,
      table_number: tableNumber,
      order_type: orderType,
      discount_type: totals.discountType,
      discount_value: totals.rawDiscountVal,
      tip_amount: totals.tipAmount,
      items: Array.from(state.cart.values()).map((entry) => ({
        product_id: entry.product.id,
        quantity: entry.quantity,
        modifier_ids: entry.modifierIds,
        note: entry.note,
      })),
    };

    if (state.paymentMethod === 'Mixto') {
      const parts = [
        { method: 'Efectivo', amount: Math.max(0, Math.round(Number(document.getElementById('mix-cash').value) || 0)) },
        { method: 'Tarjeta', amount: Math.max(0, Math.round(Number(document.getElementById('mix-card').value) || 0)) },
        { method: 'Nequi / QR', amount: Math.max(0, Math.round(Number(document.getElementById('mix-nequi').value) || 0)) },
      ].filter((p) => p.amount > 0);
      const sum = parts.reduce((acc, p) => acc + p.amount, 0);
      if (sum !== totals.total) {
        showBoxError(
          'order-error',
          `La suma del pago mixto (${formatCOP(sum)}) debe ser igual al total (${formatCOP(totals.total)}).`
        );
        return;
      }
      payload.payments = parts;
    } else {
      payload.payment_method = state.paymentMethod;
    }

    const rawCashRec = document.getElementById('cash-received').value;
    if (rawCashRec !== '') {
      payload.cash_received = Math.round(Number(rawCashRec) || 0);
    }

    const btn = document.getElementById('place-order-btn');
    btn.disabled = true;
    try {
      const isEditing = Boolean(state.editingOrderId);
      const endpoint = isEditing ? `/api/orders/${state.editingOrderId}` : '/api/orders';
      const method = isEditing ? 'PUT' : 'POST';

      const { order } = await api(endpoint, {
        method,
        body: JSON.stringify(payload),
      });

      state.lastCreatedOrder = order;
      document.getElementById('last-receipt-btn').classList.remove('hidden');

      resetOrderForm();
      await Promise.all([loadOrders(), loadProducts(), loadCashRegister()]);
      if (isAdmin()) await loadIngredients();
      showToast(
        isEditing
          ? `Pedido ${order.order_number} actualizado (${formatCOP(order.total)}).`
          : `Pedido ${order.order_number} registrado (${formatCOP(order.total)}).`
      );
    } catch (err) {
      showBoxError('order-error', err.message);
    } finally {
      btn.disabled = false;
    }
  }

  // ================= RECIBO IMPRIMIBLE 80 MM =================
  function openReceiptModal(order) {
    if (!order) return;
    const area = document.getElementById('receipt-print-area');
    const createdStr = new Date(order.created_at).toLocaleString('es-CO', {
      dateStyle: 'short',
      timeStyle: 'short',
    });

    const itemsHtml = (order.items || [])
      .map((it) => {
        const mods = Array.isArray(it.modifiers) ? it.modifiers : [];
        const modsHtml = mods.length
          ? `<div class="receipt-subline">${escapeHtml(mods.map((m) => m.name).join(', '))}</div>`
          : '';
        const noteHtml = it.note ? `<div class="receipt-subline">Nota: ${escapeHtml(it.note)}</div>` : '';
        return `
          <div class="receipt-row">
            <span>${it.quantity}x ${escapeHtml(it.product_name)}</span>
            <span>${formatCOP(it.subtotal)}</span>
          </div>
          ${modsHtml}
          ${noteHtml}`;
      })
      .join('');

    const paymentsHtml = (order.payments || [])
      .map(
        (p) => `<div class="receipt-row"><span>Pago ${escapeHtml(p.method)}</span><span>${formatCOP(p.amount)}</span></div>`
      )
      .join('');

    area.innerHTML = `
      <div class="receipt-center">
        <div class="receipt-bold">CAFÉ BRUMA</div>
        <div>NIT 901.234.567-8</div>
        <div>Bogotá D.C., Colombia</div>
      </div>
      <div class="receipt-divider"></div>
      <div>Pedido: <strong>${escapeHtml(order.order_number)}</strong></div>
      <div>Fecha: ${escapeHtml(createdStr)}</div>
      <div>Cliente: ${escapeHtml(order.customer_name)}</div>
      <div>Mesa: ${escapeHtml(order.table_number)} (${escapeHtml(order.order_type)})</div>
      <div>Cajero: ${escapeHtml(order.created_by_name || 'Sistema')}</div>
      <div class="receipt-divider"></div>
      ${itemsHtml}
      <div class="receipt-divider"></div>
      <div class="receipt-row"><span>Subtotal</span><span>${formatCOP(order.subtotal || order.total)}</span></div>
      ${order.discount_amount > 0 ? `<div class="receipt-row"><span>Descuento</span><span>- ${formatCOP(order.discount_amount)}</span></div>` : ''}
      ${order.tip_amount > 0 ? `<div class="receipt-row"><span>Propina</span><span>+ ${formatCOP(order.tip_amount)}</span></div>` : ''}
      <div class="receipt-row receipt-bold"><span>TOTAL (COP)</span><span>${formatCOP(order.total)}</span></div>
      <div class="receipt-divider"></div>
      ${paymentsHtml || `<div class="receipt-row"><span>Pago</span><span>${escapeHtml(order.payment_method)}</span></div>`}
      ${order.cash_received !== null && order.cash_received !== undefined ? `<div class="receipt-row"><span>Efectivo recibido</span><span>${formatCOP(order.cash_received)}</span></div>` : ''}
      ${order.change_amount > 0 ? `<div class="receipt-row receipt-bold"><span>Cambio</span><span>${formatCOP(order.change_amount)}</span></div>` : ''}
      <div class="receipt-divider"></div>
      <div class="receipt-center">¡Gracias por tu visita!</div>
    `;

    document.getElementById('receipt-modal').classList.remove('hidden');
  }

  // ================= PEDIDOS Y MÁQUINA DE ESTADOS =================
  function statusCssClass(status) {
    if (status === 'En preparación') return 'status-En-preparacion';
    return `status-${status}`;
  }

  function renderOrdersView() {
    if (state.summary) {
      document.getElementById('kpi-total').textContent = state.summary.total_orders;
      document.getElementById('kpi-pending').textContent = state.summary.pending_count;
      document.getElementById('kpi-preparing').textContent = state.summary.preparing_count;
      document.getElementById('kpi-ready').textContent = state.summary.ready_count ?? 0;
      document.getElementById('kpi-delivered').textContent = state.summary.delivered_count;
      document.getElementById('kpi-sales').textContent = formatCOP(state.summary.total_sales);
    }

    const container = document.getElementById('orders-list');
    const pagInfo = document.getElementById('pagination-info');
    const prevBtn = document.getElementById('prev-page-btn');
    const nextBtn = document.getElementById('next-page-btn');
    if (pagInfo && state.pagination) {
      pagInfo.textContent = `Página ${state.pagination.page} de ${state.pagination.totalPages} (${state.pagination.total} pedidos)`;
      prevBtn.disabled = state.pagination.page <= 1;
      nextBtn.disabled = state.pagination.page >= state.pagination.totalPages;
    }

    if (state.orders.length === 0) {
      container.innerHTML = `<div class="empty-cart full-span">
        <p>No hay pedidos con estos filtros</p>
        <span>Prueba ajustar las fechas o criterios de búsqueda.</span>
      </div>`;
      return;
    }

    const admin = isAdmin();
    container.innerHTML = state.orders
      .map((ord) => {
        const time = new Date(ord.created_at).toLocaleTimeString('es-CO', {
          hour: '2-digit',
          minute: '2-digit',
        });

        const itemsHtml = (ord.items || [])
          .map((it) => {
            const mods = Array.isArray(it.modifiers) && it.modifiers.length
              ? ` (${it.modifiers.map((m) => m.name).join(', ')})`
              : '';
            return `<div class="order-item-line">
              <span>${it.quantity}× ${escapeHtml(it.product_name)}${escapeHtml(mods)}</span>
              <strong>${formatCOP(it.subtotal)}</strong>
            </div>`;
          })
          .join('');

        let actionsHtml = '';
        if (ord.status === 'Pendiente') {
          actionsHtml = `
            <button type="button" class="btn-status" data-edit-order="${ord.id}">Editar</button>
            <button type="button" class="btn-status" data-order-id="${ord.id}" data-next-status="En preparación">En preparación</button>
          `;
        } else if (ord.status === 'En preparación') {
          actionsHtml = `
            <button type="button" class="btn-status" data-order-id="${ord.id}" data-next-status="Listo">Marcar Listo</button>
          `;
        } else if (ord.status === 'Listo') {
          actionsHtml = `
            <button type="button" class="btn-status btn-deliver" data-order-id="${ord.id}" data-next-status="Entregado">Entregado</button>
          `;
        } else if (ord.status === 'Entregado') {
          actionsHtml = `<span class="delivered-lock">✓ Entregado</span>`;
        } else if (ord.status === 'Cancelado') {
          actionsHtml = `<span class="cancel-note">Motivo: ${escapeHtml(ord.cancellation_reason || 'N/A')}</span>`;
        }

        if (admin && ['Pendiente', 'En preparación', 'Listo'].includes(ord.status)) {
          actionsHtml += `<button type="button" class="btn-status btn-cancel" data-cancel-order="${ord.id}" data-order-num="${escapeHtml(ord.order_number)}">Cancelar</button>`;
        }

        actionsHtml += `<button type="button" class="btn-status" data-reprint-order="${ord.id}">Recibo</button>`;

        const paymentDetail =
          ord.payment_method === 'Mixto' && Array.isArray(ord.payments) && ord.payments.length > 0
            ? `Mixto (${ord.payments.map((p) => `${p.method}: ${formatCOP(p.amount)}`).join(' + ')})`
            : ord.payment_method;

        return `
          <article class="order-card">
            <div class="order-card-head">
              <div>
                <div class="order-num">${escapeHtml(ord.order_number)} · ${time}</div>
                <div class="order-customer">${escapeHtml(ord.customer_name)}</div>
                <div class="order-meta">${escapeHtml(ord.table_number)} · ${escapeHtml(ord.order_type)} · ${escapeHtml(paymentDetail)}</div>
              </div>
              <span class="status-badge ${statusCssClass(ord.status)}">${escapeHtml(ord.status)}</span>
            </div>
            <div class="order-items-box">${itemsHtml}</div>
            <div class="order-card-foot">
              <div>
                <span class="order-total-val">${formatCOP(ord.total)}</span>
                ${ord.change_amount > 0 ? `<div class="order-meta">Cambio: ${formatCOP(ord.change_amount)}</div>` : ''}
              </div>
              <div class="status-actions">${actionsHtml}</div>
            </div>
          </article>`;
      })
      .join('');
  }

  async function changeOrderStatus(orderId, nextStatus, cancellationReason = '') {
    showBoxError('orders-error', '');
    try {
      await api(`/api/orders/${orderId}/status`, {
        method: 'PATCH',
        body: JSON.stringify({
          status: nextStatus,
          ...(cancellationReason ? { cancellation_reason: cancellationReason } : {}),
        }),
      });
      await Promise.all([loadOrders(), loadKitchenOrders()]);
      showToast(`Estado actualizado a "${nextStatus}".`);
      return true;
    } catch (err) {
      showBoxError('orders-error', err.message);
      showToast(err.message, true);
      return false;
    }
  }

  // ================= TABLERO DE COCINA (/cocina) =================
  function getWaitMinutes(createdAt) {
    return Math.max(0, Math.floor((Date.now() - new Date(createdAt).getTime()) / 60000));
  }

  function renderKitchenColumn(orders, nextStatus, nextLabel) {
    if (orders.length === 0) {
      return '<div class="empty-cart"><p>Sin pedidos aquí</p></div>';
    }
    return orders
      .map((ord) => {
        const mins = getWaitMinutes(ord.created_at);
        const urgent = mins >= 10 && ord.status !== 'Listo';
        const itemsHtml = (ord.items || [])
          .map((it) => {
            const mods = Array.isArray(it.modifiers) && it.modifiers.length
              ? ` (${it.modifiers.map((m) => m.name).join(', ')})`
              : '';
            const note = it.note ? ` — Nota: ${it.note}` : '';
            return `<div class="order-item-line">
              <span><strong>${it.quantity}×</strong> ${escapeHtml(it.product_name)}${escapeHtml(mods)}${escapeHtml(note)}</span>
            </div>`;
          })
          .join('');

        return `
          <article class="kitchen-card">
            <div class="kitchen-card-head">
              <div>
                <div class="order-num">${escapeHtml(ord.order_number)}</div>
                <div class="order-customer">${escapeHtml(ord.customer_name)}</div>
                <div class="order-meta">${escapeHtml(ord.table_number)} · ${escapeHtml(ord.order_type)}</div>
              </div>
              <span class="wait-badge ${urgent ? 'urgent' : ''}">⏱ ${mins} min</span>
            </div>
            <div class="order-items-box">${itemsHtml}</div>
            <button type="button" class="btn-primary btn-block" data-kitchen-order="${ord.id}" data-next-status="${nextStatus}">
              ${nextLabel}
            </button>
          </article>`;
      })
      .join('');
  }

  function renderKitchenBoard() {
    const pending = state.kitchenOrders.filter((o) => o.status === 'Pendiente');
    const preparing = state.kitchenOrders.filter((o) => o.status === 'En preparación');
    const ready = state.kitchenOrders.filter((o) => o.status === 'Listo');

    const cPend = document.getElementById('k-count-pending');
    const cPrep = document.getElementById('k-count-prep');
    const cReady = document.getElementById('k-count-ready');
    if (!cPend) return;

    cPend.textContent = String(pending.length);
    cPrep.textContent = String(preparing.length);
    cReady.textContent = String(ready.length);

    document.getElementById('kitchen-col-pending').innerHTML = renderKitchenColumn(
      pending,
      'En preparación',
      'Iniciar preparación'
    );
    document.getElementById('kitchen-col-preparing').innerHTML = renderKitchenColumn(
      preparing,
      'Listo',
      'Marcar Listo'
    );
    document.getElementById('kitchen-col-ready').innerHTML = renderKitchenColumn(
      ready,
      'Entregado',
      'Entregado'
    );
  }

  // ================= ADMIN: PRODUCTOS, MESAS, MODIFICADORES Y USUARIOS =================
  function renderAdminProducts() {
    const wrap = document.getElementById('admin-products-list');
    wrap.innerHTML = `
      <table class="admin-table">
        <thead>
          <tr>
            <th>Producto</th>
            <th>Categoría</th>
            <th>Precio (COP)</th>
            <th>Estado</th>
            <th>Acción</th>
          </tr>
        </thead>
        <tbody>
          ${state.allProducts
            .map(
              (p) => `<tr>
                <td><strong>${escapeHtml(p.name)}</strong></td>
                <td>${escapeHtml(p.category)}</td>
                <td>${formatCOP(p.price)}</td>
                <td>${p.available ? 'Disponible' : 'Oculto'}</td>
                <td>
                  <div class="status-actions">
                    <button type="button" class="btn-status" data-toggle-product="${p.id}" data-available="${!p.available}">
                      ${p.available ? 'Desactivar' : 'Activar'}
                    </button>
                    <button type="button" class="btn-status" data-open-recipe="${p.id}">Receta</button>
                  </div>
                </td>
              </tr>`
            )
            .join('')}
        </tbody>
      </table>`;
  }

  function renderAdminCategories() {
    const wrap = document.getElementById('admin-categories-list');
    if (!wrap) return;
    wrap.innerHTML = `
      <table class="admin-table">
        <thead>
          <tr>
            <th>Categoría</th>
            <th>Estado</th>
            <th>Acciones</th>
          </tr>
        </thead>
        <tbody>
          ${state.allCategories
            .map(
              (c) => `<tr>
                <td><strong>${escapeHtml(c.name)}</strong></td>
                <td>${c.active ? 'Activa' : 'Inactiva'}</td>
                <td>
                  <button type="button" class="btn-status" data-toggle-category="${c.id}" data-active="${!c.active}">
                    ${c.active ? 'Desactivar' : 'Activar'}
                  </button>
                </td>
              </tr>`
            )
            .join('')}
        </tbody>
      </table>`;
  }

  // ================= VISTA CAJA =================
  function renderCashView() {
    const reg = state.cashRegister;
    const closedPanel = document.getElementById('cash-closed-panel');
    const openPanel = document.getElementById('cash-open-panel');
    if (!closedPanel || !openPanel) return;

    closedPanel.classList.toggle('hidden', Boolean(reg));
    openPanel.classList.toggle('hidden', !reg);

    if (reg) {
      document.getElementById('cash-kpi-open').textContent = formatCOP(reg.opening_amount);
      document.getElementById('cash-kpi-cash').textContent = formatCOP(reg.sales_cash);
      document.getElementById('cash-kpi-card').textContent = formatCOP(reg.sales_card);
      document.getElementById('cash-kpi-nequi').textContent = formatCOP(reg.sales_nequi);
      document.getElementById('cash-kpi-out').textContent = formatCOP(reg.total_withdrawals);
      document.getElementById('cash-kpi-expected').textContent = formatCOP(reg.expected_cash);

      const countedInput = document.getElementById('cash-counted-amount');
      if (countedInput.value === '') countedInput.value = String(reg.expected_cash);
      updateCashDiffPreview();

      const movWrap = document.getElementById('cash-movements-list');
      const movs = reg.movements || [];
      movWrap.innerHTML =
        movs.length === 0
          ? '<p class="modal-sub">No hay retiros, gastos ni ingresos registrados en este turno.</p>'
          : `<table class="admin-table">
              <thead><tr><th>Hora</th><th>Tipo</th><th>Descripción</th><th>Monto</th><th>Usuario</th></tr></thead>
              <tbody>
                ${movs
                  .map(
                    (m) => `<tr>
                      <td>${new Date(m.created_at).toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' })}</td>
                      <td><strong>${escapeHtml(m.type)}</strong></td>
                      <td>${escapeHtml(m.description)}</td>
                      <td>${formatCOP(m.amount)}</td>
                      <td>${escapeHtml(m.created_by_name || '')}</td>
                    </tr>`
                  )
                  .join('')}
              </tbody>
            </table>`;
    }

    const histWrap = document.getElementById('cash-history-list');
    if (histWrap) {
      histWrap.innerHTML =
        state.cashHistory.length === 0
          ? '<p class="modal-sub">Aún no hay cierres de caja registrados.</p>'
          : `<table class="admin-table">
              <thead>
                <tr><th>Cierre</th><th>Responsable</th><th>Base</th><th>Ventas</th><th>Esperado</th><th>Contado</th><th>Diferencia</th></tr>
              </thead>
              <tbody>
                ${state.cashHistory
                  .map(
                    (h) => `<tr>
                      <td>${new Date(h.closed_at).toLocaleString('es-CO', { dateStyle: 'short', timeStyle: 'short' })}</td>
                      <td>${escapeHtml(h.closed_by_name || h.opened_by_name)}</td>
                      <td>${formatCOP(h.opening_amount)}</td>
                      <td>${formatCOP(h.total_sales)}</td>
                      <td>${formatCOP(h.expected_cash)}</td>
                      <td>${formatCOP(h.counted_cash)}</td>
                      <td><strong>${formatCOP(h.difference_amount)}</strong></td>
                    </tr>`
                  )
                  .join('')}
              </tbody>
            </table>`;
    }
  }

  function updateCashDiffPreview() {
    if (!state.cashRegister) return;
    const counted = Math.round(Number(document.getElementById('cash-counted-amount').value) || 0);
    const diff = counted - state.cashRegister.expected_cash;
    const el = document.getElementById('cash-diff-preview');
    el.textContent = `Diferencia: ${formatCOP(diff)} (${diff === 0 ? 'Cuadrada' : diff > 0 ? 'Sobrante' : 'Faltante'})`;
    el.classList.toggle('short', diff < 0);
  }

  // ================= VISTA INVENTARIO Y RECETAS =================
  function renderInventoryView() {
    const alertEl = document.getElementById('low-stock-alert');
    const lowItems = state.ingredients.filter((i) => i.active && i.low_stock);
    if (lowItems.length > 0) {
      alertEl.textContent = `⚠ Alerta de stock bajo: ${lowItems.map((i) => `${i.name} (${i.stock} ${i.unit})`).join(', ')}`;
      alertEl.classList.remove('hidden');
    } else {
      alertEl.classList.add('hidden');
    }

    const wrap = document.getElementById('admin-ingredients-list');
    if (wrap) {
      wrap.innerHTML = `
        <table class="admin-table">
          <thead>
            <tr><th>Insumo</th><th>Stock</th><th>Mínimo</th><th>Estado</th><th>Ajuste rápido</th></tr>
          </thead>
          <tbody>
            ${state.ingredients
              .map(
                (i) => `<tr>
                  <td><strong>${escapeHtml(i.name)}</strong></td>
                  <td>${i.stock} ${escapeHtml(i.unit)}</td>
                  <td>${i.min_stock} ${escapeHtml(i.unit)}</td>
                  <td>
                    <span class="status-badge ${i.low_stock ? 'status-Cancelado' : 'status-Entregado'}">
                      ${i.low_stock ? 'Stock bajo' : 'OK'}
                    </span>
                  </td>
                  <td>
                    <div class="status-actions">
                      <button type="button" class="btn-status" data-adjust-ing="${i.id}" data-delta="100">+100</button>
                      <button type="button" class="btn-status" data-adjust-ing="${i.id}" data-delta="10">+10</button>
                      <button type="button" class="btn-status" data-adjust-ing="${i.id}" data-delta="-10">-10</button>
                    </div>
                  </td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>`;
    }

    const prodSel = document.getElementById('recipe-product-select');
    const ingSel = document.getElementById('recipe-ing-select');
    if (prodSel && state.allProducts.length > 0) {
      const prevP = prodSel.value;
      prodSel.innerHTML = state.allProducts
        .map((p) => `<option value="${p.id}">${escapeHtml(p.name)} (${escapeHtml(p.category)})</option>`)
        .join('');
      if (state.allProducts.some((p) => String(p.id) === prevP)) {
        prodSel.value = prevP;
      } else {
        loadRecipeForProduct(Number(prodSel.value));
      }
    }
    if (ingSel && state.ingredients.length > 0) {
      ingSel.innerHTML = state.ingredients
        .map((i) => `<option value="${i.id}">${escapeHtml(i.name)} (${escapeHtml(i.unit)})</option>`)
        .join('');
    }
  }

  async function loadRecipeForProduct(productId) {
    if (!productId) return;
    const data = await api(`/api/products/${productId}/recipe`);
    state.recipeDraft = (data.recipe || []).map((r) => ({
      ingredient_id: r.ingredient_id,
      ingredient_name: r.ingredient_name,
      unit: r.unit,
      quantity_required: r.quantity_required,
    }));
    renderRecipeDraft();
  }

  function renderRecipeDraft() {
    const wrap = document.getElementById('recipe-lines-list');
    if (!wrap) return;
    wrap.innerHTML =
      state.recipeDraft.length === 0
        ? '<p class="modal-sub">Este producto aún no tiene receta asignada.</p>'
        : `<table class="admin-table">
            <thead><tr><th>Insumo</th><th>Cantidad por unidad</th><th>Quitar</th></tr></thead>
            <tbody>
              ${state.recipeDraft
                .map(
                  (r, idx) => `<tr>
                    <td><strong>${escapeHtml(r.ingredient_name)}</strong></td>
                    <td>${r.quantity_required} ${escapeHtml(r.unit)}</td>
                    <td><button type="button" class="btn-status btn-cancel" data-remove-recipe-idx="${idx}">Quitar</button></td>
                  </tr>`
                )
                .join('')}
            </tbody>
          </table>`;
  }

  function renderAdminTables() {
    const wrap = document.getElementById('admin-tables-list');
    if (!wrap) return;
    wrap.innerHTML = `
      <table class="admin-table">
        <thead>
          <tr>
            <th>Mesa</th>
            <th>Capacidad</th>
            <th>Estado</th>
            <th>Acción</th>
          </tr>
        </thead>
        <tbody>
          ${state.allTables
            .map(
              (t) => `<tr>
                <td><strong>${escapeHtml(t.name)}</strong></td>
                <td>${t.capacity} pers.</td>
                <td>${t.active ? 'Activa' : 'Inactiva'}</td>
                <td>
                  <button type="button" class="btn-status" data-toggle-table="${t.id}" data-active="${!t.active}">
                    ${t.active ? 'Desactivar' : 'Activar'}
                  </button>
                </td>
              </tr>`
            )
            .join('')}
        </tbody>
      </table>`;
  }

  function renderAdminModifiers() {
    const wrap = document.getElementById('admin-modifiers-list');
    if (!wrap) return;
    wrap.innerHTML = `
      <table class="admin-table">
        <thead>
          <tr>
            <th>Modificador</th>
            <th>Grupo</th>
            <th>Categoría</th>
            <th>Adicional</th>
            <th>Estado</th>
            <th>Acción</th>
          </tr>
        </thead>
        <tbody>
          ${state.allModifiers
            .map(
              (m) => `<tr>
                <td><strong>${escapeHtml(m.name)}</strong></td>
                <td>${escapeHtml(m.group_name)}</td>
                <td>${escapeHtml(m.applies_to_category || 'Todas')}</td>
                <td>${formatCOP(m.extra_price)}</td>
                <td>${m.active ? 'Activo' : 'Inactivo'}</td>
                <td>
                  <button type="button" class="btn-status" data-toggle-mod="${m.id}" data-active="${!m.active}">
                    ${m.active ? 'Desactivar' : 'Activar'}
                  </button>
                </td>
              </tr>`
            )
            .join('')}
        </tbody>
      </table>`;
  }

  function renderAdminUsers() {
    const wrap = document.getElementById('admin-users-list');
    if (!wrap) return;
    wrap.innerHTML = `
      <table class="admin-table">
        <thead>
          <tr>
            <th>Nombre</th>
            <th>Correo</th>
            <th>Rol</th>
            <th>Estado</th>
            <th>Acciones</th>
          </tr>
        </thead>
        <tbody>
          ${state.users
            .map((u) => {
              const isSelf = u.id === state.user?.id;
              return `<tr>
                <td><strong>${escapeHtml(u.name)}</strong></td>
                <td>${escapeHtml(u.email)}</td>
                <td>
                  <select class="inline-select" data-user-role="${u.id}" ${isSelf ? 'disabled title="No puedes cambiar tu propio rol"' : ''}>
                    <option value="cajero" ${u.role === 'cajero' ? 'selected' : ''}>cajero</option>
                    <option value="admin" ${u.role === 'admin' ? 'selected' : ''}>admin</option>
                  </select>
                </td>
                <td>
                  <span class="status-badge ${u.active ? 'status-Entregado' : 'status-Pendiente'}">
                    ${u.active ? 'Activo' : 'Inactivo'}
                  </span>
                </td>
                <td>
                  <div class="status-actions">
                    <button type="button" class="btn-status" data-toggle-user="${u.id}" data-active="${!u.active}" ${isSelf ? 'disabled' : ''}>
                      ${u.active ? 'Desactivar' : 'Activar'}
                    </button>
                    <button type="button" class="btn-status" data-reset-user="${u.id}" data-user-name="${escapeHtml(u.name)}">
                      Resetear clave
                    </button>
                  </div>
                </td>
              </tr>`;
            })
            .join('')}
        </tbody>
      </table>`;
  }

  async function handleAddProduct(e) {
    e.preventDefault();
    showBoxError('product-form-error', '');
    const name = document.getElementById('prod-name').value.trim();
    const category = document.getElementById('prod-category').value;
    const priceRaw = document.getElementById('prod-price').value;
    const description = document.getElementById('prod-desc').value.trim();

    if (!name) {
      showBoxError('product-form-error', 'El nombre del producto es obligatorio.');
      return;
    }
    const price = Number(priceRaw);
    if (!Number.isFinite(price) || price < 0) {
      showBoxError('product-form-error', 'Los precios no pueden ser negativos.');
      return;
    }

    try {
      await api('/api/products', {
        method: 'POST',
        body: JSON.stringify({ name, category, price, description }),
      });
      document.getElementById('product-form').reset();
      await loadProducts();
      showToast(`Producto "${name}" agregado al menú.`);
    } catch (err) {
      showBoxError('product-form-error', err.message);
    }
  }

  async function handleCreateUser(e) {
    e.preventDefault();
    showBoxError('user-form-error', '');
    const name = document.getElementById('new-user-name').value.trim();
    const email = document.getElementById('new-user-email').value.trim();
    const password = document.getElementById('new-user-password').value;
    const role = document.getElementById('new-user-role').value;

    try {
      await api('/api/users', {
        method: 'POST',
        body: JSON.stringify({ name, email, password, role }),
      });
      document.getElementById('user-form').reset();
      await loadUsers();
      showToast(`Usuario "${name}" creado correctamente.`);
    } catch (err) {
      showBoxError('user-form-error', err.message);
    }
  }

  function openResetModal(userId, userName) {
    document.getElementById('reset-user-id').value = String(userId);
    document.getElementById('reset-user-label').textContent = `Nueva contraseña para ${userName}`;
    document.getElementById('reset-new-password').value = '';
    showBoxError('reset-pass-error', '');
    document.getElementById('reset-pass-modal').classList.remove('hidden');
    document.getElementById('reset-new-password').focus();
  }

  function closeResetModal() {
    document.getElementById('reset-pass-modal').classList.add('hidden');
  }

  // ================= NAVEGACIÓN Y EVENTOS =================
  function switchView(view, pushUrl = true) {
    if (!isAdmin() && ['products', 'tables', 'users', 'inventory', 'reports'].includes(view)) {
      view = 'menu';
    }
    state.activeView = view;
    document.querySelectorAll('.nav-item').forEach((btn) => {
      const isMatch = btn.dataset.nav === view;
      btn.classList.toggle('active', isMatch);
      if (isMatch) {
        btn.setAttribute('aria-current', 'page');
      } else {
        btn.removeAttribute('aria-current');
      }
    });
    document.getElementById('view-menu').classList.toggle('hidden', view !== 'menu');
    document.getElementById('view-orders').classList.toggle('hidden', view !== 'orders');
    document.getElementById('view-kitchen').classList.toggle('hidden', view !== 'kitchen');
    document.getElementById('view-cash').classList.toggle('hidden', view !== 'cash');
    document.getElementById('view-products').classList.toggle('hidden', view !== 'products');
    document.getElementById('view-inventory').classList.toggle('hidden', view !== 'inventory');
    document.getElementById('view-tables').classList.toggle('hidden', view !== 'tables');
    document.getElementById('view-users').classList.toggle('hidden', view !== 'users');
    document.getElementById('view-reports').classList.toggle('hidden', view !== 'reports');

    if (pushUrl) {
      const targetPath = view === 'kitchen' ? '/cocina' : '/';
      if (window.location.pathname !== targetPath) {
        window.history.pushState({}, '', targetPath);
      }
    }

    if (view === 'orders') loadOrders();
    if (view === 'kitchen') loadKitchenOrders();
    if (view === 'cash') loadCashRegister();
    if (view === 'inventory' && isAdmin()) loadIngredients();
    if (view === 'users' && isAdmin()) loadUsers();
    if (view === 'reports' && isAdmin()) loadReportsDashboard();
  }

  function wireEvents() {
    document.querySelectorAll('[data-fill-email]').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.getElementById('login-email').value = btn.dataset.fillEmail;
        document.getElementById('login-password').value = btn.dataset.fillPass;
        showBoxError('login-error', '');
      });
    });

    document.getElementById('login-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      showBoxError('login-error', '');
      const email = document.getElementById('login-email').value.trim();
      const password = document.getElementById('login-password').value;
      try {
        const data = await api('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ email, password }),
        });
        setAuthSession(data.token, data.user);
      } catch (err) {
        showBoxError('login-error', err.message);
      }
    });

    document.getElementById('logout-btn').addEventListener('click', () => logout(true));

    document.querySelectorAll('[data-nav]').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.nav));
    });

    let searchDebounce = null;
    document.getElementById('global-search').addEventListener('input', (e) => {
      state.searchQuery = e.target.value;
      renderProductGrid();
      clearTimeout(searchDebounce);
      searchDebounce = setTimeout(() => {
        state.pagination.page = 1;
        loadOrders();
      }, 200);
    });

    document.getElementById('category-bar').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-category]');
      if (!btn) return;
      state.activeCategory = btn.dataset.category;
      renderCategories();
      renderProductGrid();
    });

    // Grid de productos: rápido (+/-) o personalizar
    document.getElementById('product-grid').addEventListener('click', (e) => {
      const custBtn = e.target.closest('[data-customize]');
      if (custBtn) {
        openModifierModal(Number(custBtn.dataset.customize));
        return;
      }
      const stepBtn = e.target.closest('[data-quick-step]');
      if (!stepBtn) return;
      updateQuickProduct(Number(stepBtn.dataset.id), Number(stepBtn.dataset.quickStep));
    });

    document.getElementById('cart-items').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-cart-step]');
      if (!btn) return;
      updateCartEntryByKey(btn.dataset.cartKey, Number(btn.dataset.cartStep));
    });

    document.getElementById('clear-cart-btn').addEventListener('click', () => {
      resetOrderForm();
      showBoxError('order-error', '');
    });

    document.getElementById('cancel-edit-btn').addEventListener('click', () => {
      resetOrderForm();
      showToast('Edición cancelada.');
    });

    // Descuento, propina y pagos en vivo
    document.getElementById('discount-type').addEventListener('change', (e) => {
      const valInput = document.getElementById('discount-value');
      valInput.disabled = e.target.value === 'none';
      if (e.target.value === 'none') valInput.value = '0';
      renderCart();
    });
    ['discount-value', 'tip-amount', 'cash-received', 'mix-cash', 'mix-card', 'mix-nequi'].forEach(
      (id) => {
        document.getElementById(id).addEventListener('input', () => renderCart());
      }
    );

    document.querySelectorAll('[data-payment]').forEach((btn) => {
      btn.addEventListener('click', () => selectPaymentMethod(btn.dataset.payment));
    });

    document.getElementById('place-order-btn').addEventListener('click', submitOrder);
    document.getElementById('last-receipt-btn').addEventListener('click', () => {
      if (state.lastCreatedOrder) openReceiptModal(state.lastCreatedOrder);
    });
    document.getElementById('refresh-orders-btn').addEventListener('click', loadOrders);

    // Modal modificadores
    document.getElementById('mod-groups-container').addEventListener('click', (e) => {
      const chip = e.target.closest('[data-mod-id]');
      if (!chip) return;
      const id = Number(chip.dataset.modId);
      if (state.modalSelectedModIds.has(id)) {
        state.modalSelectedModIds.delete(id);
        chip.classList.remove('selected');
      } else {
        state.modalSelectedModIds.add(id);
        chip.classList.add('selected');
      }
      updateModifierPreview();
    });
    document.getElementById('mod-item-qty').addEventListener('input', updateModifierPreview);
    document.getElementById('close-mod-modal').addEventListener('click', closeModifierModal);
    document.getElementById('cancel-mod-modal').addEventListener('click', closeModifierModal);
    document.getElementById('confirm-mod-modal').addEventListener('click', () => {
      if (!state.modalProduct) return;
      const qty = Math.max(1, Math.round(Number(document.getElementById('mod-item-qty').value) || 1));
      const note = document.getElementById('mod-item-note').value;
      addCartItem(state.modalProduct, qty, [...state.modalSelectedModIds], note);
      closeModifierModal();
    });

    // Filtros y acciones en Pedidos
    document.getElementById('order-status-filters').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-status]');
      if (!btn) return;
      state.orderStatusFilter = btn.dataset.status;
      state.pagination.page = 1;
      document.querySelectorAll('#order-status-filters .filter-pill').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
      loadOrders();
    });

    const bindOrderFilter = (id, key) => {
      document.getElementById(id).addEventListener('change', (e) => {
        state.orderFilters[key] = e.target.value;
        state.pagination.page = 1;
        loadOrders();
      });
    };
    bindOrderFilter('filter-date-from', 'date_from');
    bindOrderFilter('filter-date-to', 'date_to');
    bindOrderFilter('filter-cashier', 'cashier_id');
    bindOrderFilter('filter-order-type', 'order_type');
    bindOrderFilter('filter-payment-method', 'payment_method');

    document.getElementById('clear-order-filters').addEventListener('click', () => {
      state.orderStatusFilter = 'Todos';
      state.orderFilters = {
        date_from: '',
        date_to: '',
        cashier_id: 'Todos',
        order_type: 'Todas',
        payment_method: 'Todos',
      };
      state.pagination.page = 1;
      document.getElementById('filter-date-from').value = '';
      document.getElementById('filter-date-to').value = '';
      document.getElementById('filter-cashier').value = 'Todos';
      document.getElementById('filter-order-type').value = 'Todas';
      document.getElementById('filter-payment-method').value = 'Todos';
      document.querySelectorAll('#order-status-filters .filter-pill').forEach((b) => {
        b.classList.toggle('active', b.dataset.status === 'Todos');
      });
      loadOrders();
    });

    document.getElementById('prev-page-btn').addEventListener('click', () => {
      if (state.pagination.page > 1) {
        state.pagination.page -= 1;
        loadOrders();
      }
    });

    document.getElementById('next-page-btn').addEventListener('click', () => {
      if (state.pagination.page < state.pagination.totalPages) {
        state.pagination.page += 1;
        loadOrders();
      }
    });

    // Alerta de pedido Listo para cajeros
    document.getElementById('ready-alert-goto').addEventListener('click', () => {
      document.getElementById('ready-alert-banner').classList.add('hidden');
      switchView('orders');
    });
    document.getElementById('ready-alert-dismiss').addEventListener('click', () => {
      document.getElementById('ready-alert-banner').classList.add('hidden');
    });

    // Cocina (/cocina)
    document.getElementById('toggle-sound-btn').addEventListener('click', (e) => {
      state.soundEnabled = !state.soundEnabled;
      e.target.textContent = state.soundEnabled ? 'Sonido: Activado' : 'Sonido: Silenciado';
      if (state.soundEnabled) playChime('new');
    });
    document.getElementById('refresh-kitchen-btn').addEventListener('click', loadKitchenOrders);
    document.getElementById('view-kitchen').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-kitchen-order]');
      if (!btn) return;
      changeOrderStatus(Number(btn.dataset.kitchenOrder), btn.dataset.nextStatus);
    });
    window.addEventListener('popstate', () => {
      if (!state.user) return;
      switchView(window.location.pathname === '/cocina' ? 'kitchen' : 'menu', false);
    });

    document.getElementById('orders-list').addEventListener('click', (e) => {
      const editBtn = e.target.closest('[data-edit-order]');
      if (editBtn) {
        loadOrderIntoEditor(Number(editBtn.dataset.editOrder));
        return;
      }

      const reprintBtn = e.target.closest('[data-reprint-order]');
      if (reprintBtn) {
        const ord = state.orders.find((o) => o.id === Number(reprintBtn.dataset.reprintOrder));
        if (ord) openReceiptModal(ord);
        return;
      }

      const cancelBtn = e.target.closest('[data-cancel-order]');
      if (cancelBtn) {
        document.getElementById('cancel-order-id').value = cancelBtn.dataset.cancelOrder;
        document.getElementById('cancel-order-label').textContent = `Pedido ${cancelBtn.dataset.orderNum}`;
        document.getElementById('cancel-reason-input').value = '';
        showBoxError('cancel-order-error', '');
        document.getElementById('cancel-order-modal').classList.remove('hidden');
        document.getElementById('cancel-reason-input').focus();
        return;
      }

      const statusBtn = e.target.closest('[data-next-status]');
      if (!statusBtn) return;
      changeOrderStatus(Number(statusBtn.dataset.orderId), statusBtn.dataset.nextStatus);
    });

    // Modal cancelación
    const closeCancelModal = () => document.getElementById('cancel-order-modal').classList.add('hidden');
    document.getElementById('close-cancel-modal').addEventListener('click', closeCancelModal);
    document.getElementById('abort-cancel-modal').addEventListener('click', closeCancelModal);
    document.getElementById('cancel-order-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      showBoxError('cancel-order-error', '');
      const id = Number(document.getElementById('cancel-order-id').value);
      const reason = document.getElementById('cancel-reason-input').value.trim();
      if (!reason) {
        showBoxError('cancel-order-error', 'Debes escribir el motivo de cancelación.');
        return;
      }
      const ok = await changeOrderStatus(id, 'Cancelado', reason);
      if (ok) closeCancelModal();
    });

    // Modal recibo
    const closeReceiptModal = () => document.getElementById('receipt-modal').classList.add('hidden');
    document.getElementById('close-receipt-modal').addEventListener('click', closeReceiptModal);
    document.getElementById('close-receipt-btn').addEventListener('click', closeReceiptModal);
    document.getElementById('print-receipt-btn').addEventListener('click', () => window.print());

    // Productos y categorías admin
    document.getElementById('product-form').addEventListener('submit', handleAddProduct);
    document.getElementById('admin-products-list').addEventListener('click', async (e) => {
      const recipeBtn = e.target.closest('[data-open-recipe]');
      if (recipeBtn) {
        const pid = Number(recipeBtn.dataset.openRecipe);
        switchView('inventory');
        document.getElementById('recipe-product-select').value = String(pid);
        await loadRecipeForProduct(pid);
        return;
      }

      const btn = e.target.closest('[data-toggle-product]');
      if (!btn) return;
      const id = Number(btn.dataset.toggleProduct);
      const available = btn.dataset.available === 'true';
      try {
        await api(`/api/products/${id}`, { method: 'PATCH', body: JSON.stringify({ available }) });
        await loadProducts();
        showToast('Disponibilidad actualizada.');
      } catch (err) {
        showToast(err.message, true);
      }
    });

    document.getElementById('category-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      showBoxError('category-form-error', '');
      const name = document.getElementById('new-cat-name').value.trim();
      try {
        await api('/api/categories', { method: 'POST', body: JSON.stringify({ name }) });
        document.getElementById('category-form').reset();
        await loadCategories();
        showToast(`Categoría "${name}" creada.`);
      } catch (err) {
        showBoxError('category-form-error', err.message);
      }
    });

    document.getElementById('admin-categories-list').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-toggle-category]');
      if (!btn) return;
      try {
        await api(`/api/categories/${btn.dataset.toggleCategory}`, {
          method: 'PATCH',
          body: JSON.stringify({ active: btn.dataset.active === 'true' }),
        });
        await loadCategories();
        showToast('Categoría actualizada.');
      } catch (err) {
        showToast(err.message, true);
      }
    });

    // Caja (apertura, movimientos y cierre)
    document.getElementById('refresh-cash-btn').addEventListener('click', loadCashRegister);
    document.getElementById('open-cash-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      showBoxError('open-cash-error', '');
      const opening_amount = Number(document.getElementById('cash-open-amount').value);
      const notes = document.getElementById('cash-open-notes').value.trim();
      try {
        await api('/api/cash-register/open', {
          method: 'POST',
          body: JSON.stringify({ opening_amount, notes }),
        });
        document.getElementById('cash-counted-amount').value = '';
        await loadCashRegister();
        showToast('Turno de caja abierto.');
      } catch (err) {
        showBoxError('open-cash-error', err.message);
      }
    });

    document.getElementById('cash-movement-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      showBoxError('cash-mov-error', '');
      const type = document.getElementById('cash-mov-type').value;
      const amount = Number(document.getElementById('cash-mov-amount').value);
      const description = document.getElementById('cash-mov-desc').value.trim();
      try {
        await api('/api/cash-register/movements', {
          method: 'POST',
          body: JSON.stringify({ type, amount, description }),
        });
        document.getElementById('cash-movement-form').reset();
        document.getElementById('cash-counted-amount').value = '';
        await loadCashRegister();
        showToast(`${type} registrado en caja.`);
      } catch (err) {
        showBoxError('cash-mov-error', err.message);
      }
    });

    document.getElementById('cash-counted-amount').addEventListener('input', updateCashDiffPreview);
    document.getElementById('close-cash-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      showBoxError('close-cash-error', '');
      const counted_cash = Number(document.getElementById('cash-counted-amount').value);
      const notes = document.getElementById('cash-close-notes').value.trim();
      try {
        const { report } = await api('/api/cash-register/close', {
          method: 'POST',
          body: JSON.stringify({ counted_cash, notes }),
        });
        document.getElementById('last-close-report').innerHTML = `
          <div><strong>Cierre completado</strong></div>
          <div>Ventas totales: ${formatCOP(report.total_sales)} | Esperado: ${formatCOP(report.expected_cash)}</div>
          <div>Contado: ${formatCOP(report.counted_cash)} | Diferencia: <strong>${formatCOP(report.difference_amount)}</strong></div>
        `;
        document.getElementById('close-cash-form').reset();
        await loadCashRegister();
        showToast(`Caja cerrada. Diferencia: ${formatCOP(report.difference_amount)}.`);
      } catch (err) {
        showBoxError('close-cash-error', err.message);
      }
    });

    // Inventario y recetas admin
    document.getElementById('refresh-inventory-btn').addEventListener('click', loadIngredients);
    document.getElementById('ingredient-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      showBoxError('ingredient-form-error', '');
      const name = document.getElementById('ing-name').value.trim();
      const unit = document.getElementById('ing-unit').value.trim();
      const stock = Number(document.getElementById('ing-stock').value);
      const min_stock = Number(document.getElementById('ing-min').value);
      try {
        await api('/api/ingredients', {
          method: 'POST',
          body: JSON.stringify({ name, unit, stock, min_stock }),
        });
        document.getElementById('ingredient-form').reset();
        document.getElementById('ing-stock').value = '1000';
        document.getElementById('ing-min').value = '200';
        await loadIngredients();
        showToast(`Insumo "${name}" agregado.`);
      } catch (err) {
        showBoxError('ingredient-form-error', err.message);
      }
    });

    document.getElementById('admin-ingredients-list').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-adjust-ing]');
      if (!btn) return;
      const id = Number(btn.dataset.adjustIng);
      const delta = Number(btn.dataset.delta);
      try {
        await api(`/api/ingredients/${id}/adjust`, {
          method: 'POST',
          body: JSON.stringify({ delta, reason: 'Ajuste rápido desde inventario' }),
        });
        await Promise.all([loadIngredients(), loadProducts()]);
        showToast('Stock actualizado.');
      } catch (err) {
        showToast(err.message, true);
      }
    });

    document.getElementById('recipe-product-select').addEventListener('change', (e) => {
      loadRecipeForProduct(Number(e.target.value));
    });

    document.getElementById('add-recipe-line-btn').addEventListener('click', () => {
      showBoxError('recipe-error', '');
      const ingId = Number(document.getElementById('recipe-ing-select').value);
      const qty = Number(document.getElementById('recipe-qty-input').value);
      const ing = state.ingredients.find((i) => i.id === ingId);
      if (!ing || !Number.isFinite(qty) || qty <= 0) {
        showBoxError('recipe-error', 'Selecciona un insumo válido y una cantidad mayor que cero.');
        return;
      }
      const existing = state.recipeDraft.find((r) => r.ingredient_id === ingId);
      if (existing) {
        existing.quantity_required = qty;
      } else {
        state.recipeDraft.push({
          ingredient_id: ing.id,
          ingredient_name: ing.name,
          unit: ing.unit,
          quantity_required: qty,
        });
      }
      renderRecipeDraft();
    });

    document.getElementById('recipe-lines-list').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-remove-recipe-idx]');
      if (!btn) return;
      state.recipeDraft.splice(Number(btn.dataset.removeRecipeIdx), 1);
      renderRecipeDraft();
    });

    document.getElementById('save-recipe-btn').addEventListener('click', async () => {
      showBoxError('recipe-error', '');
      const productId = Number(document.getElementById('recipe-product-select').value);
      if (!productId) return;
      try {
        await api(`/api/products/${productId}/recipe`, {
          method: 'PUT',
          body: JSON.stringify({
            items: state.recipeDraft.map((r) => ({
              ingredient_id: r.ingredient_id,
              quantity_required: r.quantity_required,
            })),
          }),
        });
        await Promise.all([loadRecipeForProduct(productId), loadProducts()]);
        showToast('Receta guardada y disponibilidad sincronizada.');
      } catch (err) {
        showBoxError('recipe-error', err.message);
      }
    });

    // Mesas y modificadores admin
    document.getElementById('table-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      showBoxError('table-form-error', '');
      const name = document.getElementById('new-table-name').value.trim();
      const capacity = Number(document.getElementById('new-table-capacity').value);
      try {
        await api('/api/tables', { method: 'POST', body: JSON.stringify({ name, capacity }) });
        document.getElementById('table-form').reset();
        document.getElementById('new-table-capacity').value = '4';
        await loadTables();
        showToast(`Mesa "${name}" agregada.`);
      } catch (err) {
        showBoxError('table-form-error', err.message);
      }
    });

    document.getElementById('admin-tables-list').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-toggle-table]');
      if (!btn) return;
      try {
        await api(`/api/tables/${btn.dataset.toggleTable}`, {
          method: 'PATCH',
          body: JSON.stringify({ active: btn.dataset.active === 'true' }),
        });
        await loadTables();
        showToast('Estado de mesa actualizado.');
      } catch (err) {
        showToast(err.message, true);
      }
    });

    document.getElementById('modifier-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      showBoxError('modifier-form-error', '');
      const name = document.getElementById('new-mod-name').value.trim();
      const group_name = document.getElementById('new-mod-group').value;
      const extra_price = Number(document.getElementById('new-mod-price').value);
      const applies_to_category = document.getElementById('new-mod-cat').value || null;
      try {
        await api('/api/modifiers', {
          method: 'POST',
          body: JSON.stringify({ name, group_name, extra_price, applies_to_category }),
        });
        document.getElementById('modifier-form').reset();
        document.getElementById('new-mod-price').value = '0';
        await loadModifiers();
        showToast(`Modificador "${name}" agregado.`);
      } catch (err) {
        showBoxError('modifier-form-error', err.message);
      }
    });

    document.getElementById('admin-modifiers-list').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-toggle-mod]');
      if (!btn) return;
      try {
        await api(`/api/modifiers/${btn.dataset.toggleMod}`, {
          method: 'PATCH',
          body: JSON.stringify({ active: btn.dataset.active === 'true' }),
        });
        await loadModifiers();
        showToast('Estado de modificador actualizado.');
      } catch (err) {
        showToast(err.message, true);
      }
    });

    // Usuarios admin
    document.getElementById('user-form').addEventListener('submit', handleCreateUser);
    document.getElementById('refresh-users-btn').addEventListener('click', loadUsers);
    document.getElementById('admin-users-list').addEventListener('click', async (e) => {
      const toggleBtn = e.target.closest('[data-toggle-user]');
      if (toggleBtn) {
        showBoxError('users-list-error', '');
        const id = Number(toggleBtn.dataset.toggleUser);
        const active = toggleBtn.dataset.active === 'true';
        try {
          await api(`/api/users/${id}`, { method: 'PATCH', body: JSON.stringify({ active }) });
          await loadUsers();
          showToast(active ? 'Usuario activado.' : 'Usuario desactivado.');
        } catch (err) {
          showBoxError('users-list-error', err.message);
        }
        return;
      }

      const resetBtn = e.target.closest('[data-reset-user]');
      if (resetBtn) {
        openResetModal(Number(resetBtn.dataset.resetUser), resetBtn.dataset.userName);
      }
    });

    document.getElementById('admin-users-list').addEventListener('change', async (e) => {
      const select = e.target.closest('[data-user-role]');
      if (!select) return;
      showBoxError('users-list-error', '');
      const id = Number(select.dataset.userRole);
      const role = select.value;
      try {
        await api(`/api/users/${id}`, { method: 'PATCH', body: JSON.stringify({ role }) });
        await loadUsers();
        showToast(`Rol actualizado a "${role}".`);
      } catch (err) {
        showBoxError('users-list-error', err.message);
        await loadUsers();
      }
    });

    document.getElementById('close-reset-modal').addEventListener('click', closeResetModal);
    document.getElementById('cancel-reset-modal').addEventListener('click', closeResetModal);
    document.getElementById('reset-pass-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      showBoxError('reset-pass-error', '');
      const id = Number(document.getElementById('reset-user-id').value);
      const password = document.getElementById('reset-new-password').value;
      try {
        await api(`/api/users/${id}/password`, { method: 'PATCH', body: JSON.stringify({ password }) });
        closeResetModal();
        showToast('Contraseña restablecida correctamente.');
      } catch (err) {
        showBoxError('reset-pass-error', err.message);
      }
    });

    // Reportes y dashboard (admin)
    document.getElementById('refresh-reports-btn').addEventListener('click', loadReportsDashboard);
    document.getElementById('dash-date').addEventListener('change', loadReportsDashboard);
    document.getElementById('query-range-btn').addEventListener('click', loadRangeReport);
    document.getElementById('export-csv-btn').addEventListener('click', () => downloadReport('csv'));
    document.getElementById('export-excel-btn').addEventListener('click', () => downloadReport('excel'));

    // Accesibilidad por teclado: cerrar modales abiertos con tecla Escape
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      ['modifier-modal', 'cancel-order-modal', 'receipt-modal', 'reset-pass-modal'].forEach((id) => {
        document.getElementById(id)?.classList.add('hidden');
      });
    });
  }

  updateClock();
  setInterval(() => {
    updateClock();
    if (state.activeView === 'kitchen') renderKitchenBoard();
  }, 15000);
  wireEvents();
  bootstrapAuth();
})();
