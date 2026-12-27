const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const bcrypt = require('bcryptjs');
require('dotenv').config();
process.env.DISABLE_REAL_EMAIL = '1';
process.env.NODE_ENV = 'test';

const app = require('../server');

test('Phase 1-3 Upgrades: Health, Lenses, Coupons, Multi-Item Rx Orders, Self-Cancel & IDOR Guards', async (t) => {
    const server = http.createServer(app);
    await new Promise(resolve => server.listen(0, resolve));
    const port = server.address().port;
    const baseUrl = `http://localhost:${port}`;

    await app.initialization;
    const pool = app._test.dbPool;

    const ts = Date.now();
    const passHash = await bcrypt.hash('TestPass#2026', 12);
    const [u1] = await pool.query(
        'INSERT INTO users (name, username, email, password_hash, role) VALUES (?, ?, ?, ?, "customer")',
        ['Test Customer A', `cust_a_${ts}`, `cust_a_${ts}@teststore.com`, passHash]
    );
    const [u2] = await pool.query(
        'INSERT INTO users (name, username, email, password_hash, role) VALUES (?, ?, ?, ?, "customer")',
        ['Test Customer B', `cust_b_${ts}`, `cust_b_${ts}@teststore.com`, passHash]
    );
    const userAId = u1.insertId;
    const userBId = u2.insertId;

    const [pInsert] = await pool.query(
        `INSERT INTO products (name, brand, category, frame_shape, image_url, tryon_image_url, price, stock, lens_width_mm, bridge_mm, temple_mm, weight_g, material, fit_size, is_active)
         VALUES (?, 'TestBrand', 'Optical', 'Round', '/assets/1.png', '/assets/1.png', 1000.00, 10, 51, 19, 142, 19.5, 'Titanium', 'Medium', 1)`,
        [`Upgrade Test Frame ${ts}`]
    );
    const productId = pInsert.insertId;

    const couponCode = `TESTSAVE${String(ts).slice(-5)}`;
    await pool.query(
        'INSERT INTO coupons (code, discount_type, discount_value, min_order_amount, max_uses, is_active) VALUES (?, "fixed", 200.00, 1000.00, 5, 1)',
        [couponCode]
    );

    let createdOrderId = null;

    t.after(async () => {
        try {
            if (createdOrderId) {
                await pool.query('DELETE FROM order_items WHERE order_id = ?', [createdOrderId]);
                await pool.query('DELETE FROM orders WHERE id = ?', [createdOrderId]);
            }
            await pool.query('DELETE FROM vto_events WHERE product_id = ?', [productId]);
            await pool.query('DELETE FROM prescriptions WHERE user_id IN (?, ?)', [userAId, userBId]);
            await pool.query('DELETE FROM coupons WHERE code = ?', [couponCode]);
            await pool.query('DELETE FROM products WHERE id = ?', [productId]);
            await pool.query('DELETE FROM sessions WHERE user_id IN (?, ?)', [userAId, userBId]);
            await pool.query('DELETE FROM users WHERE id IN (?, ?)', [userAId, userBId]);
        } catch (_) {}
        if (server.closeAllConnections) server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
        if (app._test?.dbPool) {
            await app._test.dbPool.end();
        }
    });

    async function loginAs(username) {
        const res = await fetch(`${baseUrl}/api/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, password: 'TestPass#2026' })
        });
        assert.equal(res.status, 200);
        const cookie = (res.headers.get('set-cookie') || '').split(';')[0];
        const data = await res.json();
        return { cookie, csrfToken: data.csrfToken };
    }

    const sessionA = await loginAs(`cust_a_${ts}`);
    const sessionB = await loginAs(`cust_b_${ts}`);

    await t.test('1. Healthz, Lenses API & Single Product API return expected fields', async () => {
        const health = await fetch(`${baseUrl}/healthz`).then(r => r.json());
        assert.equal(health.ok, true);

        const lensesRes = await fetch(`${baseUrl}/api/lenses`).then(r => r.json());
        assert.equal(lensesRes.success, true);
        assert.equal(lensesRes.lensIndexes.length, 4);

        const prodRes = await fetch(`${baseUrl}/api/products/${productId}`).then(r => r.json());
        assert.equal(prodRes.success, true);
        assert.equal(prodRes.product.lens_width_mm, 51);
        assert.equal(prodRes.product.material, 'Titanium');
    });

    await t.test('2. VTO Analytics endpoint records try-on event', async () => {
        const res = await fetch(`${baseUrl}/api/analytics/vto-event`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ product_id: productId, frame_shape: 'Round', mode: '3d', face_shape: 'Oval' })
        });
        assert.equal(res.status, 200);
        const data = await res.json();
        assert.equal(data.success, true);
    });

    await t.test('3. Coupon validation calculates discount accurately', async () => {
        const res = await fetch(`${baseUrl}/api/coupons/validate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ code: couponCode, subtotal: 2500 })
        });
        assert.equal(res.status, 200);
        const data = await res.json();
        assert.equal(data.success, true);
        assert.equal(data.discount_amount, 200);
        assert.equal(data.final_total, 2300);
    });

    await t.test('4. Order with lens_index 1.67 (+1500), per-item prescription, and coupon deducts stock accurately', async () => {
        const res = await fetch(`${baseUrl}/api/orders`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Cookie': sessionA.cookie,
                'X-CSRF-Token': sessionA.csrfToken
            },
            body: JSON.stringify({
                shipping_name: 'Test Customer A',
                shipping_phone: '0812345678',
                shipping_address: '123 Bangkok',
                payment_method: 'COD',
                coupon_code: couponCode,
                items: [
                    {
                        product_id: productId,
                        quantity: 2,
                        lens_id: 2, // Blue Block +500
                        lens_index: '1.67', // +1500
                        prescription: {
                            sphere_left: -4.25,
                            sphere_right: -4.5,
                            cylinder_left: -0.75,
                            cylinder_right: -0.5,
                            axis_left: 90,
                            axis_right: 85,
                            pd: 63.5
                        }
                    }
                ]
            })
        });
        assert.equal(res.status, 200);
        const data = await res.json();
        assert.equal(data.success, true);
        createdOrderId = data.orderId;
        // Unit price = 1000 (frame) + 500 (blue block) + 1500 (index 1.67) = 3000 x 2 = 6000 - 200 coupon = 5800
        assert.equal(data.subtotal_amount, 6000);
        assert.equal(data.discount_amount, 200);
        assert.equal(data.total_amount, 5800);

        const [pAfter] = await pool.query('SELECT stock FROM products WHERE id = ?', [productId]);
        assert.equal(pAfter[0].stock, 8);
    });

    await t.test('5. IDOR Guard: Customer B cannot view or cancel Customer A order or access Admin coupons', async () => {
        const viewOrders = await fetch(`${baseUrl}/api/orders/user/${userAId}`, {
            headers: { 'Cookie': sessionB.cookie }
        });
        assert.equal(viewOrders.status, 403);

        const cancelAttempt = await fetch(`${baseUrl}/api/orders/${createdOrderId}/cancel`, {
            method: 'POST',
            headers: { 'Cookie': sessionB.cookie, 'X-CSRF-Token': sessionB.csrfToken }
        });
        assert.equal(cancelAttempt.status, 403);

        const adminCoupons = await fetch(`${baseUrl}/api/admin/coupons`, {
            headers: { 'Cookie': sessionB.cookie }
        });
        assert.equal(adminCoupons.status, 403);
    });

    await t.test('6. Customer A can self-cancel pending order and stock is restored', async () => {
        const res = await fetch(`${baseUrl}/api/orders/${createdOrderId}/cancel`, {
            method: 'POST',
            headers: { 'Cookie': sessionA.cookie, 'X-CSRF-Token': sessionA.csrfToken }
        });
        assert.equal(res.status, 200);
        const data = await res.json();
        assert.equal(data.success, true);

        const [pRestored] = await pool.query('SELECT stock FROM products WHERE id = ?', [productId]);
        assert.equal(pRestored[0].stock, 10);
    });
});
