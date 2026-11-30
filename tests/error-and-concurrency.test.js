const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { app } = require('../src/server');
const { pool } = require('../src/db');
const { runMigrations } = require('../src/migrate');
const { seedDatabase } = require('../src/seed');
const { runBackup } = require('../scripts/backup-db');

async function request(baseUrl, reqPath, { method = 'GET', token = '', body = undefined, rawBody = undefined } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let payload;
  if (rawBody !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = rawBody;
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }

  const start = performance.now();
  const res = await fetch(`${baseUrl}${reqPath}`, { method, headers, body: payload });
  const elapsedMs = Math.round((performance.now() - start) * 100) / 100;
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data, elapsedMs, headers: res.headers };
}

async function runTests() {
  await runMigrations();
  await seedDatabase();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const createdOrderIds = [];
  const createdProductIds = [];
  const createdUserIds = [];
  const createdTableIds = [];
  const createdCategoryIds = [];
  const createdIngredientIds = [];
  const createdCashRegisterIds = [];
  const results = [];

  async function test(name, fn) {
    try {
      await fn();
      results.push({ name, ok: true });
      console.log(`✔ PASS: ${name}`);
    } catch (err) {
      results.push({ name, ok: false, error: err.message });
      console.error(`✖ FAIL: ${name} -> ${err.message}`);
    }
  }

  try {
    // 1. Health check, cabeceras Helmet y migraciones 001 + 002 + 003
    await test('Health check conectado a BD restaurante en COP con Helmet y migraciones 001..005 (< 1s)', async () => {
      const r = await request(baseUrl, '/api/health');
      assert.equal(r.status, 200);
      assert.equal(r.data.database, 'restaurante');
      assert.equal(r.data.currency, 'COP');
      assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
      assert.ok(r.headers.get('content-security-policy'));
      assert.ok(r.elapsedMs < 1000, `Latencia ${r.elapsedMs}ms superó 1000ms`);

      const { rows } = await pool.query(
        'SELECT filename FROM schema_migrations WHERE filename = ANY($1::text[])',
        [[
          '001_phase1_security_and_migrations.sql',
          '002_phase2_full_orders.sql',
          '003_phase3_kitchen_and_filters.sql',
          '004_phase4_inventory_cash_categories.sql',
          '005_phase5_reports_and_audit.sql',
        ]]
      );
      assert.equal(rows.length, 5);
    });

    await test('Seguridad: La app falla al iniciar si falta JWT_SECRET', async () => {
      const appDir = path.join(__dirname, '..');
      const proc = spawnSync(
        process.execPath,
        ['-e', "require('./src/server.js')"],
        {
          cwd: appDir,
          env: { ...process.env, JWT_SECRET: '   ' },
          encoding: 'utf8',
        }
      );
      assert.notEqual(proc.status, 0);
      assert.match(proc.stderr, /JWT_SECRET/i);
    });

    // 2. Autenticación, cierre de registro y errores de acceso
    await test('Rechaza acceso sin token (401)', async () => {
      const r = await request(baseUrl, '/api/orders');
      assert.equal(r.status, 401);
    });

    await test('Rechaza token JWT manipulado (401)', async () => {
      const r = await request(baseUrl, '/api/products', { token: 'token.falso.123' });
      assert.equal(r.status, 401);
    });

    await test('Rechaza login con credenciales vacías (400) y clave incorrecta (401)', async () => {
      const empty = await request(baseUrl, '/api/auth/login', {
        method: 'POST',
        body: { email: '', password: '' },
      });
      assert.equal(empty.status, 400);

      const wrong = await request(baseUrl, '/api/auth/login', {
        method: 'POST',
        body: { email: 'cajero@cafebruma.co', password: 'wrongpassword' },
      });
      assert.equal(wrong.status, 401);
    });

    await test('Seguridad: Registro público cerrado (403)', async () => {
      const reg = await request(baseUrl, '/api/auth/register', {
        method: 'POST',
        body: { name: 'Intruso', email: 'intruso@cafebruma.co', password: 'password123' },
      });
      assert.equal(reg.status, 403);
      assert.match(reg.data.error, /deshabilitado/i);
    });

    const cashierLogin = await request(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { email: 'cajero@cafebruma.co', password: 'cajero123' },
    });
    assert.equal(cashierLogin.status, 200);
    const cashierToken = cashierLogin.data.token;

    const adminLogin = await request(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { email: 'admin@cafebruma.co', password: 'admin123' },
    });
    assert.equal(adminLogin.status, 200);
    const adminToken = adminLogin.data.token;
    const adminId = adminLogin.data.user.id;

    const prodRes = await request(baseUrl, '/api/products', { token: cashierToken });
    assert.equal(prodRes.status, 200);
    assert.ok(prodRes.data.products.length >= 10);
    const coffeeProd = prodRes.data.products.find((p) => p.category === 'Café');
    const snackProd = prodRes.data.products.find((p) => p.category === 'Snacks');
    assert.ok(coffeeProd && snackProd);

    // 3. Control de acceso por rol (requireAdmin) y gestión de usuarios
    await test('Autorización: Cajero no puede crear/editar productos, mesas ni usuarios (403)', async () => {
      const pPost = await request(baseUrl, '/api/products', {
        method: 'POST',
        token: cashierToken,
        body: { name: 'No Autorizado', category: 'Café', price: 5000 },
      });
      assert.equal(pPost.status, 403);

      const pPatch = await request(baseUrl, `/api/products/${coffeeProd.id}`, {
        method: 'PATCH',
        token: cashierToken,
        body: { price: 6000 },
      });
      assert.equal(pPatch.status, 403);

      const tPost = await request(baseUrl, '/api/tables', {
        method: 'POST',
        token: cashierToken,
        body: { name: 'Mesa Cajero', capacity: 2 },
      });
      assert.equal(tPost.status, 403);

      const uGet = await request(baseUrl, '/api/users', { token: cashierToken });
      assert.equal(uGet.status, 403);
    });

    await test('Admin: Crear usuario, cambiar rol, desactivar/activar, resetear contraseña', async () => {
      const uniqueEmail = `emp_${Date.now()}@cafebruma.co`;
      const created = await request(baseUrl, '/api/users', {
        method: 'POST',
        token: adminToken,
        body: { name: 'Empleado Test', email: uniqueEmail, password: 'claveInicial1', role: 'cajero' },
      });
      assert.equal(created.status, 201);
      const userId = created.data.user.id;
      createdUserIds.push(userId);
      assert.equal(created.data.user.password_hash, undefined);

      const dup = await request(baseUrl, '/api/users', {
        method: 'POST',
        token: adminToken,
        body: { name: 'Dup', email: uniqueEmail, password: 'claveInicial1', role: 'cajero' },
      });
      assert.equal(dup.status, 409);

      const roleChange = await request(baseUrl, `/api/users/${userId}`, {
        method: 'PATCH',
        token: adminToken,
        body: { role: 'admin' },
      });
      assert.equal(roleChange.status, 200);
      assert.equal(roleChange.data.user.role, 'admin');

      const deactivate = await request(baseUrl, `/api/users/${userId}`, {
        method: 'PATCH',
        token: adminToken,
        body: { active: false },
      });
      assert.equal(deactivate.status, 200);

      const blockedLogin = await request(baseUrl, '/api/auth/login', {
        method: 'POST',
        body: { email: uniqueEmail, password: 'claveInicial1' },
      });
      assert.equal(blockedLogin.status, 401);

      await request(baseUrl, `/api/users/${userId}`, {
        method: 'PATCH',
        token: adminToken,
        body: { active: true },
      });

      const resetRes = await request(baseUrl, `/api/users/${userId}/password`, {
        method: 'PATCH',
        token: adminToken,
        body: { password: 'nuevaClave2026' },
      });
      assert.equal(resetRes.status, 200);

      const newPassLogin = await request(baseUrl, '/api/auth/login', {
        method: 'POST',
        body: { email: uniqueEmail, password: 'nuevaClave2026' },
      });
      assert.equal(newPassLogin.status, 200);

      const selfDeactivate = await request(baseUrl, `/api/users/${adminId}`, {
        method: 'PATCH',
        token: adminToken,
        body: { active: false },
      });
      assert.equal(selfDeactivate.status, 400);
    });

    // 4. Reglas básicas de pedidos y productos
    await test('Reglas base: Nombre cliente obligatorio, >=1 producto, cantidad > 0 y precio >= 0', async () => {
      const noName = await request(baseUrl, '/api/orders', {
        method: 'POST',
        token: cashierToken,
        body: { customer_name: '   ', items: [{ product_id: coffeeProd.id, quantity: 1 }] },
      });
      assert.equal(noName.status, 400);

      const noItems = await request(baseUrl, '/api/orders', {
        method: 'POST',
        token: cashierToken,
        body: { customer_name: 'Cliente Prueba', items: [] },
      });
      assert.equal(noItems.status, 400);

      for (const badQty of [0, -2, 1.5]) {
        const badQ = await request(baseUrl, '/api/orders', {
          method: 'POST',
          token: cashierToken,
          body: { customer_name: 'Cliente Prueba', items: [{ product_id: coffeeProd.id, quantity: badQty }] },
        });
        assert.equal(badQ.status, 400);
      }

      const negPrice = await request(baseUrl, '/api/products', {
        method: 'POST',
        token: adminToken,
        body: { name: 'Producto Negativo', category: 'Café', price: -5000 },
      });
      assert.equal(negPrice.status, 400);

      const validProd = await request(baseUrl, '/api/products', {
        method: 'POST',
        token: adminToken,
        body: { name: 'Espresso Prueba', category: 'Café', price: 4500 },
      });
      assert.equal(validProd.status, 201);
      createdProductIds.push(validProd.data.product.id);
    });

    // 5. FASE 2: Catálogo de mesas
    await test('Fase 2: Validación de mesas contra catálogo configurable por admin', async () => {
      const tableName = `Mesa VIP ${Date.now()}`;
      const createTable = await request(baseUrl, '/api/tables', {
        method: 'POST',
        token: adminToken,
        body: { name: tableName, capacity: 4 },
      });
      assert.equal(createTable.status, 201);
      const tableId = createTable.data.table.id;
      createdTableIds.push(tableId);

      // Pedido con mesa válida -> 201
      const okOrder = await request(baseUrl, '/api/orders', {
        method: 'POST',
        token: cashierToken,
        body: {
          customer_name: 'Cliente Mesa VIP',
          table_number: tableName,
          items: [{ product_id: coffeeProd.id, quantity: 1 }],
        },
      });
      assert.equal(okOrder.status, 201);
      createdOrderIds.push(okOrder.data.order.id);

      // Desactivar mesa e intentar usarla -> 400
      await request(baseUrl, `/api/tables/${tableId}`, {
        method: 'PATCH',
        token: adminToken,
        body: { active: false },
      });

      const inactiveTableOrder = await request(baseUrl, '/api/orders', {
        method: 'POST',
        token: cashierToken,
        body: {
          customer_name: 'Cliente Mesa Inactiva',
          table_number: tableName,
          items: [{ product_id: coffeeProd.id, quantity: 1 }],
        },
      });
      assert.equal(inactiveTableOrder.status, 400);

      const unknownTableOrder = await request(baseUrl, '/api/orders', {
        method: 'POST',
        token: cashierToken,
        body: {
          customer_name: 'Cliente Mesa 999',
          table_number: 'Mesa 999',
          items: [{ product_id: coffeeProd.id, quantity: 1 }],
        },
      });
      assert.equal(unknownTableOrder.status, 400);
    });

    // 6. FASE 2: Modificadores por producto
    await test('Fase 2: Modificadores con precio adicional y validación de categoría', async () => {
      const modRes = await request(baseUrl, '/api/modifiers', { token: cashierToken });
      assert.equal(modRes.status, 200);
      const grandeMod = modRes.data.modifiers.find((m) => m.name.includes('Grande'));
      const almondMod = modRes.data.modifiers.find((m) => m.name.includes('almendras'));
      const cheeseMod = modRes.data.modifiers.find((m) => m.name.includes('Extra queso'));
      assert.ok(grandeMod && almondMod && cheeseMod);

      const expectedTotal = (coffeeProd.price + grandeMod.extra_price + almondMod.extra_price) * 2;
      const ord = await request(baseUrl, '/api/orders', {
        method: 'POST',
        token: cashierToken,
        body: {
          customer_name: 'Sofía Modificadores',
          table_number: 'Mesa 1',
          items: [
            {
              product_id: coffeeProd.id,
              quantity: 2,
              modifier_ids: [grandeMod.id, almondMod.id],
              note: 'Bien caliente',
            },
          ],
        },
      });
      assert.equal(ord.status, 201);
      createdOrderIds.push(ord.data.order.id);
      assert.equal(ord.data.order.total, expectedTotal);
      assert.equal(ord.data.order.items[0].modifiers.length, 2);

      // Modificador de Sándwiches aplicado a Café debe fallar (400)
      const wrongCatMod = await request(baseUrl, '/api/orders', {
        method: 'POST',
        token: cashierToken,
        body: {
          customer_name: 'Cliente Error Mod',
          table_number: 'Mesa 1',
          items: [{ product_id: coffeeProd.id, quantity: 1, modifier_ids: [cheeseMod.id] }],
        },
      });
      assert.equal(wrongCatMod.status, 400);
    });

    // 7. FASE 2: Descuentos, propina, cambio en efectivo y pago mixto
    await test('Fase 2: Descuento (%, fijo), propina, cálculo de cambio en efectivo y pago mixto', async () => {
      const unitQty = 2;
      const subtotal = coffeeProd.price * unitQty;
      const discountAmount = Math.round(subtotal * 0.1);
      const tipAmount = 2000;
      const expectedTotal = subtotal - discountAmount + tipAmount;
      const cashReceived = expectedTotal + 5000;

      const cashOrder = await request(baseUrl, '/api/orders', {
        method: 'POST',
        token: cashierToken,
        body: {
          customer_name: 'Carlos Efectivo',
          table_number: 'Mesa 2',
          discount_type: 'percent',
          discount_value: 10,
          tip_amount: tipAmount,
          payment_method: 'Efectivo',
          cash_received: cashReceived,
          items: [{ product_id: coffeeProd.id, quantity: unitQty }],
        },
      });
      assert.equal(cashOrder.status, 201);
      createdOrderIds.push(cashOrder.data.order.id);
      assert.equal(cashOrder.data.order.subtotal, subtotal);
      assert.equal(cashOrder.data.order.discount_amount, discountAmount);
      assert.equal(cashOrder.data.order.tip_amount, tipAmount);
      assert.equal(cashOrder.data.order.total, expectedTotal);
      assert.equal(cashOrder.data.order.change_amount, 5000);

      // Pago insuficiente -> 400
      const shortCash = await request(baseUrl, '/api/orders', {
        method: 'POST',
        token: cashierToken,
        body: {
          customer_name: 'Carlos Sin Cambio',
          table_number: 'Mesa 2',
          payment_method: 'Efectivo',
          cash_received: 100,
          items: [{ product_id: coffeeProd.id, quantity: 1 }],
        },
      });
      assert.equal(shortCash.status, 400);

      // Descuento > 100% o fijo > subtotal -> 400
      const badPct = await request(baseUrl, '/api/orders', {
        method: 'POST',
        token: cashierToken,
        body: {
          customer_name: 'Desc Excesivo',
          discount_type: 'percent',
          discount_value: 150,
          items: [{ product_id: coffeeProd.id, quantity: 1 }],
        },
      });
      assert.equal(badPct.status, 400);

      const badFixed = await request(baseUrl, '/api/orders', {
        method: 'POST',
        token: cashierToken,
        body: {
          customer_name: 'Desc Fijo Excesivo',
          discount_type: 'fixed',
          discount_value: 999999,
          items: [{ product_id: coffeeProd.id, quantity: 1 }],
        },
      });
      assert.equal(badFixed.status, 400);

      // Pago mixto (mitad Efectivo, mitad Nequi / QR)
      const mixSubtotal = snackProd.price * 2;
      const half1 = Math.floor(mixSubtotal / 2);
      const half2 = mixSubtotal - half1;

      const mixOrder = await request(baseUrl, '/api/orders', {
        method: 'POST',
        token: cashierToken,
        body: {
          customer_name: 'Lucía Mixto',
          table_number: 'Mesa 3',
          payments: [
            { method: 'Efectivo', amount: half1 },
            { method: 'Nequi / QR', amount: half2 },
          ],
          cash_received: half1 + 1000,
          items: [{ product_id: snackProd.id, quantity: 2 }],
        },
      });
      assert.equal(mixOrder.status, 201);
      createdOrderIds.push(mixOrder.data.order.id);
      assert.equal(mixOrder.data.order.payment_method, 'Mixto');
      assert.equal(mixOrder.data.order.payments.length, 2);
      assert.equal(mixOrder.data.order.change_amount, 1000);

      // Pago mixto que no suma el total -> 400
      const badMix = await request(baseUrl, '/api/orders', {
        method: 'POST',
        token: cashierToken,
        body: {
          customer_name: 'Lucía Error Mixto',
          table_number: 'Mesa 3',
          payments: [
            { method: 'Efectivo', amount: 1000 },
            { method: 'Nequi / QR', amount: 1000 },
          ],
          items: [{ product_id: snackProd.id, quantity: 1 }],
        },
      });
      assert.equal(badMix.status, 400);
    });

    // 8. FASE 2: Editar pedido mientras está Pendiente y máquina de estados estricta
    await test('Fase 2: Editar pedido en Pendiente y máquina de estados estricta (incl. Listo y Cancelado)', async () => {
      const createRes = await request(baseUrl, '/api/orders', {
        method: 'POST',
        token: cashierToken,
        body: {
          customer_name: 'Diana Torres',
          table_number: 'Mesa 4',
          items: [{ product_id: coffeeProd.id, quantity: 1 }],
        },
      });
      assert.equal(createRes.status, 201);
      const orderId = createRes.data.order.id;
      createdOrderIds.push(orderId);

      // Editar mientras está Pendiente -> 200 y recalcula total
      const editRes = await request(baseUrl, `/api/orders/${orderId}`, {
        method: 'PUT',
        token: cashierToken,
        body: {
          customer_name: 'Diana Torres Editada',
          table_number: 'Mesa 5',
          order_type: 'En mesa',
          payment_method: 'Tarjeta',
          items: [
            { product_id: coffeeProd.id, quantity: 2 },
            { product_id: snackProd.id, quantity: 1 },
          ],
        },
      });
      assert.equal(editRes.status, 200);
      assert.equal(editRes.data.order.customer_name, 'Diana Torres Editada');
      assert.equal(editRes.data.order.total, coffeeProd.price * 2 + snackProd.price);

      // Prohibido saltar de Pendiente a Listo o Entregado -> 409
      const skipToReady = await request(baseUrl, `/api/orders/${orderId}/status`, {
        method: 'PATCH',
        token: cashierToken,
        body: { status: 'Listo' },
      });
      assert.equal(skipToReady.status, 409);

      const skipToDelivered = await request(baseUrl, `/api/orders/${orderId}/status`, {
        method: 'PATCH',
        token: cashierToken,
        body: { status: 'Entregado' },
      });
      assert.equal(skipToDelivered.status, 409);

      // Pendiente -> En preparación (válido)
      const prep = await request(baseUrl, `/api/orders/${orderId}/status`, {
        method: 'PATCH',
        token: cashierToken,
        body: { status: 'En preparación' },
      });
      assert.equal(prep.status, 200);
      assert.equal(prep.data.order.status, 'En preparación');

      // Ya no se puede editar porque no está Pendiente -> 409
      const editAfterPrep = await request(baseUrl, `/api/orders/${orderId}`, {
        method: 'PUT',
        token: cashierToken,
        body: {
          customer_name: 'Intento Edición',
          table_number: 'Mesa 5',
          items: [{ product_id: coffeeProd.id, quantity: 1 }],
        },
      });
      assert.equal(editAfterPrep.status, 409);

      // Prohibido retroceder de En preparación -> Pendiente o saltar -> Entregado
      const backToPending = await request(baseUrl, `/api/orders/${orderId}/status`, {
        method: 'PATCH',
        token: cashierToken,
        body: { status: 'Pendiente' },
      });
      assert.equal(backToPending.status, 409);

      const skipPrepToDeliv = await request(baseUrl, `/api/orders/${orderId}/status`, {
        method: 'PATCH',
        token: cashierToken,
        body: { status: 'Entregado' },
      });
      assert.equal(skipPrepToDeliv.status, 409);

      // En preparación -> Listo (válido)
      const ready = await request(baseUrl, `/api/orders/${orderId}/status`, {
        method: 'PATCH',
        token: cashierToken,
        body: { status: 'Listo' },
      });
      assert.equal(ready.status, 200);
      assert.equal(ready.data.order.status, 'Listo');

      // Prohibido retroceder Listo -> En preparación
      const backToPrep = await request(baseUrl, `/api/orders/${orderId}/status`, {
        method: 'PATCH',
        token: cashierToken,
        body: { status: 'En preparación' },
      });
      assert.equal(backToPrep.status, 409);

      // Listo -> Entregado (válido)
      const deliv = await request(baseUrl, `/api/orders/${orderId}/status`, {
        method: 'PATCH',
        token: cashierToken,
        body: { status: 'Entregado' },
      });
      assert.equal(deliv.status, 200);
      assert.equal(deliv.data.order.status, 'Entregado');

      // Entregado -> Pendiente (409 en API y error en trigger BD)
      const revert = await request(baseUrl, `/api/orders/${orderId}/status`, {
        method: 'PATCH',
        token: cashierToken,
        body: { status: 'Pendiente' },
      });
      assert.equal(revert.status, 409);

      await assert.rejects(
        pool.query("UPDATE orders SET status = 'Pendiente' WHERE id = $1", [orderId]),
        /no debe volver a estado pendiente/i
      );
      await assert.rejects(
        pool.query("UPDATE orders SET status = 'Listo' WHERE id = $1", [orderId]),
        /no debe volver a estado pendiente/i
      );
    });

    await test('Fase 2: Cancelado solo por admin con motivo obligatorio y estado terminal', async () => {
      const createRes = await request(baseUrl, '/api/orders', {
        method: 'POST',
        token: cashierToken,
        body: {
          customer_name: 'Pedido A Cancelar',
          table_number: 'Mostrador',
          items: [{ product_id: coffeeProd.id, quantity: 1 }],
        },
      });
      assert.equal(createRes.status, 201);
      const cancelOrderId = createRes.data.order.id;
      createdOrderIds.push(cancelOrderId);

      // Cajero no puede cancelar -> 403
      const cashierCancel = await request(baseUrl, `/api/orders/${cancelOrderId}/status`, {
        method: 'PATCH',
        token: cashierToken,
        body: { status: 'Cancelado', cancellation_reason: 'Intento cajero' },
      });
      assert.equal(cashierCancel.status, 403);

      // Admin sin motivo -> 400
      const adminNoReason = await request(baseUrl, `/api/orders/${cancelOrderId}/status`, {
        method: 'PATCH',
        token: adminToken,
        body: { status: 'Cancelado', cancellation_reason: '   ' },
      });
      assert.equal(adminNoReason.status, 400);

      // Admin con motivo -> 200
      const adminCancel = await request(baseUrl, `/api/orders/${cancelOrderId}/status`, {
        method: 'PATCH',
        token: adminToken,
        body: { status: 'Cancelado', cancellation_reason: 'Cliente solicitó anulación' },
      });
      assert.equal(adminCancel.status, 200);
      assert.equal(adminCancel.data.order.status, 'Cancelado');
      assert.equal(adminCancel.data.order.cancellation_reason, 'Cliente solicitó anulación');

      // Cancelado no puede cambiar de estado -> 409
      const revive = await request(baseUrl, `/api/orders/${cancelOrderId}/status`, {
        method: 'PATCH',
        token: adminToken,
        body: { status: 'Pendiente' },
      });
      assert.equal(revive.status, 409);
    });

    await test('Errores de formato, IDs inexistentes y JSON malformado', async () => {
      const badJson = await request(baseUrl, '/api/orders', {
        method: 'POST',
        token: cashierToken,
        rawBody: '{ bad json',
      });
      assert.equal(badJson.status, 400);

      const notFound = await request(baseUrl, '/api/orders/999999', { token: cashierToken });
      assert.equal(notFound.status, 404);

      const badId = await request(baseUrl, '/api/orders/abc', { token: cashierToken });
      assert.equal(badId.status, 400);

      const badProduct = await request(baseUrl, '/api/orders', {
        method: 'POST',
        token: cashierToken,
        body: { customer_name: 'Test', items: [{ product_id: 999999, quantity: 1 }] },
      });
      assert.equal(badProduct.status, 404);

      const badStatus = await request(baseUrl, `/api/orders/${createdOrderIds[0]}/status`, {
        method: 'PATCH',
        token: cashierToken,
        body: { status: 'EstadoInventado' },
      });
      assert.equal(badStatus.status, 400);
    });

    // 8b. FASE 3: Cocina (/cocina), tiempo real (SSE), paginación y filtros de pedidos
    await test('Fase 3: Ruta /cocina, endpoint /api/orders/kitchen y stream SSE en tiempo real', async () => {
      const cocinaHtml = await fetch(`${baseUrl}/cocina`);
      assert.equal(cocinaHtml.status, 200);
      const htmlText = await cocinaHtml.text();
      assert.match(htmlText, /view-kitchen/);

      // SSE sin token debe fallar con 401
      const noAuthSse = await fetch(`${baseUrl}/api/orders/stream`);
      assert.equal(noAuthSse.status, 401);

      // Abrir stream SSE autenticado y verificar eventos order:created y order:status -> Listo
      const ac = new AbortController();
      const sseRes = await fetch(`${baseUrl}/api/orders/stream?token=${encodeURIComponent(cashierToken)}`, {
        signal: ac.signal,
      });
      assert.equal(sseRes.status, 200);
      assert.match(sseRes.headers.get('content-type'), /text\/event-stream/i);

      const reader = sseRes.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      const receivedEvents = [];

      const pumpUntil = async (predicate, timeoutMs = 4000) => {
        const deadline = Date.now() + timeoutMs;
        while (!predicate(receivedEvents)) {
          if (Date.now() > deadline) {
            throw new Error(`Timeout esperando evento SSE. Recibidos: ${JSON.stringify(receivedEvents)}`);
          }
          const { value, done } = await Promise.race([
            reader.read(),
            new Promise((_, rej) => setTimeout(() => rej(new Error('SSE read timeout')), 2500)),
          ]);
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split('\n\n');
          buffer = frames.pop() || '';
          for (const frame of frames) {
            const evMatch = frame.match(/^event:\s*(.+)$/m);
            const dataMatch = frame.match(/^data:\s*(.+)$/m);
            if (evMatch && dataMatch) {
              receivedEvents.push({ event: evMatch[1].trim(), data: JSON.parse(dataMatch[1]) });
            }
          }
        }
      };

      await pumpUntil((evs) => evs.some((e) => e.event === 'connected'));

      const sseOrderRes = await request(baseUrl, '/api/orders', {
        method: 'POST',
        token: cashierToken,
        body: {
          customer_name: 'Cliente SSE Vivo',
          table_number: 'Mesa 1',
          items: [{ product_id: coffeeProd.id, quantity: 1 }],
        },
      });
      assert.equal(sseOrderRes.status, 201);
      const sseOrderId = sseOrderRes.data.order.id;
      createdOrderIds.push(sseOrderId);

      await pumpUntil((evs) => evs.some((e) => e.event === 'order:created' && e.data.order?.id === sseOrderId));

      // Verificar que aparece en /api/orders/kitchen
      const kitchenRes = await request(baseUrl, '/api/orders/kitchen', { token: cashierToken });
      assert.equal(kitchenRes.status, 200);
      assert.ok(kitchenRes.data.orders.some((o) => o.id === sseOrderId));

      // Avanzar Pendiente -> En preparación -> Listo y confirmar notificación SSE en vivo al cajero
      await request(baseUrl, `/api/orders/${sseOrderId}/status`, {
        method: 'PATCH',
        token: cashierToken,
        body: { status: 'En preparación' },
      });
      await request(baseUrl, `/api/orders/${sseOrderId}/status`, {
        method: 'PATCH',
        token: cashierToken,
        body: { status: 'Listo' },
      });

      await pumpUntil((evs) =>
        evs.some(
          (e) =>
            e.event === 'order:status' &&
            e.data.order?.id === sseOrderId &&
            e.data.new_status === 'Listo'
        )
      );

      ac.abort();
      reader.cancel().catch(() => {});
    });

    await test('Fase 3: Paginación y filtros por fecha, cajero, modalidad y método de pago', async () => {
      const cashiersRes = await request(baseUrl, '/api/orders/cashiers', { token: cashierToken });
      assert.equal(cashiersRes.status, 200);
      assert.ok(cashiersRes.data.cashiers.length >= 2);
      const cashierUser = cashiersRes.data.cashiers.find((c) => c.role === 'cajero') || cashiersRes.data.cashiers[0];

      const todayBogota = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date());

      const p1Res = await request(
        baseUrl,
        `/api/orders?page=1&limit=2&date_from=${todayBogota}&date_to=${todayBogota}&cashier_id=${cashierUser.id}&order_type=${encodeURIComponent('En mesa')}&payment_method=${encodeURIComponent('Efectivo')}`,
        { token: cashierToken }
      );
      assert.equal(p1Res.status, 200);
      assert.ok(p1Res.data.pagination);
      assert.equal(p1Res.data.pagination.page, 1);
      assert.equal(p1Res.data.pagination.limit, 2);
      assert.ok(p1Res.data.orders.length <= 2);
      for (const o of p1Res.data.orders) {
        assert.equal(o.order_type, 'En mesa');
        assert.equal(o.payment_method, 'Efectivo');
      }

      // Errores de validación en filtros y paginación
      const badDate = await request(baseUrl, '/api/orders?date_from=30-11-2026', { token: cashierToken });
      assert.equal(badDate.status, 400);

      const badCashier = await request(baseUrl, '/api/orders?cashier_id=abc', { token: cashierToken });
      assert.equal(badCashier.status, 400);

      const badPage = await request(baseUrl, '/api/orders?page=0', { token: cashierToken });
      assert.equal(badPage.status, 400);

      const badLimit = await request(baseUrl, '/api/orders?limit=500', { token: cashierToken });
      assert.equal(badLimit.status, 400);

      const badType = await request(baseUrl, '/api/orders?order_type=Domicilio', { token: cashierToken });
      assert.equal(badType.status, 400);

      const badMethod = await request(baseUrl, '/api/orders?payment_method=Cripto', { token: cashierToken });
      assert.equal(badMethod.status, 400);
    });

    // 8c. FASE 4: Categorías dinámicas, desactivación de productos, inventario con recetas y caja
    await test('Fase 4: Categorías dinámicas (sin CHECK fijo) y desactivación de productos en vez de borrado', async () => {
      // Cajero no puede crear categoría -> 403
      const cajeroCat = await request(baseUrl, '/api/categories', {
        method: 'POST',
        token: cashierToken,
        body: { name: 'Cat Cajero' },
      });
      assert.equal(cajeroCat.status, 403);

      const catName = `Repostería ${Date.now()}`;
      const catRes = await request(baseUrl, '/api/categories', {
        method: 'POST',
        token: adminToken,
        body: { name: catName },
      });
      assert.equal(catRes.status, 201);
      const catId = catRes.data.category.id;
      createdCategoryIds.push(catId);

      // Crear producto usando la categoría nueva (demuestra eliminación de CHECK fijo)
      const pRes = await request(baseUrl, '/api/products', {
        method: 'POST',
        token: adminToken,
        body: { name: 'Torta Dinámica', category: catName, price: 8500 },
      });
      assert.equal(pRes.status, 201);
      const prodId = pRes.data.product.id;
      createdProductIds.push(prodId);

      // Renombrar categoría actualiza productos asociados
      const renamedCat = `${catName} Editada`;
      const renameRes = await request(baseUrl, `/api/categories/${catId}`, {
        method: 'PATCH',
        token: adminToken,
        body: { name: renamedCat },
      });
      assert.equal(renameRes.status, 200);

      // DELETE desactiva el producto en vez de borrarlo
      const delRes = await request(baseUrl, `/api/products/${prodId}`, {
        method: 'DELETE',
        token: adminToken,
      });
      assert.equal(delRes.status, 200);
      assert.equal(delRes.data.product.available, false);
      assert.equal(delRes.data.product.category, renamedCat);

      // Categoría inexistente en producto -> 400
      const badCatProd = await request(baseUrl, '/api/products', {
        method: 'POST',
        token: adminToken,
        body: { name: 'Sin Cat', category: 'NoExiste', price: 3000 },
      });
      assert.equal(badCatProd.status, 400);
    });

    await test('Fase 4: Inventario con recetas, descuento automático, alerta stock bajo y auto-disponibilidad', async () => {
      const ingRes = await request(baseUrl, '/api/ingredients', {
        method: 'POST',
        token: adminToken,
        body: { name: `Jarabe Test ${Date.now()}`, unit: 'ml', stock: 30, min_stock: 15 },
      });
      assert.equal(ingRes.status, 201);
      const ingId = ingRes.data.ingredient.id;
      createdIngredientIds.push(ingId);

      const prodRes2 = await request(baseUrl, '/api/products', {
        method: 'POST',
        token: adminToken,
        body: { name: `Bebida Receta ${Date.now()}`, category: 'Café', price: 10000 },
      });
      assert.equal(prodRes2.status, 201);
      const prodId = prodRes2.data.product.id;
      createdProductIds.push(prodId);

      // Asignar receta de 20 ml por unidad (stock = 30 ml -> alcanza para 1, no para 2)
      const recRes = await request(baseUrl, `/api/products/${prodId}/recipe`, {
        method: 'PUT',
        token: adminToken,
        body: { items: [{ ingredient_id: ingId, quantity_required: 20 }] },
      });
      assert.equal(recRes.status, 200);
      assert.equal(recRes.data.recipe.length, 1);

      // Vender 1 unidad -> stock baja a 10 (<= min_stock 15 => low_stock: true) y producto pasa a available: false
      const ord1 = await request(baseUrl, '/api/orders', {
        method: 'POST',
        token: cashierToken,
        body: {
          customer_name: 'Cliente Inventario',
          table_number: 'Mostrador',
          items: [{ product_id: prodId, quantity: 1 }],
        },
      });
      assert.equal(ord1.status, 201);
      const ordId = ord1.data.order.id;
      createdOrderIds.push(ordId);

      const ingList = await request(baseUrl, '/api/ingredients', { token: adminToken });
      const trackedIng = ingList.data.ingredients.find((i) => i.id === ingId);
      assert.equal(trackedIng.stock, 10);
      assert.equal(trackedIng.low_stock, true);

      const prodCheck = await request(baseUrl, '/api/products?includeUnavailable=true', { token: adminToken });
      const trackedProd = prodCheck.data.products.find((p) => p.id === prodId);
      assert.equal(trackedProd.available, false);

      // Intentar vender otra unidad sin stock -> 400
      const ordFail = await request(baseUrl, '/api/orders', {
        method: 'POST',
        token: cashierToken,
        body: {
          customer_name: 'Cliente Sin Stock',
          table_number: 'Mostrador',
          items: [{ product_id: prodId, quantity: 1 }],
        },
      });
      assert.equal(ordFail.status, 400);

      // Cancelar el pedido restaura el stock a 30 y reactiva el producto automáticamente
      const cancelOrd = await request(baseUrl, `/api/orders/${ordId}/status`, {
        method: 'PATCH',
        token: adminToken,
        body: { status: 'Cancelado', cancellation_reason: 'Prueba restauración inventario' },
      });
      assert.equal(cancelOrd.status, 200);

      const ingAfterCancel = await request(baseUrl, '/api/ingredients', { token: adminToken });
      const restoredIng = ingAfterCancel.data.ingredients.find((i) => i.id === ingId);
      assert.equal(restoredIng.stock, 30);

      const prodAfterCancel = await request(baseUrl, '/api/products?includeUnavailable=true', { token: adminToken });
      const restoredProd = prodAfterCancel.data.products.find((p) => p.id === prodId);
      assert.equal(restoredProd.available, true);

      // Ajuste que deje stock negativo -> 400
      const negAdj = await request(baseUrl, `/api/ingredients/${ingId}/adjust`, {
        method: 'POST',
        token: adminToken,
        body: { delta: -999, reason: 'Intento negativo' },
      });
      assert.equal(negAdj.status, 400);
    });

    await test('Fase 4: Apertura y cierre de caja por turno, ventas por método, retiros y diferencia', async () => {
      // Asegurar que no quede ninguna caja previa abierta antes de la prueba
      const pre = await request(baseUrl, '/api/cash-register/current', { token: adminToken });
      if (pre.data.register) {
        await request(baseUrl, '/api/cash-register/close', {
          method: 'POST',
          token: adminToken,
          body: { counted_cash: pre.data.register.expected_cash, notes: 'Cierre previo test' },
        });
      }

      const openRes = await request(baseUrl, '/api/cash-register/open', {
        method: 'POST',
        token: cashierToken,
        body: { opening_amount: 100000, notes: 'Turno prueba' },
      });
      assert.equal(openRes.status, 201);
      createdCashRegisterIds.push(openRes.data.register.id);

      // Prohibido abrir dos cajas simultáneas -> 409
      const dupOpen = await request(baseUrl, '/api/cash-register/open', {
        method: 'POST',
        token: cashierToken,
        body: { opening_amount: 50000 },
      });
      assert.equal(dupOpen.status, 409);

      // Crear venta en efectivo y venta mixta dentro del turno
      const oCash = await request(baseUrl, '/api/orders', {
        method: 'POST',
        token: cashierToken,
        body: {
          customer_name: 'Cliente Turno Efectivo',
          table_number: 'Mostrador',
          payment_method: 'Efectivo',
          items: [{ product_id: snackProd.id, quantity: 1 }],
        },
      });
      assert.equal(oCash.status, 201);
      createdOrderIds.push(oCash.data.order.id);

      // Registrar retiro de $15.000
      const movRes = await request(baseUrl, '/api/cash-register/movements', {
        method: 'POST',
        token: cashierToken,
        body: { type: 'Retiro', amount: 15000, description: 'Compra de hielo' },
      });
      assert.equal(movRes.status, 201);

      const curRes = await request(baseUrl, '/api/cash-register/current', { token: cashierToken });
      assert.equal(curRes.status, 200);
      const expectedCash = 100000 + snackProd.price - 15000;
      assert.equal(curRes.data.register.sales_cash, snackProd.price);
      assert.equal(curRes.data.register.total_withdrawals, 15000);
      assert.equal(curRes.data.register.expected_cash, expectedCash);

      // Cerrar caja con faltante de $2.000
      const closeRes = await request(baseUrl, '/api/cash-register/close', {
        method: 'POST',
        token: cashierToken,
        body: { counted_cash: expectedCash - 2000, notes: 'Cierre turno prueba' },
      });
      assert.equal(closeRes.status, 200);
      assert.equal(closeRes.data.report.status, 'Cerrada');
      assert.equal(closeRes.data.report.difference_amount, -2000);

      // Registrar movimiento sin caja abierta -> 409
      const noRegMov = await request(baseUrl, '/api/cash-register/movements', {
        method: 'POST',
        token: cashierToken,
        body: { type: 'Gasto', amount: 5000, description: 'Sin caja' },
      });
      assert.equal(noRegMov.status, 409);
    });

    // 8d. FASE 5: Reportes, Dashboard del día, Exportación CSV/Excel y Auditoría (solo admin)
    await test('Fase 5: Dashboard del día, reportes por rango, exportación CSV/Excel y ventas filtradas por día', async () => {
      // Cajero no puede acceder a reportes ni auditoría -> 403
      const cajeroDash = await request(baseUrl, '/api/reports/dashboard', { token: cashierToken });
      assert.equal(cajeroDash.status, 403);
      const cajeroAudit = await request(baseUrl, '/api/reports/audit', { token: cashierToken });
      assert.equal(cajeroAudit.status, 403);

      const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date());

      // Verificar que summary.total_sales en GET /api/orders NO acumula días anteriores
      const beforeRes = await request(baseUrl, '/api/orders', { token: adminToken });
      const salesTodayBefore = Number(beforeRes.data.summary.total_sales);

      const { rows: oldOrdRows } = await pool.query(
        `INSERT INTO orders (order_number, customer_name, table_number, order_type, payment_method, status, subtotal, total, created_at)
         VALUES ($1, 'Cliente Ayer', 'Mostrador', 'En mesa', 'Efectivo', 'Entregado', 50000, 50000, NOW() - INTERVAL '2 days')
         RETURNING id`,
        [`PED-OLD-${String(Date.now()).slice(-8)}`]
      );
      createdOrderIds.push(oldOrdRows[0].id);

      const afterRes = await request(baseUrl, '/api/orders', { token: adminToken });
      assert.equal(Number(afterRes.data.summary.total_sales), salesTodayBefore);

      // Dashboard del día
      const dash = await request(baseUrl, `/api/reports/dashboard?date=${today}`, { token: adminToken });
      assert.equal(dash.status, 200);
      assert.equal(dash.data.sales_by_hour.length, 24);
      assert.ok(dash.data.orders_count >= 1);
      assert.ok(dash.data.sales_total > 0);
      assert.ok(dash.data.avg_ticket > 0);
      assert.ok(Array.isArray(dash.data.top_products));
      assert.ok(Array.isArray(dash.data.sales_by_payment));

      const badDashDate = await request(baseUrl, '/api/reports/dashboard?date=30-11-2026', { token: adminToken });
      assert.equal(badDashDate.status, 400);

      // Reporte por rango y rango invertido -> 400
      const rangeRes = await request(
        baseUrl,
        `/api/reports/range?date_from=${today}&date_to=${today}`,
        { token: adminToken }
      );
      assert.equal(rangeRes.status, 200);
      assert.ok(rangeRes.data.daily_sales.length >= 1);

      const badRange = await request(
        baseUrl,
        '/api/reports/range?date_from=2026-12-10&date_to=2026-12-01',
        { token: adminToken }
      );
      assert.equal(badRange.status, 400);

      // Exportación CSV y Excel
      const csvRes = await fetch(
        `${baseUrl}/api/reports/export?date_from=${today}&date_to=${today}&format=csv`,
        { headers: { Authorization: `Bearer ${adminToken}` } }
      );
      assert.equal(csvRes.status, 200);
      assert.match(csvRes.headers.get('content-type'), /text\/csv/i);
      const csvText = await csvRes.text();
      assert.match(csvText, /Pedido,Fecha y Hora,Cliente/);

      const xlsRes = await fetch(
        `${baseUrl}/api/reports/export?date_from=${today}&date_to=${today}&format=excel`,
        { headers: { Authorization: `Bearer ${adminToken}` } }
      );
      assert.equal(xlsRes.status, 200);
      assert.match(xlsRes.headers.get('content-type'), /vnd\.ms-excel/i);
      const xlsText = await xlsRes.text();
      assert.match(xlsText, /<Workbook/);
    });

    await test('Fase 5: Auditoría registra cambios de precios, estados, cancelaciones y usuarios', async () => {
      // Cambiar precio de un producto de prueba y restaurarlo
      const pTest = createdProductIds[0];
      await request(baseUrl, `/api/products/${pTest}`, {
        method: 'PATCH',
        token: adminToken,
        body: { price: 5200 },
      });

      const auditRes = await request(baseUrl, '/api/reports/audit?limit=100', { token: adminToken });
      assert.equal(auditRes.status, 200);
      const actions = new Set(auditRes.data.logs.map((l) => l.action));
      assert.ok(actions.has('PRODUCT_PRICE_CHANGE'), 'Falta log PRODUCT_PRICE_CHANGE');
      assert.ok(actions.has('ORDER_STATUS_CHANGE'), 'Falta log ORDER_STATUS_CHANGE');
      assert.ok(actions.has('ORDER_CANCELLED'), 'Falta log ORDER_CANCELLED');
      assert.ok(actions.has('USER_CREATED'), 'Falta log USER_CREATED');
      assert.ok(actions.has('USER_UPDATED'), 'Falta log USER_UPDATED');
      assert.ok(actions.has('USER_PASSWORD_RESET'), 'Falta log USER_PASSWORD_RESET');
    });

    // 8e. FASE 6: Calidad, accesibilidad, responsive, seguridad de endpoints y respaldo pg_dump
    await test('Fase 6: Todos los endpoints protegidos rechazan acceso anónimo (401)', async () => {
      const protectedEndpoints = [
        '/api/users',
        '/api/categories',
        '/api/ingredients',
        '/api/tables',
        '/api/modifiers',
        '/api/cash-register/current',
        '/api/cash-register/history',
        '/api/reports/dashboard',
        '/api/reports/range',
        '/api/reports/export',
        '/api/reports/audit',
      ];
      for (const ep of protectedEndpoints) {
        const r = await request(baseUrl, ep);
        assert.equal(r.status, 401, `Endpoint ${ep} debería responder 401 sin token`);
      }
    });

    await test('Fase 6: Frontend cumple requisitos de accesibilidad y responsive móvil/tablet', async () => {
      const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
      const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'styles.css'), 'utf8');

      assert.match(html, /<html lang="es">/);
      assert.match(html, /class="skip-link"/);
      assert.match(html, /aria-modal="true"/);
      assert.match(html, /role="dialog"/);
      assert.match(css, /@media \(max-width: 820px\)/);
      assert.match(css, /@media \(max-width: 560px\)/);
      assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
      assert.match(css, /@media print/);
    });

    await test('Fase 6: Script de respaldo automático pg_dump genera archivo SQL válido', async () => {
      const tmpBackupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cafe-bruma-bak-'));
      try {
        const info = runBackup(tmpBackupDir);
        assert.ok(fs.existsSync(info.outFile));
        assert.ok(info.bytes > 500, 'El archivo de respaldo está vacío o demasiado pequeño');
        const content = fs.readFileSync(info.outFile, 'utf8');
        assert.match(content, /CREATE TABLE.*orders/i);
        assert.match(content, /CREATE TABLE.*users/i);
      } finally {
        fs.rmSync(tmpBackupDir, { recursive: true, force: true });
      }
    });

    // 9. Concurrencia (> 5 usuarios simultáneos: 15 usuarios)
    await test('Concurrencia: 15 usuarios simultáneos creando y consultando pedidos en < 1s', async () => {
      const concurrentUsers = 15;
      const tasks = Array.from({ length: concurrentUsers }, async (_, idx) => {
        const orderRes = await request(baseUrl, '/api/orders', {
          method: 'POST',
          token: cashierToken,
          body: {
            customer_name: `Cliente Concurrente ${idx + 1}`,
            table_number: `Mesa ${(idx % 6) + 1}`,
            items: [{ product_id: coffeeProd.id, quantity: 2 }],
          },
        });
        assert.equal(orderRes.status, 201);
        createdOrderIds.push(orderRes.data.order.id);

        const listRes = await request(baseUrl, '/api/orders', { token: cashierToken });
        assert.equal(listRes.status, 200);

        return {
          createMs: orderRes.elapsedMs,
          listMs: listRes.elapsedMs,
          orderNumber: orderRes.data.order.order_number,
        };
      });

      const outcomes = await Promise.all(tasks);
      const uniqueNumbers = new Set(outcomes.map((o) => o.orderNumber));
      assert.equal(uniqueNumbers.size, concurrentUsers, 'Números de pedido duplicados bajo concurrencia');

      const maxCreateMs = Math.max(...outcomes.map((o) => o.createMs));
      const maxListMs = Math.max(...outcomes.map((o) => o.listMs));
      console.log(
        `   ↳ 15 usuarios concurrentes OK | Máx creación: ${maxCreateMs}ms | Máx consulta: ${maxListMs}ms`
      );
      assert.ok(maxCreateMs < 1000, `Creación tardó ${maxCreateMs}ms (>= 1000ms)`);
      assert.ok(maxListMs < 1000, `Consulta tardó ${maxListMs}ms (>= 1000ms)`);
    });

    // 10. Rate limiting en /api/auth/login
    await test('Seguridad: Rate limiting en /api/auth/login devuelve 429 al exceder intentos', async () => {
      let hit429 = false;
      for (let i = 0; i < 20; i++) {
        const res = await request(baseUrl, '/api/auth/login', {
          method: 'POST',
          body: { email: 'cajero@cafebruma.co', password: 'wrongpassword' },
        });
        if (res.status === 429) {
          hit429 = true;
          assert.match(res.data.error, /demasiados intentos/i);
          break;
        }
      }
      assert.ok(hit429, 'El rate limiter no bloqueó los intentos excesivos con 429');
    });
  } finally {
    if (createdOrderIds.length > 0) {
      await pool.query('DELETE FROM orders WHERE id = ANY($1::int[])', [createdOrderIds]);
    }
    if (createdProductIds.length > 0) {
      await pool.query('DELETE FROM products WHERE id = ANY($1::int[])', [createdProductIds]);
    }
    if (createdIngredientIds.length > 0) {
      await pool.query('DELETE FROM ingredients WHERE id = ANY($1::int[])', [createdIngredientIds]);
    }
    if (createdCategoryIds.length > 0) {
      await pool.query('DELETE FROM categories WHERE id = ANY($1::int[])', [createdCategoryIds]);
    }
    if (createdCashRegisterIds.length > 0) {
      await pool.query('DELETE FROM cash_registers WHERE id = ANY($1::int[])', [createdCashRegisterIds]);
    }
    if (createdUserIds.length > 0) {
      await pool.query('DELETE FROM users WHERE id = ANY($1::int[])', [createdUserIds]);
    }
    if (createdTableIds.length > 0) {
      await pool.query('DELETE FROM dining_tables WHERE id = ANY($1::int[])', [createdTableIds]);
    }
    server.close();
    await pool.end();
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\nResumen: ${results.length - failed.length}/${results.length} pruebas pasaron.`);
  if (failed.length > 0) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error('Error fatal en suite de pruebas:', err);
  process.exit(1);
});
