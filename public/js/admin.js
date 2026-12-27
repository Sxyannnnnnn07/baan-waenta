// Admin State
let adminUser = null;
let csrfToken = null;
let topProductsChartInstance = null;
let popularLensesChartInstance = null;
let salesTrendChartInstance = null;
let vtoStatsChartInstance = null;
let cachedMetrics = null;
let cachedAdminOrders = [];
let cachedAdminProducts = [];

// Theme Management (Light / Dark Mode)
function initTheme() {
    const savedTheme = localStorage.getItem('baan_waenta_theme') || localStorage.getItem('theme') || 'light';
    document.documentElement.setAttribute('data-theme', savedTheme);
    updateThemeIcon(savedTheme);
}

function toggleTheme() {
    const currentTheme = document.documentElement.getAttribute('data-theme') || 'light';
    const newTheme = currentTheme === 'light' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', newTheme);
    localStorage.setItem('baan_waenta_theme', newTheme);
    localStorage.setItem('theme', newTheme);
    updateThemeIcon(newTheme);
}

function updateThemeIcon(theme) {
    const icon = document.getElementById('theme-icon');
    if (icon) {
        icon.setAttribute('name', theme === 'dark' ? 'sunny-outline' : 'moon-outline');
    }
}
window.toggleTheme = toggleTheme;

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>'"]/g, character => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
    })[character]);
}

document.addEventListener('DOMContentLoaded', async () => {
    initTheme();
    initAdminCustomSelects();
    if (!await checkAdminAccess()) return;
    fetchDashboardMetrics();
    fetchOrdersList();
    fetchStockProducts();
    fetchCouponsList();
    fetchReviewsList();
    setupAdminFormListeners();
});

function setupAdminFormListeners() {
    // Validate that only .png files are selected for the 5 image inputs
    for (let i = 1; i <= 5; i++) {
        const input = document.getElementById(`prod-image-${i}`);
        if (input) {
            input.addEventListener('change', () => {
                if (input.files.length > 0) {
                    const file = input.files[0];
                    if (!file.name.toLowerCase().endsWith('.png') && file.type !== 'image/png') {
                        alert(`ช่องที่ ${i}: กรุณาเลือกเฉพาะไฟล์รูปภาพนามสกุล .png เท่านั้นครับ`);
                        input.value = '';
                    }
                }
            });
        }
    }

    // Validate that 3D model is .glb
    const modelInput = document.getElementById('prod-model-3d');
    if (modelInput) {
        modelInput.addEventListener('change', () => {
            if (modelInput.files.length > 0) {
                const file = modelInput.files[0];
                if (!file.name.toLowerCase().endsWith('.glb')) {
                    alert('กรุณาเลือกไฟล์โมเดล 3D นามสกุล .glb เท่านั้นครับ');
                    modelInput.value = '';
                }
            }
        });
    }
}

async function adminApiFetch(url, options = {}) {
    const method = (options.method || 'GET').toUpperCase();
    const headers = new Headers(options.headers || {});
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && csrfToken) {
        headers.set('X-CSRF-Token', csrfToken);
    }
    const response = await fetch(url, { ...options, headers, credentials: 'same-origin' });
    if (response.status === 401 || response.status === 403) {
        adminUser = null;
        csrfToken = null;
    }
    return response;
}

// 1. Guard check for Admin Role using the server-side session.
async function checkAdminAccess() {
    try {
        const response = await adminApiFetch('/api/auth/me');
        if (!response.ok) throw new Error('Not signed in');
        const data = await response.json();
        adminUser = data.user;
        csrfToken = data.csrfToken;
    } catch (_) {
        alert('กรุณาเข้าสู่ระบบในฐานะผู้ดูแลระบบก่อนครับ');
        window.location.href = '/';
        return false;
    }
    if (adminUser.role !== 'admin') {
        alert('บัญชีนี้ไม่มีสิทธิ์เข้าถึงแดชบอร์ดหลังบ้าน');
        window.location.href = '/';
        return false;
    }
    return true;
}

// 2. Fetch and render Analytics Indicators & Charts
async function fetchDashboardMetrics() {
    try {
        const res = await adminApiFetch('/api/admin/analytics');
        const data = await res.json();
        
        if (data.success) {
            const m = data.metrics;
            cachedMetrics = m;
            document.getElementById('metric-sales').innerText = `${parseFloat(m.totalSales).toLocaleString()} ฿`;
            
            const ordersElem = document.getElementById('metric-orders');
            if (ordersElem) {
                ordersElem.innerText = m.completedOrders ?? m.totalOrders;
            }
            const ordersSub = document.getElementById('metric-orders-subtext');
            if (ordersSub) {
                ordersSub.innerText = m.totalOrders > 0 
                    ? `สำเร็จ ${m.completedOrders} จาก ${m.totalOrders} รายการ`
                    : 'ยังไม่มีคำสั่งซื้อ';
            }

            const stockElem = document.getElementById('metric-stock');
            if (stockElem) {
                stockElem.innerText = `${m.totalStock || 0} ชิ้น`;
            }
            const stockSub = document.getElementById('metric-stock-subtext');
            if (stockSub) {
                stockSub.innerText = `พร้อมจำหน่าย (รวม ${m.totalProducts || 0} รุ่น)`;
            }

            const convElem = document.getElementById('metric-conversion');
            if (convElem) {
                convElem.innerText = `${m.conversionRate}%`;
            }

            document.getElementById('metric-customers').innerText = m.totalCustomers;

            // Low-stock alert banner
            const lowBanner = document.getElementById('low-stock-alert-banner');
            const lowList = m.lowStockProducts || [];
            if (lowBanner) {
                if (lowList.length > 0) {
                    lowBanner.style.display = 'flex';
                    lowBanner.innerHTML = `
                        <div style="display:flex; align-items:center; gap:0.5rem; flex-wrap:wrap;">
                            <ion-icon name="warning-outline" style="font-size:1.3rem;"></ion-icon>
                            <strong>แจ้งเตือนสต็อกใกล้หมด (${lowList.length} รุ่น):</strong>
                            <span>${lowList.map(p => `${escapeHtml(p.name)} (เหลือ ${p.stock})`).join(' • ')}</span>
                        </div>
                    `;
                } else {
                    lowBanner.style.display = 'none';
                }
            }

            const vtoBadge = document.getElementById('vto-total-badge');
            if (vtoBadge) vtoBadge.innerText = `ลองทั้งหมด ${Number(m.totalVtoSessions || 0).toLocaleString()} ครั้ง`;

            // Render all 4 analytics charts
            renderTopProductsChart(m.topProducts || []);
            renderPopularLensesChart(m.popularLenses || []);
            renderSalesTrendChart(m.salesTrend || []);
            renderVtoStatsChart(m.popularTryOn || []);
        }
    } catch (error) {
        console.error('Error fetching analytics:', error);
    }
}

// Render Top 5 Best-Selling Frames (Horizontal Bar Chart)
function renderTopProductsChart(items) {
    const canvas = document.getElementById('top-products-chart');
    if (!canvas) return;

    if (topProductsChartInstance) {
        topProductsChartInstance.destroy();
        topProductsChartInstance = null;
    }

    if (!window.Chart) {
        console.warn('Chart.js is not loaded');
        return;
    }

    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    const textColor = isDark ? '#e2e8f0' : '#1e2022';
    const subtleColor = isDark ? '#94a3b8' : '#64748b';
    const gridColor = isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(0, 0, 0, 0.06)';

    const validItems = (items && items.length > 0) ? items : [{ name: 'ยังไม่มีข้อมูลสินค้า', brand: '', total_sold: 0 }];

    const labels = validItems.map(item => {
        let name = item.name || 'ไม่ระบุชื่อ';
        if (name.length > 22) name = name.substring(0, 20) + '...';
        return name;
    });

    const dataValues = validItems.map(item => Number(item.total_sold) || 0);

    const barColors = [
        '#3b82f6', // Sapphire Blue
        '#10b981', // Emerald Green
        '#f59e0b', // Amber
        '#8b5cf6', // Violet
        '#ec4899'  // Rose Pink
    ];

    const ctx = canvas.getContext('2d');
    topProductsChartInstance = new Chart(ctx, {
        type: 'bar',
        data: {
            labels: labels,
            datasets: [{
                label: 'จำนวนที่ขายได้ (ชิ้น)',
                data: dataValues,
                backgroundColor: barColors.slice(0, labels.length),
                borderRadius: 6,
                borderSkipped: false,
                barThickness: 18,
                maxBarThickness: 24
            }]
        },
        options: {
            indexAxis: 'y',
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: {
                    display: false
                },
                tooltip: {
                    callbacks: {
                        title: (tooltipItems) => {
                            const index = tooltipItems[0].dataIndex;
                            const item = validItems[index];
                            return item ? `${item.name} (${item.brand || 'ร้านค้า'})` : tooltipItems[0].label;
                        },
                        label: (context) => ` ขายได้แล้ว: ${context.parsed.x} ชิ้น`
                    }
                }
            },
            scales: {
                x: {
                    beginAtZero: true,
                    ticks: {
                        color: subtleColor,
                        stepSize: 1,
                        precision: 0,
                        font: { family: "'IBM Plex Sans Thai', sans-serif" }
                    },
                    grid: {
                        color: gridColor
                    }
                },
                y: {
                    ticks: {
                        color: textColor,
                        font: { family: "'IBM Plex Sans Thai', sans-serif", size: 12 }
                    },
                    grid: {
                        display: false
                    }
                }
            }
        }
    });
}

// Render Popular Lens Types (Doughnut Chart)
function renderPopularLensesChart(items) {
    const canvas = document.getElementById('popular-lenses-chart');
    if (!canvas) return;

    if (popularLensesChartInstance) {
        popularLensesChartInstance.destroy();
        popularLensesChartInstance = null;
    }

    if (!window.Chart) {
        console.warn('Chart.js is not loaded');
        return;
    }

    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    const textColor = isDark ? '#e2e8f0' : '#1e2022';

    const validItems = (items && items.length > 0) ? items : [
        { lens_type: 'เลนส์ธรรมดา', count: 0 },
        { lens_type: 'เลนส์กรองแสงฟ้า', count: 0 },
        { lens_type: 'เลนส์ปรับแสงออโต้', count: 0 }
    ];

    const labels = validItems.map(item => item.lens_type || 'เลนส์ทั่วไป');
    const dataValues = validItems.map(item => Number(item.count) || 0);
    const totalCount = dataValues.reduce((a, b) => a + b, 0);

    const palette = [
        '#6366f1', // Indigo
        '#06b6d4', // Cyan
        '#f59e0b', // Amber
        '#10b981', // Emerald
        '#ec4899'  // Pink
    ];

    const ctx = canvas.getContext('2d');
    popularLensesChartInstance = new Chart(ctx, {
        type: 'doughnut',
        data: {
            labels: labels,
            datasets: [{
                data: totalCount === 0 ? validItems.map(() => 1) : dataValues,
                backgroundColor: totalCount === 0
                    ? (isDark ? ['#334155', '#475569', '#64748b'] : ['#e2e8f0', '#cbd5e1', '#94a3b8'])
                    : palette.slice(0, labels.length),
                borderWidth: 2,
                borderColor: isDark ? '#1a1b1e' : '#ffffff',
                hoverOffset: 6
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: {
                    position: 'bottom',
                    labels: {
                        color: textColor,
                        font: { family: "'IBM Plex Sans Thai', sans-serif", size: 12 },
                        padding: 12,
                        usePointStyle: true,
                        pointStyle: 'circle'
                    }
                },
                tooltip: {
                    callbacks: {
                        label: (context) => {
                            if (totalCount === 0) return ' ยังไม่มีรายการสั่งตัดเลนส์';
                            const val = dataValues[context.dataIndex];
                            const pct = totalCount > 0 ? ((val / totalCount) * 100).toFixed(1) : 0;
                            return ` ${context.label}: ${val} ครั้ง (${pct}%)`;
                        }
                    }
                }
            },
            cutout: '62%'
        }
    });
}

// Observe theme attribute changes to automatically re-render charts
if (typeof MutationObserver !== 'undefined') {
    const themeObserver = new MutationObserver(() => {
        if (cachedMetrics) {
            renderTopProductsChart(cachedMetrics.topProducts || []);
            renderPopularLensesChart(cachedMetrics.popularLenses || []);
            renderSalesTrendChart(cachedMetrics.salesTrend || []);
            renderVtoStatsChart(cachedMetrics.popularTryOn || []);
        }
    });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
}

function renderSalesTrendChart(items) {
    const canvas = document.getElementById('sales-trend-chart');
    if (!canvas || !window.Chart) return;
    if (salesTrendChartInstance) { salesTrendChartInstance.destroy(); salesTrendChartInstance = null; }

    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    const subtleColor = isDark ? '#94a3b8' : '#64748b';
    const gridColor = isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.06)';
    const labels = (items || []).map(i => i.date);
    const values = (items || []).map(i => Number(i.sales || 0));

    salesTrendChartInstance = new Chart(canvas.getContext('2d'), {
        type: 'line',
        data: {
            labels,
            datasets: [{
                label: 'ยอดขาย (บาท)',
                data: values,
                borderColor: '#10b981',
                backgroundColor: 'rgba(16, 185, 129, 0.14)',
                fill: true,
                tension: 0.35,
                pointRadius: 4,
                pointBackgroundColor: '#10b981'
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: { legend: { display: false } },
            scales: {
                x: { ticks: { color: subtleColor }, grid: { display: false } },
                y: { beginAtZero: true, ticks: { color: subtleColor }, grid: { color: gridColor } }
            }
        }
    });
}

function renderVtoStatsChart(items) {
    const canvas = document.getElementById('vto-stats-chart');
    if (!canvas || !window.Chart) return;
    if (vtoStatsChartInstance) { vtoStatsChartInstance.destroy(); vtoStatsChartInstance = null; }

    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    const subtleColor = isDark ? '#94a3b8' : '#64748b';
    const gridColor = isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.06)';
    const valid = items && items.length ? items : [{ shape: 'ยังไม่มีข้อมูลการลองแว่น', count: 0 }];

    vtoStatsChartInstance = new Chart(canvas.getContext('2d'), {
        type: 'bar',
        data: {
            labels: valid.map(i => i.shape),
            datasets: [{
                label: 'จำนวนครั้งที่ลอง',
                data: valid.map(i => Number(i.count || 0)),
                backgroundColor: ['#8b5cf6', '#3b82f6', '#ec4899', '#10b981', '#f59e0b'],
                borderRadius: 6
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: { legend: { display: false } },
            scales: {
                x: { ticks: { color: subtleColor }, grid: { display: false } },
                y: { beginAtZero: true, ticks: { color: subtleColor, stepSize: 1, precision: 0 }, grid: { color: gridColor } }
            }
        }
    });
}

// 3. Fetch and Render Customer Orders (with Prescription Card, Lab Job Ticket, Search/Filter & CSV Export)
async function fetchOrdersList() {
    const tableBody = document.getElementById('orders-list-table');
    try {
        const res = await adminApiFetch('/api/admin/orders');
        const data = await res.json();

        if (data.success) {
            const grouped = {};
            (data.orders || []).forEach(row => {
                if (!grouped[row.order_id]) {
                    grouped[row.order_id] = {
                        id: row.order_id,
                        customer: row.customer_name,
                        customer_email: row.customer_email,
                        total: row.total_amount,
                        coupon_code: row.coupon_code,
                        discount_amount: row.discount_amount,
                        status: row.status,
                        created_at: row.created_at,
                        date: new Date(row.created_at).toLocaleDateString('th-TH', { year: 'numeric', month: 'short', day: 'numeric' }),
                        shipping_name: row.shipping_name,
                        shipping_phone: row.shipping_phone,
                        shipping_address: row.shipping_address,
                        payment_method: row.payment_method,
                        slip_image: row.slip_image,
                        tracking_number: row.tracking_number,
                        items: []
                    };
                }
                if (row.product_name) {
                    grouped[row.order_id].items.push({
                        name: row.product_name,
                        brand: row.product_brand,
                        image: row.product_image,
                        lens_width_mm: row.lens_width_mm || 50,
                        bridge_mm: row.bridge_mm || 20,
                        temple_mm: row.temple_mm || 145,
                        quantity: row.quantity,
                        lens_type: row.lens_type,
                        lens_index: row.lens_index || '1.56',
                        prescription: row.prescription || null,
                        unit_price: row.unit_price
                    });
                }
            });

            cachedAdminOrders = Object.values(grouped).sort((a, b) => Number(b.id) - Number(a.id));
            renderFilteredAdminOrders();
        }
    } catch (error) {
        console.error('Error fetching orders:', error);
        tableBody.innerHTML = `<tr><td colspan="7" style="text-align: center; color: red; padding: 2rem;">เกิดข้อผิดพลาดในการโหลดข้อมูลคำสั่งซื้อ</td></tr>`;
    }
}

function renderFilteredAdminOrders() {
    const tableBody = document.getElementById('orders-list-table');
    if (!tableBody) return;
    const query = (document.getElementById('admin-order-search')?.value || '').trim().toLowerCase();
    const statusFilter = document.getElementById('admin-order-status-filter')?.value || 'all';

    let list = [...cachedAdminOrders];
    if (statusFilter !== 'all') {
        list = list.filter(o => o.status === statusFilter);
    }
    if (query) {
        list = list.filter(o =>
            String(o.id).includes(query) ||
            (o.customer || '').toLowerCase().includes(query) ||
            (o.shipping_name || '').toLowerCase().includes(query) ||
            (o.shipping_phone || '').toLowerCase().includes(query) ||
            (o.tracking_number || '').toLowerCase().includes(query) ||
            o.items.some(i => (i.name || '').toLowerCase().includes(query))
        );
    }

    tableBody.innerHTML = '';
    if (list.length === 0) {
        tableBody.innerHTML = `<tr><td colspan="7" style="text-align: center; color: var(--text-secondary); padding: 2.5rem;">ไม่พบรายการคำสั่งซื้อที่ตรงกับเงื่อนไข</td></tr>`;
        return;
    }

    list.forEach(order => {
        const tr = document.createElement('tr');

        let badgeClass = 'badge-pending';
        let statusText = 'รอดำเนินการ';
        if (order.status === 'paid') {
            badgeClass = 'badge-paid';
            statusText = 'ชำระเงินแล้ว / เตรียมส่ง';
        } else if (order.status === 'payment_review') {
            badgeClass = 'badge-pending';
            statusText = 'รอตรวจสอบสลิป';
        } else if (order.status === 'shipped') {
            badgeClass = 'badge-shipped';
            statusText = 'จัดส่งเรียบร้อย';
        } else if (order.status === 'completed') {
            badgeClass = 'badge-completed';
            statusText = 'สำเร็จ';
        } else if (order.status === 'cancelled') {
            badgeClass = 'badge-cancelled';
            statusText = 'ยกเลิกแล้ว';
        }

        let primaryActionHtml = '';
        let cancelActionHtml = '';
        if (order.status === 'pending' || order.status === 'payment_review') {
            primaryActionHtml = `<button class="btn-order-action btn-confirm" onclick="updateOrderStatus(${order.id}, 'paid')"><ion-icon name="checkmark-outline"></ion-icon> ยืนยันชำระเงิน</button>`;
            cancelActionHtml = `<button class="btn-order-action btn-cancel" onclick="updateOrderStatus(${order.id}, 'cancelled')"><ion-icon name="close-outline"></ion-icon> ยกเลิก</button>`;
        } else if (order.status === 'paid') {
            primaryActionHtml = `<button class="btn-order-action btn-ship" onclick="openTrackingModal(${order.id})"><ion-icon name="paper-plane-outline"></ion-icon> ส่งสินค้าแล้ว</button>`;
            cancelActionHtml = `<button class="btn-order-action btn-cancel" onclick="updateOrderStatus(${order.id}, 'cancelled')"><ion-icon name="close-outline"></ion-icon> ยกเลิก</button>`;
        } else if (order.status === 'shipped') {
            primaryActionHtml = `<button class="btn-order-action btn-confirm" onclick="updateOrderStatus(${order.id}, 'completed')"><ion-icon name="checkmark-done-outline"></ion-icon> ปิดงานสำเร็จ</button>`;
        }

        const labTicketBtn = `<button class="btn-order-action" style="background:rgba(59,130,246,0.12);color:#2563eb;border:1px solid rgba(59,130,246,0.3);" onclick="printLabJobTicket(${order.id})" title="พิมพ์ใบสั่งตัดเลนส์"><ion-icon name="print-outline"></ion-icon> ใบสั่งตัดเลนส์</button>`;
        const deleteActionHtml = `<button class="btn-order-action btn-delete" onclick="deleteOrder(${order.id})" title="ลบคำสั่งซื้อ #${order.id}"><ion-icon name="trash-outline"></ion-icon> ลบออเดอร์</button>`;

        const slipAdminHtml = order.slip_image
            ? `<a href="javascript:void(0)" data-slip-url="${escapeHtml(order.slip_image)}" style="display:inline-flex; align-items:center; gap:0.25rem; background-color:#ebf8ff; border:1px solid #bee3f8; color:#2b6cb0; border-radius:6px; padding:0.2rem 0.5rem; font-size:0.75rem; font-weight:600; text-decoration:none; cursor:pointer; white-space:nowrap;"><ion-icon name="image-outline"></ion-icon> ดูสลิปโอนเงิน</a>`
            : '';

        const trackingAdminHtml = order.tracking_number
            ? `<span style="font-size:0.75rem; color:#2d3748; background:#edf2f7; border:1px solid var(--border-color); padding:0.2rem 0.5rem; border-radius:6px; display:inline-flex; align-items:center; gap:0.25rem; font-weight:600; white-space:nowrap;"><ion-icon name="paper-plane-outline"></ion-icon> ${escapeHtml(order.tracking_number)}</span>`
            : '';

        let paymentText = 'เก็บเงินปลายทาง';
        let paymentIcon = '💵';
        if (order.payment_method === 'BankTransfer') { paymentText = 'โอนผ่านธนาคาร'; paymentIcon = '🏦'; }
        else if (order.payment_method === 'QRCode') { paymentText = 'สแกน QR-code'; paymentIcon = '📱'; }
        else if (order.payment_method === 'CreditCard') { paymentText = 'บัตรเครดิต'; paymentIcon = '💳'; }

        const glassesHtml = order.items.map(item => `
            <div class="order-glasses-item">
                <div class="order-glasses-thumb">
                    <img src="${escapeHtml(item.image || '/assets/round.svg')}" alt="${escapeHtml(item.name)}">
                </div>
                <div style="flex: 1; min-width: 0;">
                    <div class="order-glasses-name">${escapeHtml(item.name)}</div>
                    <span class="order-glasses-qty">จำนวน: <strong>${item.quantity}</strong> ชิ้น • ${item.lens_width_mm}-${item.bridge_mm}-${item.temple_mm}</span>
                </div>
            </div>
        `).join('');

        const lensesHtml = order.items.map(item => {
            const rx = item.prescription;
            const rxBox = rx
                ? `<div style="margin-top:4px; padding:5px 7px; border-radius:6px; background:rgba(37,99,235,0.08); border:1px solid rgba(37,99,235,0.22); font-size:0.72rem; line-height:1.45; color:var(--text-primary);">
                        <strong>Rx (OD/OS):</strong><br>
                        R: SPH ${escapeHtml(rx.sphere_right)} / CYL ${escapeHtml(rx.cylinder_right)} / AX ${escapeHtml(rx.axis_right)}°<br>
                        L: SPH ${escapeHtml(rx.sphere_left)} / CYL ${escapeHtml(rx.cylinder_left)} / AX ${escapeHtml(rx.axis_left)}°<br>
                        <strong>PD:</strong> ${escapeHtml(rx.pd)} mm
                   </div>`
                : '';
            const idxBadge = item.lens_index && item.lens_index !== '1.56'
                ? ` <strong style="color:#2563eb;">(Index ${escapeHtml(item.lens_index)})</strong>`
                : '';
            return `
                <div class="order-lens-item" style="margin-bottom:6px;">
                    <span class="order-lens-tag">
                        <ion-icon name="sparkles-outline" style="color: #3b82f6;"></ion-icon>
                        <span>${escapeHtml(item.lens_type || 'เลนส์ทั่วไป')}${idxBadge}</span>
                    </span>
                    ${rxBox}
                </div>
            `;
        }).join('');

        const couponMeta = order.coupon_code && Number(order.discount_amount) > 0
            ? `<div style="font-size:0.72rem; color:#16a34a; margin-top:3px;">โค้ด ${escapeHtml(order.coupon_code)} (-${Number(order.discount_amount).toLocaleString()}฿)</div>`
            : '';

        tr.innerHTML = `
            <td style="text-align: center; vertical-align: top; white-space: nowrap;">
                <span class="order-id-badge">#${order.id}</span>
                <div class="order-date-text">${order.date}</div>
            </td>
            <td style="vertical-align: top;">
                <div class="order-customer-box">
                    <div class="order-customer-title">
                        <ion-icon name="person-circle-outline" style="font-size: 1.15rem; color: var(--accent); flex-shrink: 0;"></ion-icon>
                        <span>${escapeHtml(order.customer)}</span>
                    </div>
                    ${order.shipping_name ? `
                    <div class="order-meta-info">
                        <div style="margin-bottom: 0.2rem;">
                            <strong style="color: var(--text-primary);">ผู้รับ:</strong> ${escapeHtml(order.shipping_name)}
                            <span style="color: var(--text-secondary); margin-left: 0.35rem;">(${escapeHtml(order.shipping_phone)})</span>
                        </div>
                        <div style="margin-bottom: 0.35rem; color: var(--text-secondary); line-height: 1.4;">
                            <strong style="color: var(--text-primary);">ที่อยู่:</strong> ${escapeHtml(order.shipping_address)}
                        </div>
                        <div style="display: flex; flex-wrap: wrap; align-items: center; gap: 0.4rem; margin-top: 0.35rem;">
                            <span class="order-payment-pill"><span>${paymentIcon}</span> <span>${paymentText}</span></span>
                            ${slipAdminHtml}
                            ${trackingAdminHtml}
                        </div>
                    </div>` : ''}
                </div>
            </td>
            <td style="vertical-align: top;">${glassesHtml}</td>
            <td style="vertical-align: top;">${lensesHtml}</td>
            <td style="text-align: right; vertical-align: top; white-space: nowrap;">
                <div style="font-weight: 700; font-family: var(--font-heading); font-size: 1rem; color: var(--text-primary);">
                    ${parseFloat(order.total).toLocaleString()} ฿
                </div>
                ${couponMeta}
            </td>
            <td style="text-align: center; vertical-align: top; white-space: nowrap;">
                <span class="badge ${badgeClass}">${statusText}</span>
            </td>
            <td style="vertical-align: top;">
                <div class="order-action-btns">
                    ${primaryActionHtml}
                    ${labTicketBtn}
                    ${cancelActionHtml}
                    ${deleteActionHtml}
                </div>
            </td>
        `;
        tr.querySelectorAll('[data-slip-url]').forEach(el => {
            el.addEventListener('click', () => viewOrderSlip(el.getAttribute('data-slip-url')));
        });
        tableBody.appendChild(tr);
    });
}
window.renderFilteredAdminOrders = renderFilteredAdminOrders;

function openTrackingModal(orderId) {
    document.getElementById('tracking-modal-order-id').value = orderId;
    document.getElementById('tracking-modal-order-label').innerText = `#${orderId}`;
    document.getElementById('tracking-modal-input').value = '';
    const modal = document.getElementById('tracking-input-modal');
    if (modal) modal.style.display = 'flex';
    setTimeout(() => document.getElementById('tracking-modal-input')?.focus(), 100);
}
window.openTrackingModal = openTrackingModal;

async function submitTrackingModal(e) {
    e.preventDefault();
    const orderId = parseInt(document.getElementById('tracking-modal-order-id').value, 10);
    const tracking = document.getElementById('tracking-modal-input').value.trim();
    if (!orderId || !tracking) return;
    closeModal('tracking-input-modal');
    await updateOrderStatus(orderId, 'shipped', tracking);
}
window.submitTrackingModal = submitTrackingModal;

function printLabJobTicket(orderId) {
    const order = cachedAdminOrders.find(o => Number(o.id) === Number(orderId));
    if (!order) return;
    const win = window.open('', '_blank', 'width=820,height=920');
    if (!win) return;
    const itemsHtml = order.items.map((item, idx) => {
        const rx = item.prescription;
        return `
            <div style="border:1px solid #cbd5e1; border-radius:10px; padding:14px; margin-bottom:14px;">
                <div style="font-weight:700; font-size:15px; margin-bottom:6px;">รายการที่ ${idx + 1}: ${escapeHtml(item.name)} (x${item.quantity})</div>
                <div style="font-size:13px; color:#334155; margin-bottom:8px;">
                    ขนาดกรอบ: <strong>${item.lens_width_mm}-${item.bridge_mm}-${item.temple_mm} mm</strong> |
                    ชนิดเลนส์: <strong>${escapeHtml(item.lens_type)}</strong> |
                    ดัชนีย่อบาง: <strong>Index ${escapeHtml(item.lens_index || '1.56')}</strong>
                </div>
                ${rx ? `
                    <table style="width:100%; border-collapse:collapse; font-size:13px; text-align:center;">
                        <thead>
                            <tr style="background:#f1f5f9;">
                                <th style="border:1px solid #cbd5e1; padding:6px;">ตา (Eye)</th>
                                <th style="border:1px solid #cbd5e1; padding:6px;">SPH (สั้น/ยาว)</th>
                                <th style="border:1px solid #cbd5e1; padding:6px;">CYL (เอียง)</th>
                                <th style="border:1px solid #cbd5e1; padding:6px;">AXIS (องศา)</th>
                                <th style="border:1px solid #cbd5e1; padding:6px;">PD (mm)</th>
                            </tr>
                        </thead>
                        <tbody>
                            <tr>
                                <td style="border:1px solid #cbd5e1; padding:6px;"><strong>ขวา (OD)</strong></td>
                                <td style="border:1px solid #cbd5e1; padding:6px;">${escapeHtml(rx.sphere_right)}</td>
                                <td style="border:1px solid #cbd5e1; padding:6px;">${escapeHtml(rx.cylinder_right)}</td>
                                <td style="border:1px solid #cbd5e1; padding:6px;">${escapeHtml(rx.axis_right)}°</td>
                                <td rowspan="2" style="border:1px solid #cbd5e1; padding:6px; font-weight:700; font-size:15px;">${escapeHtml(rx.pd)} mm</td>
                            </tr>
                            <tr>
                                <td style="border:1px solid #cbd5e1; padding:6px;"><strong>ซ้าย (OS)</strong></td>
                                <td style="border:1px solid #cbd5e1; padding:6px;">${escapeHtml(rx.sphere_left)}</td>
                                <td style="border:1px solid #cbd5e1; padding:6px;">${escapeHtml(rx.cylinder_left)}</td>
                                <td style="border:1px solid #cbd5e1; padding:6px;">${escapeHtml(rx.axis_left)}°</td>
                            </tr>
                        </tbody>
                    </table>
                ` : '<div style="font-size:12px; color:#64748b;">ไม่ระบุค่าสายตา (เลนส์ไม่มีค่าสายตา / กันแดด)</div>'}
            </div>
        `;
    }).join('');

    win.document.write(`<!DOCTYPE html><html lang="th"><head><meta charset="UTF-8"><title>ใบสั่งตัดเลนส์ #${order.id} - บ้านแว่นตา</title>
        <style>body{font-family:'Prompt','IBM Plex Sans Thai',sans-serif;padding:28px;color:#0f172a;max-width:760px;margin:auto;} .no-print{margin-bottom:16px;} @media print{.no-print{display:none;}}</style></head>
        <body>
            <div class="no-print" style="display:flex; justify-content:flex-end; gap:8px;">
                <button onclick="window.print()" style="padding:8px 16px; background:#2563eb; color:#fff; border:none; border-radius:8px; cursor:pointer; font-weight:700;">🖨️ พิมพ์ใบงานสั่งตัดเลนส์</button>
            </div>
            <div style="display:flex; justify-content:space-between; border-bottom:2px solid #0f172a; padding-bottom:12px; margin-bottom:16px;">
                <div><h2 style="margin:0;">บ้านแว่นตา.store — Optical Lab Job Ticket</h2><div style="font-size:13px; color:#475569;">ใบงานสั่งฝนประกอบเลนส์และตรวจสอบคุณภาพ</div></div>
                <div style="text-align:right;"><strong>Order #${order.id}</strong><br><span style="font-size:13px;">วันที่: ${order.date}</span></div>
            </div>
            <div style="margin-bottom:16px; font-size:13px; line-height:1.6;">
                <strong>ลูกค้า:</strong> ${escapeHtml(order.customer)} | <strong>ผู้รับ:</strong> ${escapeHtml(order.shipping_name || '-')} (${escapeHtml(order.shipping_phone || '-')})<br>
                <strong>ที่อยู่จัดส่ง:</strong> ${escapeHtml(order.shipping_address || '-')}
            </div>
            ${itemsHtml}
            <div style="margin-top:28px; display:flex; justify-content:space-between; font-size:13px;">
                <div>ลงชื่อช่างประกอบเลนส์: ______________________</div>
                <div>ลงชื่อผู้ตรวจ QC: ______________________</div>
            </div>
        </body></html>`);
    win.document.close();
}
window.printLabJobTicket = printLabJobTicket;

function exportOrdersCSV() {
    if (!cachedAdminOrders.length) {
        if (typeof showToast === 'function') showToast('ไม่มีข้อมูลคำสั่งซื้อให้ส่งออก', 'info');
        return;
    }
    const headers = ['OrderID', 'Date', 'Customer', 'Phone', 'Status', 'Payment', 'Coupon', 'Discount', 'Total', 'Tracking', 'Items'];
    const csvRows = [headers.join(',')];
    cachedAdminOrders.forEach(o => {
        const itemsText = o.items.map(i => `${i.name} (${i.lens_type} Index ${i.lens_index}) x${i.quantity}`).join(' | ');
        const cols = [
            o.id, o.date, o.customer, o.shipping_phone || '', o.status, o.payment_method || '',
            o.coupon_code || '', o.discount_amount || 0, o.total, o.tracking_number || '', itemsText
        ].map(v => `"${String(v).replace(/"/g, '""')}"`);
        csvRows.push(cols.join(','));
    });
    const blob = new Blob(['\uFEFF' + csvRows.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `baan-waenta-orders-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
}
window.exportOrdersCSV = exportOrdersCSV;

async function updateOrderStatus(orderId, status, presetTracking = null) {
    try {
        if (status === 'cancelled') {
            const ok = typeof customConfirm === 'function'
                ? await customConfirm('ยืนยันยกเลิกออเดอร์และคืนสต็อกสินค้า?')
                : confirm('ยืนยันยกเลิกออเดอร์และคืนสต็อกสินค้า?');
            if (!ok) return;
        }
        let trackingNumber = presetTracking;
        if (status === 'shipped' && !trackingNumber) {
            openTrackingModal(orderId);
            return;
        }

        const res = await adminApiFetch(`/api/admin/orders/${orderId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ status, tracking_number: trackingNumber || null })
        });
        const data = await res.json();
        if (data.success) {
            if (typeof showToast === 'function') showToast('อัปเดตสถานะออเดอร์สำเร็จ!', 'success');
            fetchOrdersList();
            fetchDashboardMetrics();
        } else {
            alert(data.message || 'ไม่สามารถอัปเดตสถานะออเดอร์ได้');
        }
    } catch (error) {
        console.error('Error updating order:', error);
    }
}

async function deleteOrder(orderId) {
    const ok = typeof customConfirm === 'function'
        ? await customConfirm(`ต้องการลบคำสั่งซื้อ #${orderId} ออกจากระบบอย่างถาวรใช่หรือไม่?`)
        : confirm(`ต้องการลบคำสั่งซื้อ #${orderId} ออกจากระบบอย่างถาวรใช่หรือไม่?`);
    if (!ok) return;
    try {
        const res = await adminApiFetch(`/api/admin/orders/${orderId}`, { method: 'DELETE' });
        const data = await res.json();
        if (data.success) {
            if (typeof showToast === 'function') showToast('ลบคำสั่งซื้อเรียบร้อยแล้ว', 'success');
            fetchOrdersList();
            fetchDashboardMetrics();
        } else {
            alert(data.message || 'ไม่สามารถลบคำสั่งซื้อได้');
        }
    } catch (error) {
        console.error('Error deleting order:', error);
        alert('เกิดข้อผิดพลาดในการเชื่อมต่อเซิร์ฟเวอร์');
    }
}

// 4. Fetch Stock Items (Unified Edit Product Modal — zero prompt())
async function fetchStockProducts() {
    const tableBody = document.getElementById('products-list-table');
    try {
        const res = await adminApiFetch('/api/products');
        const data = await res.json();
        if (data.success) {
            cachedAdminProducts = data.products || [];
            tableBody.innerHTML = '';
            cachedAdminProducts.forEach(p => {
                const tr = document.createElement('tr');
                tr.innerHTML = `
                    <td style="text-align: center; vertical-align: top; white-space: nowrap;">
                        <span class="order-id-badge">#${p.id}</span>
                    </td>
                    <td style="vertical-align: top;">
                        <div style="font-weight: 600; color: var(--text-primary); font-size: 0.9rem;">${escapeHtml(p.name)}</div>
                        <div style="font-size: 0.74rem; color: var(--text-secondary);">ขนาด ${p.lens_width_mm || 50}-${p.bridge_mm || 20}-${p.temple_mm || 145} • ${escapeHtml(p.fit_size || 'Medium')}</div>
                    </td>
                    <td style="vertical-align: top; color: var(--text-secondary);">${escapeHtml(p.brand)}</td>
                    <td style="vertical-align: top; white-space: nowrap;">${p.category === 'Optical' ? 'แว่นสายตา' : 'แว่นกันแดด'}</td>
                    <td style="vertical-align: top; font-family: var(--font-heading); text-align: right; font-weight: 700; white-space: nowrap;">${parseFloat(p.price).toLocaleString()} ฿</td>
                    <td style="vertical-align: top; text-align: center; white-space: nowrap;">
                        <span class="badge ${p.stock <= 5 ? 'badge-cancelled' : 'badge-paid'}" style="font-size: 0.78rem;">${p.stock} ชิ้น</span>
                    </td>
                    <td style="vertical-align: top; text-align: center; white-space: nowrap;">
                        <span style="font-size:0.82rem; font-weight:600;">${Number(p.scale_x || 1).toFixed(2)}x</span>
                    </td>
                    <td style="vertical-align: top; text-align: center; white-space: nowrap;">
                        <div style="display:flex; gap:0.35rem; justify-content:center;">
                            <button class="btn-stock-edit" onclick="openEditProductModal(${p.id})" title="แก้ไขข้อมูลสินค้าทั้งหมด">
                                <ion-icon name="create-outline"></ion-icon> แก้ไข
                            </button>
                            <button class="btn-order-action btn-delete" onclick="deleteProduct(${p.id})" title="ลบสินค้า">
                                <ion-icon name="trash-outline"></ion-icon>
                            </button>
                        </div>
                    </td>
                `;
                tableBody.appendChild(tr);
            });
        }
    } catch (error) {
        console.error('Error fetching stock:', error);
    }
}

function openEditProductModal(productId) {
    const p = cachedAdminProducts.find(item => Number(item.id) === Number(productId));
    if (!p) return;
    document.getElementById('edit-prod-id').value = p.id;
    document.getElementById('edit-prod-id-badge').innerText = `#${p.id}`;
    document.getElementById('edit-prod-name').value = p.name || '';
    document.getElementById('edit-prod-brand').value = p.brand || '';
    document.getElementById('edit-prod-category').value = p.category || 'Optical';
    document.getElementById('edit-prod-shape').value = p.frame_shape || 'Round';
    document.getElementById('edit-prod-price').value = Number(p.price || 0);
    document.getElementById('edit-prod-stock').value = Number(p.stock || 0);
    document.getElementById('edit-prod-lens-width').value = p.lens_width_mm || 50;
    document.getElementById('edit-prod-bridge').value = p.bridge_mm || 20;
    document.getElementById('edit-prod-temple').value = p.temple_mm || 145;
    document.getElementById('edit-prod-weight').value = Number(p.weight_g || 22.0);
    document.getElementById('edit-prod-material').value = p.material || 'Acetate / Metal';
    document.getElementById('edit-prod-fit').value = p.fit_size || 'Medium';
    document.getElementById('edit-prod-scale').value = Number(p.scale_x || 1.0);
    document.getElementById('edit-prod-offset-y').value = Number(p.offset_y || 0.0);
    const modal = document.getElementById('edit-product-modal');
    if (modal) modal.style.display = 'flex';
}
window.openEditProductModal = openEditProductModal;

async function submitEditProductModal(e) {
    e.preventDefault();
    const id = parseInt(document.getElementById('edit-prod-id').value, 10);
    const payload = {
        name: document.getElementById('edit-prod-name').value.trim(),
        brand: document.getElementById('edit-prod-brand').value.trim(),
        category: document.getElementById('edit-prod-category').value,
        frame_shape: document.getElementById('edit-prod-shape').value,
        price: parseFloat(document.getElementById('edit-prod-price').value),
        stock: parseInt(document.getElementById('edit-prod-stock').value, 10),
        lens_width_mm: parseInt(document.getElementById('edit-prod-lens-width').value, 10),
        bridge_mm: parseInt(document.getElementById('edit-prod-bridge').value, 10),
        temple_mm: parseInt(document.getElementById('edit-prod-temple').value, 10),
        weight_g: parseFloat(document.getElementById('edit-prod-weight').value),
        material: document.getElementById('edit-prod-material').value.trim(),
        fit_size: document.getElementById('edit-prod-fit').value,
        scale_x: parseFloat(document.getElementById('edit-prod-scale').value),
        offset_y: parseFloat(document.getElementById('edit-prod-offset-y').value)
    };
    try {
        const res = await adminApiFetch(`/api/products/${id}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        const data = await res.json();
        if (data.success) {
            closeModal('edit-product-modal');
            if (typeof showToast === 'function') showToast('บันทึกการแก้ไขสินค้าสำเร็จ!', 'success');
            fetchStockProducts();
            fetchDashboardMetrics();
        } else {
            alert(data.message || 'ไม่สามารถแก้ไขสินค้าได้');
        }
    } catch (_) {
        alert('เกิดข้อผิดพลาดในการเชื่อมต่อเซิร์ฟเวอร์');
    }
}
window.submitEditProductModal = submitEditProductModal;

// 4.5 Coupons Management
async function fetchCouponsList() {
    const tbody = document.getElementById('coupons-list-table');
    if (!tbody) return;
    try {
        const res = await adminApiFetch('/api/admin/coupons');
        const data = await res.json();
        if (!data.success) return;
        const list = data.coupons || [];
        if (list.length === 0) {
            tbody.innerHTML = '<tr><td colspan="6" style="text-align:center; padding:1.5rem; color:var(--text-secondary);">ยังไม่มีโค้ดส่วนลดในระบบ</td></tr>';
            return;
        }
        tbody.innerHTML = list.map(c => `
            <tr>
                <td><strong style="font-family:monospace; font-size:0.95rem; color:var(--accent);">${escapeHtml(c.code)}</strong></td>
                <td>${c.discount_type === 'percent' ? `ลด ${Number(c.discount_value)}%` : `ลด ${Number(c.discount_value).toLocaleString()} ฿`}</td>
                <td>${Number(c.min_order_amount || 0).toLocaleString()} ฿</td>
                <td>${c.used_count}${c.max_uses ? ` / ${c.max_uses}` : ' / ไม่จำกัด'}</td>
                <td><span class="badge ${c.is_active ? 'badge-paid' : 'badge-cancelled'}">${c.is_active ? 'เปิดใช้งาน' : 'ปิดอยู่'}</span></td>
                <td style="text-align:center; white-space:nowrap;">
                    <button class="btn-stock-edit" onclick="toggleAdminCoupon(${c.id}, ${c.is_active ? 0 : 1})">${c.is_active ? 'ปิด' : 'เปิด'}</button>
                    <button class="btn-order-action btn-delete" style="display:inline-flex; margin-left:4px;" onclick="deleteAdminCoupon(${c.id})"><ion-icon name="trash-outline"></ion-icon></button>
                </td>
            </tr>
        `).join('');
    } catch (_) {}
}

async function createAdminCoupon(e) {
    e.preventDefault();
    const payload = {
        code: document.getElementById('coupon-code').value.trim().toUpperCase(),
        discount_type: document.getElementById('coupon-type').value,
        discount_value: parseFloat(document.getElementById('coupon-value').value),
        min_order_amount: parseFloat(document.getElementById('coupon-min').value) || 0,
        max_uses: document.getElementById('coupon-max-uses').value ? parseInt(document.getElementById('coupon-max-uses').value, 10) : null
    };
    try {
        const res = await adminApiFetch('/api/admin/coupons', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        const data = await res.json();
        if (data.success) {
            document.getElementById('create-coupon-form').reset();
            if (typeof showToast === 'function') showToast(data.message || 'สร้างโค้ดส่วนลดสำเร็จ', 'success');
            fetchCouponsList();
        } else {
            alert(data.message || 'สร้างโค้ดส่วนลดไม่สำเร็จ');
        }
    } catch (_) {
        alert('ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ได้');
    }
}
window.createAdminCoupon = createAdminCoupon;

async function toggleAdminCoupon(id, nextState) {
    try {
        const res = await adminApiFetch(`/api/admin/coupons/${id}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ is_active: Boolean(nextState) })
        });
        const data = await res.json();
        if (data.success) fetchCouponsList();
    } catch (_) {}
}
window.toggleAdminCoupon = toggleAdminCoupon;

async function deleteAdminCoupon(id) {
    const ok = typeof customConfirm === 'function' ? await customConfirm('ยืนยันลบโค้ดส่วนลดนี้?') : confirm('ยืนยันลบโค้ดส่วนลดนี้?');
    if (!ok) return;
    try {
        const res = await adminApiFetch(`/api/admin/coupons/${id}`, { method: 'DELETE' });
        const data = await res.json();
        if (data.success) fetchCouponsList();
    } catch (_) {}
}
window.deleteAdminCoupon = deleteAdminCoupon;

async function editProductStock(productId, currentStock, productName) {
    openEditProductModal(productId);
    return;
    const newStockStr = prompt(`แก้ไขจำนวนคงเหลือในสต็อกของ "${productName}" (รหัส #${productId}):`, currentStock);
    if (newStockStr === null) return;
    const stockVal = parseInt(newStockStr.trim(), 10);
    if (isNaN(stockVal) || stockVal < 0) {
        alert('กรุณากรอกจำนวนสต็อกเป็นตัวเลขจำนวนเต็มตั้งแต่ 0 ขึ้นไป');
        return;
    }
    if (stockVal === currentStock) return;

    try {
        const res = await adminApiFetch(`/api/products/${productId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ stock: stockVal })
        });
        const data = await res.json();
        if (data.success) {
            alert(`อัปเดตสต็อกแว่นตา "${productName}" เป็น ${stockVal} ชิ้น เรียบร้อยแล้ว!`);
            fetchStockProducts();
            fetchDashboardMetrics();
        } else {
            alert(data.message || 'ไม่สามารถแก้ไขสต็อกสินค้าได้');
        }
    } catch (error) {
        console.error('Error editing product stock:', error);
        alert('เกิดข้อผิดพลาดในการเชื่อมต่อเซิร์ฟเวอร์');
    }
}
window.editProductStock = editProductStock;

// Helper to update upload progress modal (0 - 100%)
function setProductUploadProgress(percent, desc, state = 'uploading') {
    const modal = document.getElementById('product-upload-progress-modal');
    const fill = document.getElementById('upload-progress-fill');
    const percentEl = document.getElementById('upload-progress-percent');
    const descEl = document.getElementById('upload-progress-desc');
    const titleEl = document.getElementById('upload-progress-title');
    const iconEl = document.getElementById('upload-progress-icon');
    const iconWrap = document.getElementById('upload-progress-icon-wrap');
    const actions = document.getElementById('upload-progress-actions');

    if (modal && modal.style.display !== 'flex') {
        modal.style.display = 'flex';
    }

    const safePercent = Math.min(100, Math.max(0, Math.round(percent)));
    if (fill) fill.style.width = `${safePercent}%`;
    if (percentEl) percentEl.textContent = `${safePercent}%`;
    if (descEl) descEl.innerHTML = desc;

    if (state === 'success') {
        if (titleEl) titleEl.textContent = 'เพิ่มสินค้าสำเร็จเรียบร้อย!';
        if (iconEl) iconEl.setAttribute('name', 'checkmark-circle-outline');
        if (iconWrap) {
            iconWrap.style.background = 'rgba(16, 185, 129, 0.15)';
            iconWrap.style.color = '#10b981';
        }
        if (fill) fill.style.background = 'linear-gradient(90deg, #10b981, #34d399)';
        if (actions) actions.style.display = 'flex';
    } else if (state === 'error') {
        if (titleEl) titleEl.textContent = 'เกิดข้อผิดพลาดในการเพิ่มสินค้า';
        if (iconEl) iconEl.setAttribute('name', 'alert-circle-outline');
        if (iconWrap) {
            iconWrap.style.background = 'rgba(239, 68, 68, 0.15)';
            iconWrap.style.color = '#ef4444';
        }
        if (fill) fill.style.background = '#ef4444';
        if (actions) actions.style.display = 'flex';
    } else {
        if (titleEl) titleEl.textContent = 'กำลังเพิ่มสินค้าเข้าสู่ระบบ';
        if (iconEl) iconEl.setAttribute('name', 'cloud-upload-outline');
        if (iconWrap) {
            iconWrap.style.background = 'rgba(99, 102, 241, 0.12)';
            iconWrap.style.color = 'var(--accent)';
        }
        if (fill) fill.style.background = 'linear-gradient(90deg, #6366f1, #38bdf8)';
        if (actions) actions.style.display = 'none';
    }
}
window.setProductUploadProgress = setProductUploadProgress;

// 5. Add New Product with 1-100% Real-Time Progress Notification
async function addNewProduct(e) {
    e.preventDefault();
    const form = e.target;
    const submitBtn = form.querySelector('button[type="submit"]');

    const name = document.getElementById('prod-name').value.trim();
    const brand = document.getElementById('prod-brand').value.trim();
    const category = document.getElementById('prod-category').value;
    const frame_shape = document.getElementById('prod-shape').value;
    const price = parseFloat(document.getElementById('prod-price').value);
    const stock = parseInt(document.getElementById('prod-stock').value, 10);

    const imgInput1 = document.getElementById('prod-image-1');
    if (!imgInput1 || imgInput1.files.length === 0) {
        alert('กรุณาเลือกรูปภาพปกของแว่นตา (ช่องที่ 1) ก่อนบันทึกครับ');
        return;
    }

    // Collect all files to measure total reading progress
    const modelFileInput = document.getElementById('prod-model-3d');
    const imageInputs = [];
    for (let i = 1; i <= 5; i++) {
        const inp = document.getElementById(`prod-image-${i}`);
        if (inp && inp.files.length > 0) imageInputs.push({ index: i, file: inp.files[0] });
    }

    const hasModel = modelFileInput && modelFileInput.files.length > 0;
    const totalFilesToRead = imageInputs.length + (hasModel ? 1 : 0);
    let filesReadSoFar = 0;

    // Helper to read file as Data URL with incremental progress
    const readFileAsDataUrl = (file, label) => new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = (event) => {
            filesReadSoFar++;
            const pct = Math.round((filesReadSoFar / totalFilesToRead) * 20); // 0% -> 20%
            setProductUploadProgress(pct, `กำลังแปลงไฟล์: ${label} (${filesReadSoFar}/${totalFilesToRead})...`);
            resolve(event.target.result);
        };
        reader.onerror = (err) => reject(err);
        reader.readAsDataURL(file);
    });

    // Start Progress Notification
    setProductUploadProgress(3, 'กำลังเริ่มเตรียมไฟล์รูปภาพและโมเดล 3D...');
    if (submitBtn) submitBtn.disabled = true;

    // 1. Process 3D Model if provided (.glb only)
    let model3dBase64 = null;
    if (hasModel) {
        const file = modelFileInput.files[0];
        if (!file.name.toLowerCase().endsWith('.glb')) {
            if (submitBtn) submitBtn.disabled = false;
            setProductUploadProgress(0, 'กรุณาเลือกเฉพาะไฟล์โมเดล .glb เท่านั้นครับ', 'error');
            return;
        }
        try {
            model3dBase64 = await readFileAsDataUrl(file, 'โมเดล 3D (.glb)');
        } catch (err) {
            if (submitBtn) submitBtn.disabled = false;
            setProductUploadProgress(0, 'ไม่สามารถอ่านไฟล์โมเดล 3D ได้: ' + err.message, 'error');
            return;
        }
    }

    // 2. Process all image inputs (.png only)
    const galleryBase64 = [];
    for (const item of imageInputs) {
        const file = item.file;
        if (!file.name.toLowerCase().endsWith('.png') && file.type !== 'image/png') {
            if (submitBtn) submitBtn.disabled = false;
            setProductUploadProgress(0, `ช่องที่ ${item.index}: กรุณาอัปโหลดเฉพาะไฟล์ .png เท่านั้น`, 'error');
            return;
        }
        try {
            const dataUrl = await readFileAsDataUrl(file, `รูปภาพมุมที่ ${item.index}`);
            galleryBase64.push(dataUrl);
        } catch (err) {
            if (submitBtn) submitBtn.disabled = false;
            setProductUploadProgress(0, `อ่านไฟล์รูปช่องที่ ${item.index} ไม่สำเร็จ: ` + err.message, 'error');
            return;
        }
    }

    if (galleryBase64.length === 0) {
        if (submitBtn) submitBtn.disabled = false;
        setProductUploadProgress(0, 'กรุณาอัปโหลดรูปภาพปกแว่นตา (ช่องที่ 1)', 'error');
        return;
    }

    setProductUploadProgress(22, 'จัดเตรียมข้อมูลเสร็จแล้ว กำลังเชื่อมต่อเซิร์ฟเวอร์...');

    const scaleX = parseFloat(document.getElementById('prod-model-scale')?.value) || 1.0;
    const offsetY = parseFloat(document.getElementById('prod-model-offset-y')?.value) || 0.0;
    const lens_width_mm = parseInt(document.getElementById('prod-lens-width')?.value, 10) || 50;
    const bridge_mm = parseInt(document.getElementById('prod-bridge')?.value, 10) || 20;
    const temple_mm = parseInt(document.getElementById('prod-temple')?.value, 10) || 145;
    const weight_g = parseFloat(document.getElementById('prod-weight')?.value) || 22.0;
    const material = document.getElementById('prod-material')?.value.trim() || 'Acetate / Metal';
    const fit_size = document.getElementById('prod-fit')?.value || 'Medium';

    const payload = {
        name,
        brand,
        category,
        frame_shape,
        price,
        stock,
        lens_width_mm,
        bridge_mm,
        temple_mm,
        weight_g,
        material,
        fit_size,
        image_url: galleryBase64[0],
        tryon_image_url: galleryBase64[0],
        gallery_images: galleryBase64,
        model_3d: model3dBase64,
        scale_x: scaleX,
        offset_y: offsetY
    };

    const payloadJson = JSON.stringify(payload);
    const totalBytes = payloadJson.length;
    const totalMb = (totalBytes / (1024 * 1024)).toFixed(1);

    // 3. Upload via XMLHttpRequest to get real-time upload progress (22% -> 88%)
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/products');
    xhr.setRequestHeader('Content-Type', 'application/json');
    if (csrfToken) xhr.setRequestHeader('X-CSRF-Token', csrfToken);

    xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) {
            const uploadPart = (event.loaded / event.total) * 65; // 65% of overall progress
            const currentPct = Math.round(22 + uploadPart);
            const loadedMb = (event.loaded / (1024 * 1024)).toFixed(1);
            setProductUploadProgress(currentPct, `กำลังอัปโหลดข้อมูลเข้าเซิร์ฟเวอร์ (${loadedMb} MB / ${totalMb} MB)...`);
        }
    };

    let tickTimer = null;
    xhr.upload.onload = () => {
        // Upload finished, server is now storing files into MySQL
        setProductUploadProgress(88, 'เซิร์ฟเวอร์ได้รับข้อมูลแล้ว กำลังประมวลผล...');
        
        let fakeCurrent = 88;
        tickTimer = setInterval(() => {
            if (fakeCurrent < 97) {
                fakeCurrent += 1;
                setProductUploadProgress(fakeCurrent, 'กำลังบันทึกเนื้อไฟล์รูปภาพและโมเดล 3D ลงฐานข้อมูล MySQL ถาวร...');
            }
        }, 500);
    };

    xhr.onload = () => {
        if (tickTimer) clearInterval(tickTimer);
        if (submitBtn) submitBtn.disabled = false;

        let data = {};
        try {
            data = JSON.parse(xhr.responseText);
        } catch (_) {
            data = { success: false, message: 'เซิร์ฟเวอร์ตอบกลับไม่ถูกต้อง' };
        }

        if (xhr.status >= 200 && xhr.status < 300 && data.success) {
            setProductUploadProgress(100, `เพิ่มสินค้า <b>"${escapeHtml(name)}"</b> และบันทึกรูป+โมเดล 3D ลงฐานข้อมูลถาวรสำเร็จแล้ว!`, 'success');
            form.reset();
            fetchStockProducts();
            fetchDashboardMetrics();
            if (typeof showToast === 'function') showToast('เพิ่มสินค้าและโมเดล 3D สำเร็จ!', 'success');
        } else {
            setProductUploadProgress(100, data.message || 'ไม่สามารถเพิ่มสินค้าได้', 'error');
        }
    };

    xhr.onerror = () => {
        if (tickTimer) clearInterval(tickTimer);
        if (submitBtn) submitBtn.disabled = false;
        setProductUploadProgress(100, 'เกิดข้อผิดพลาดในการเชื่อมต่อเครือข่าย', 'error');
    };

    xhr.send(payloadJson);
}

// 6. Delete Product
async function deleteProduct(id) {
    if (!confirm('ยืนยันที่จะลบกรอบแว่นตานี้ออกจากระบบขายจริง?')) return;
    
    try {
        const res = await adminApiFetch(`/api/products/${id}`, {
            method: 'DELETE'
        });
        const data = await res.json();
        if (data.success) {
            alert('ลบแว่นตาออกจากระบบคลังเรียบร้อย');
            fetchStockProducts();
            fetchDashboardMetrics();
        }
    } catch (error) {
        console.error('Error deleting product:', error);
    }
}

// Logout
async function handleLogout() {
    try {
        await adminApiFetch('/api/auth/logout', { method: 'POST' });
    } finally {
        adminUser = null;
        csrfToken = null;
        alert('ออกจากระบบแอดมินแล้ว');
        window.location.href = '/';
    }
}

// 7. Fetch and Render Reviews for Management
async function fetchReviewsList() {
    const tableBody = document.getElementById('reviews-list-table');
    if (!tableBody) return;
    
    try {
        const res = await adminApiFetch('/api/reviews');
        const data = await res.json();
        
        if (data.success) {
            tableBody.innerHTML = '';
            
            if (!data.reviews || data.reviews.length === 0) {
                tableBody.innerHTML = `<tr><td colspan="7" style="text-align: center; color: var(--text-secondary); padding: 3rem;">ยังไม่มีความคิดเห็นของลูกค้าในระบบ</td></tr>`;
                return;
            }
            
            data.reviews.forEach(rev => {
                const row = document.createElement('tr');
                
                // Construct stars text
                let stars = '';
                for (let i = 0; i < rev.rating; i++) stars += '⭐';

                const avatarSrc = rev.avatar_url && (
                    rev.avatar_url.startsWith('data:image/') ||
                    rev.avatar_url.startsWith('/api/') ||
                    rev.avatar_url.startsWith('/uploads/') ||
                    rev.avatar_url.startsWith('/assets/') ||
                    rev.avatar_url.startsWith('https://')
                )
                    ? rev.avatar_url
                    : '/assets/logo-192.png';

                const dateObj = new Date(rev.created_at);
                const dateStr = dateObj.toLocaleDateString('th-TH', { year: 'numeric', month: 'short', day: 'numeric' });
                const timeStr = dateObj.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }) + ' น.';
                
                row.innerHTML = `
                    <td style="text-align: center; vertical-align: top; white-space: nowrap;">
                        <span class="order-id-badge">#REV-${rev.id}</span>
                    </td>
                    <td style="vertical-align: top; white-space: nowrap;">
                        <div class="review-user-box">
                            <img src="${escapeHtml(avatarSrc)}" alt="${escapeHtml(rev.user_name)}" class="review-user-avatar" onerror="this.src='/assets/logo-192.png'">
                            <span class="review-user-name">${escapeHtml(rev.user_name)}</span>
                        </div>
                    </td>
                    <td style="vertical-align: top;">
                        <div style="font-weight: 600; font-size: 0.86rem; color: var(--text-primary); line-height: 1.35; word-break: keep-all;">
                            ${escapeHtml(rev.product_name || 'แว่นตาทั่วไป')}
                        </div>
                    </td>
                    <td style="text-align: center; vertical-align: top; white-space: nowrap;">
                        <span class="review-stars-badge">
                            <span style="letter-spacing: -1px;">${stars}</span>
                            <span style="color: var(--text-secondary); font-size: 0.72rem; margin-left: 0.2rem;">(${rev.rating}/5)</span>
                        </span>
                    </td>
                    <td style="vertical-align: top;">
                        <div class="review-comment-box">
                            <ion-icon name="chatbubble-ellipses-outline"></ion-icon>
                            <div class="review-comment-content">${escapeHtml(rev.comment || 'ไม่มีข้อความ')}</div>
                        </div>
                    </td>
                    <td style="text-align: center; vertical-align: top; white-space: nowrap;">
                        <div style="font-size: 0.82rem; font-weight: 500; color: var(--text-primary);">${dateStr}</div>
                        <div style="font-size: 0.72rem; color: var(--text-secondary); margin-top: 0.15rem;">${timeStr}</div>
                    </td>
                    <td style="text-align: center; vertical-align: top; white-space: nowrap;">
                        <button class="btn-order-action btn-delete" onclick="deleteReview(${rev.id})" title="ลบความคิดเห็นนี้">
                            <ion-icon name="trash-outline"></ion-icon> ลบความคิดเห็น
                        </button>
                    </td>
                `;
                tableBody.appendChild(row);
            });
        }
    } catch (error) {
        console.error('Error fetching reviews:', error);
        tableBody.innerHTML = `<tr><td colspan="7" style="text-align: center; color: red; padding: 2rem;">เกิดข้อผิดพลาดในการโหลดข้อมูลรีวิว</td></tr>`;
    }
}

// 8. Delete Customer Review
async function deleteReview(id) {
    if (!confirm('คุณแน่ใจหรือไม่ที่จะลบรีวิวนี้อย่างถาวร? การลบนี้เพื่อป้องกันข้อมูลเท็จ')) return;
    
    try {
        const res = await adminApiFetch(`/api/reviews/${id}`, {
            method: 'DELETE'
        });
        const data = await res.json();
        if (data.success) {
            alert('ลบความคิดเห็นของลูกค้าเรียบร้อยแล้ว');
            fetchReviewsList();
        } else {
            alert(data.error || 'เกิดข้อผิดพลาดในการลบความคิดเห็น');
        }
    } catch (error) {
        console.error('Error deleting review:', error);
        alert('ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ได้');
    }
}

let adminSavedScrollY = 0;
let isAdminScrollLocked = false;

function lockModalScroll() {
    if (isAdminScrollLocked) return;
    adminSavedScrollY = window.pageYOffset || document.documentElement.scrollTop || document.body.scrollTop || 0;
    document.documentElement.classList.add('modal-locked');
    document.body.classList.add('modal-locked');
    document.body.style.top = `-${adminSavedScrollY}px`;
    document.body.style.position = 'fixed';
    document.body.style.width = '100%';
    document.body.style.left = '0';
    document.body.style.right = '0';
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';
    isAdminScrollLocked = true;
}

function unlockModalScroll() {
    const anyModalOpen = Array.from(document.querySelectorAll('.modal')).some(m => {
        return m.style.display && m.style.display !== 'none';
    });
    if (anyModalOpen || !isAdminScrollLocked) return;

    document.documentElement.classList.remove('modal-locked');
    document.body.classList.remove('modal-locked');
    document.body.style.position = '';
    document.body.style.top = '';
    document.body.style.width = '';
    document.body.style.left = '';
    document.body.style.right = '';
    document.body.style.overflow = '';
    document.documentElement.style.overflow = '';
    isAdminScrollLocked = false;
    window.scrollTo(0, adminSavedScrollY);
}

function viewOrderSlip(slipUrl) {
    const modal = document.getElementById('view-slip-modal');
    if (!modal) return;
    const img = document.getElementById('view-slip-modal-img');
    const dl = document.getElementById('view-slip-modal-download');
    if (img) img.src = slipUrl;
    if (dl) dl.href = slipUrl;
    modal.style.display = 'flex';
    lockModalScroll();
}
window.viewOrderSlip = viewOrderSlip;

function closeModal(modalId) {
    const modal = document.getElementById(modalId);
    if (modal) modal.style.display = 'none';
    unlockModalScroll();
}
window.closeModal = closeModal;

// Close modal when clicking outside
window.addEventListener('click', function(event) {
    const modals = document.querySelectorAll('.modal');
    modals.forEach(modal => {
        if (event.target === modal) {
            modal.style.display = 'none';
            unlockModalScroll();
        }
    });
});


function initAdminCustomSelects() {
    document.querySelectorAll('select.catalog-select').forEach(select => {
        if (select.dataset.bwEnhanced === '1') return;
        select.dataset.bwEnhanced = '1';

        const wrap = document.createElement('div');
        wrap.className = 'bw-select-wrap';
        select.parentNode.insertBefore(wrap, select);
        wrap.appendChild(select);
        select.classList.add('bw-select-native');

        const trigger = document.createElement('button');
        trigger.type = 'button';
        trigger.className = 'bw-select-trigger';
        const labelSpan = document.createElement('span');
        const chevron = document.createElement('span');
        chevron.className = 'bw-select-chevron';
        chevron.innerHTML = '<ion-icon name="chevron-down-outline"></ion-icon>';
        trigger.appendChild(labelSpan);
        trigger.appendChild(chevron);

        const menu = document.createElement('div');
        menu.className = 'bw-select-menu';

        const sync = () => {
            const opt = select.options[select.selectedIndex];
            labelSpan.innerText = opt ? opt.text : '';
            menu.innerHTML = '';
            Array.from(select.options).forEach((o, idx) => {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = `bw-select-option ${idx === select.selectedIndex ? 'selected' : ''}`;
                btn.innerHTML = `<span>${escapeHtml(o.text)}</span><ion-icon name="checkmark-outline" class="bw-select-check"></ion-icon>`;
                btn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    select.selectedIndex = idx;
                    select.dispatchEvent(new Event('change', { bubbles: true }));
                    sync();
                    wrap.classList.remove('open');
                });
                menu.appendChild(btn);
            });
        };
        sync();

        trigger.addEventListener('click', (e) => {
            e.stopPropagation();
            const isOpen = wrap.classList.contains('open');
            document.querySelectorAll('.bw-select-wrap.open').forEach(w => w.classList.remove('open'));
            if (!isOpen) wrap.classList.add('open');
        });
        wrap.appendChild(trigger);
        wrap.appendChild(menu);
    });
    document.addEventListener('click', () => {
        document.querySelectorAll('.bw-select-wrap.open').forEach(w => w.classList.remove('open'));
    });
}
