// Global State (Cart, Wishlist & Compare persisted in localStorage across all pages)
const CART_STORAGE_KEY = 'baan_waenta_cart';
const WISHLIST_STORAGE_KEY = 'baan_waenta_wishlist';
const COMPARE_STORAGE_KEY = 'baan_waenta_compare';

function loadJsonStorage(key, fallback) {
    try {
        const raw = localStorage.getItem(key);
        if (!raw) return fallback;
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : fallback;
    } catch (_) {
        return fallback;
    }
}

let allProducts = [];
let cart = loadJsonStorage(CART_STORAGE_KEY, []);
let compareList = loadJsonStorage(COMPARE_STORAGE_KEY, []);
let appliedCoupon = null; // { code, discount_amount, discount_type, discount_value }
let currentUser = null;
let csrfToken = null;
let activeLensProduct = null;
let uploadedSlipBase64 = null;

function saveCartToStorage() {
    try {
        localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(cart));
    } catch (_) {}
}

function getWishlistIds() {
    return loadJsonStorage(WISHLIST_STORAGE_KEY, []).map(id => Number(id)).filter(Boolean);
}

function saveWishlistIds(ids) {
    const unique = [...new Set(ids.map(id => Number(id)).filter(Boolean))];
    try {
        localStorage.setItem(WISHLIST_STORAGE_KEY, JSON.stringify(unique));
    } catch (_) {}
    if (typeof wishlist !== 'undefined' && Array.isArray(wishlist)) {
        wishlist.length = 0;
        wishlist.push(...unique);
    }
    updateWishlistBadge();
}

function updateWishlistBadge() {
    const ids = getWishlistIds();
    document.querySelectorAll('#wishlist-count, .wishlist-count-badge').forEach(el => {
        el.innerText = ids.length;
    });
}

// Configuration: ใส่เบอร์มือถือ หรือเลขบัตรประชาชนที่ผูกพร้อมเพย์จริงของร้านที่นี่เพื่อรับโอน
const MERCHANT_PROMPTPAY_ID = '0989687435'; 

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>'"]/g, character => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
    })[character]);
}

function syncNavbarHeightOffset() {
    const navbar = document.querySelector('.navbar');
    if (!navbar) return;
    const applyHeight = () => {
        const h = Math.ceil(navbar.getBoundingClientRect().height);
        if (h > 0) {
            document.documentElement.style.setProperty('--navbar-height', `${h}px`);
        }
    };
    applyHeight();
    if (typeof ResizeObserver !== 'undefined') {
        const ro = new ResizeObserver(applyHeight);
        ro.observe(navbar);
    } else {
        window.addEventListener('resize', applyHeight);
    }
}
window.syncNavbarHeightOffset = syncNavbarHeightOffset;

// Initialize on Page Load
document.addEventListener('DOMContentLoaded', () => {
    initTheme();
    syncNavbarHeightOffset();
    initCustomSelects();
    updateCartUI();
    updateWishlistBadge();
    checkLoginStatus().finally(() => {
        if (typeof syncNavbarHeightOffset === 'function') {
            const navbar = document.querySelector('.navbar');
            if (navbar) {
                const h = Math.ceil(navbar.getBoundingClientRect().height);
                if (h > 0) document.documentElement.style.setProperty('--navbar-height', `${h}px`);
            }
        }
    });
    if (document.getElementById('products-list') || document.getElementById('review-product')) {
        fetchProducts();
    }
    initSlideshow();
    initScrollEffects();
    initPasswordStrengthListener();
    
    // Load reviews on home page
    if (document.getElementById('reviews-list-grid')) {
        loadAndRenderReviews();
    }
});

async function apiFetch(url, options = {}) {
    const method = (options.method || 'GET').toUpperCase();
    const headers = new Headers(options.headers || {});
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && csrfToken) {
        headers.set('X-CSRF-Token', csrfToken);
    }
    const response = await fetch(url, { ...options, headers, credentials: 'same-origin' });
    if (response.status === 401) {
        currentUser = null;
        csrfToken = null;
    }
    return response;
}

// 1. Check the signed-in user from the server-side session.
async function checkLoginStatus() {
    try {
        const response = await apiFetch('/api/auth/me');
        if (response.ok) {
            const data = await response.json();
            currentUser = data.user;
            csrfToken = data.csrfToken;
        } else {
            currentUser = null;
            csrfToken = null;
        }
    } catch (_) {
        currentUser = null;
        csrfToken = null;
    }

    const authStatusDiv = document.getElementById('auth-status');
    const adminNav = document.getElementById('admin-nav');
    const mobileAdminNav = document.getElementById('mobile-admin-nav');
    const ordersHistoryBtn = document.getElementById('orders-history-btn');
    const reviewAuthPrompt = document.getElementById('review-auth-prompt');
    const reviewForm = document.getElementById('review-form');

    if (currentUser) {
        // Update Nav UI
        authStatusDiv.innerHTML = `
            <div class="user-nav-profile" onclick="openUserProfileModal()" style="margin-left: 0.5rem; padding: 0.3rem 0.7rem;">
                <div style="width: 32px; height: 32px; border-radius: 50%; background-color: var(--text-primary); color: var(--bg-primary); display: flex; align-items: center; justify-content: center; font-size: 0.95rem; font-weight: 700; border: 1px solid var(--border-color); overflow: hidden; flex-shrink: 0;">
                    ${currentUser.avatar_url 
                        ? `<img src="${escapeHtml(currentUser.avatar_url)}" style="width: 100%; height: 100%; object-fit: cover;" referrerpolicy="no-referrer">`
                        : `<ion-icon name="person-outline" style="font-size: 1.1rem; color: var(--bg-primary);"></ion-icon>`
                    }
                </div>
                <span style="font-size: 0.9rem; font-weight: 600; color: var(--text-primary);">
                    ${escapeHtml(currentUser.name)}
                </span>
            </div>
        `;

        if (ordersHistoryBtn) {
            ordersHistoryBtn.style.display = 'inline-flex';
        }

        // Show Admin Nav if user is admin
        if (currentUser.role === 'admin') {
            if (adminNav) adminNav.style.display = 'block';
            if (mobileAdminNav) {
                mobileAdminNav.style.display = 'inline-flex';
                mobileAdminNav.classList.add('is-admin-visible');
            }
        } else {
            if (adminNav) adminNav.style.display = 'none';
            if (mobileAdminNav) {
                mobileAdminNav.style.display = 'none';
                mobileAdminNav.classList.remove('is-admin-visible');
            }
        }

        // Toggle review submission UI
        if (reviewAuthPrompt && reviewForm) {
            reviewAuthPrompt.style.display = 'none';
            reviewForm.style.display = 'flex';
        }
    } else {
        currentUser = null;
        if (adminNav) adminNav.style.display = 'none';
        if (mobileAdminNav) {
            mobileAdminNav.style.display = 'none';
            mobileAdminNav.classList.remove('is-admin-visible');
        }
        if (ordersHistoryBtn) ordersHistoryBtn.style.display = 'none';
        if (authStatusDiv) authStatusDiv.innerHTML = `<a href="/login.html" class="btn btn-primary" style="text-decoration: none; display: inline-flex; align-items: center; gap: 0.3rem;"><ion-icon name="log-in-outline"></ion-icon> เข้าสู่ระบบ</a>`;

        // Toggle review submission UI
        if (reviewAuthPrompt && reviewForm) {
            reviewAuthPrompt.style.display = 'block';
            reviewForm.style.display = 'none';
        }
    }
}

const CATALOG_CACHE_KEY = 'baan_waenta_catalog_cache_v1';
const CATALOG_CACHE_MAX_AGE_MS = 5 * 60 * 1000;

function normalizeCatalogProducts(rawList) {
    return (rawList || []).map(p => {
        const copy = { ...p };
        if (copy.name && (copy.name.includes('Prada') || copy.brand === 'Prada' || copy.id === 23)) {
            copy.image_url = '/assets/prada_front.jpg';
            copy.tryon_image_url = '/assets/prada_front.jpg';
        }
        return copy;
    });
}

function readCachedCatalog() {
    try {
        const raw = sessionStorage.getItem(CATALOG_CACHE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || !Array.isArray(parsed.products) || Date.now() - Number(parsed.ts || 0) > CATALOG_CACHE_MAX_AGE_MS) {
            return null;
        }
        return parsed.products;
    } catch (_) {
        return null;
    }
}

function writeCachedCatalog(products) {
    try {
        sessionStorage.setItem(CATALOG_CACHE_KEY, JSON.stringify({ ts: Date.now(), products }));
    } catch (_) {}
}

async function getSharedProductsCatalog(forceRefresh = false) {
    if (!forceRefresh && window.__bwProductsPromise) {
        return window.__bwProductsPromise;
    }
    window.__bwProductsPromise = (async () => {
        try {
            let response;
            try {
                response = await apiFetch('/api/products');
            } catch (firstErr) {
                // Retry once after 1.2s in case Render free instance is finishing cold wake-up
                await new Promise(resolve => setTimeout(resolve, 1200));
                response = await apiFetch('/api/products');
            }
            const data = await response.json();
            if (data && data.success && Array.isArray(data.products)) {
                const normalized = normalizeCatalogProducts(data.products);
                writeCachedCatalog(normalized);
                return { success: true, products: normalized };
            }
            return { success: false, error: data?.message || data?.error || 'Load failed' };
        } finally {
            window.__bwProductsPromise = null;
        }
    })();
    return window.__bwProductsPromise;
}
window.getSharedProductsCatalog = getSharedProductsCatalog;
window.readCachedCatalog = readCachedCatalog;

// 2. Fetch and Render Products (Stale-While-Revalidate for 0ms repeat navigation + background refresh)
async function fetchProducts() {
    const productsList = document.getElementById('products-list');
    const cached = readCachedCatalog();
    if (cached && cached.length > 0) {
        allProducts = cached;
        if (productsList) renderProducts(allProducts);
        populateReviewProductSelect();
        renderCompareTray();
        updateWishlistBadge();
    }

    try {
        const data = await getSharedProductsCatalog();
        if (data.success) {
            allProducts = data.products;
            if (productsList) renderProducts(allProducts);
            populateReviewProductSelect();
            renderCompareTray();
            updateWishlistBadge();
        } else if (!cached && productsList) {
            console.error('Backend error:', data.error);
            productsList.innerHTML = `<div style="grid-column: 1/-1; text-align: center; color: red;">เกิดข้อผิดพลาดในการโหลดสินค้า</div>`;
        }
    } catch (error) {
        console.error('Fetch error:', error);
        if (!cached && productsList) {
            productsList.innerHTML = `<div style="grid-column: 1/-1; text-align: center; color: red;">ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ได้ กรุณารีเฟรชหน้าเว็บอีกครั้ง</div>`;
        }
    }
}

// Navigate to a random glasses product detail page
async function goToRandomProduct() {
    try {
        let products = allProducts;
        if (!products || products.length === 0) {
            const res = await (typeof apiFetch === 'function' ? apiFetch('/api/products') : fetch('/api/products'));
            const data = await res.json();
            if (data.success && Array.isArray(data.products) && data.products.length > 0) {
                products = data.products;
                allProducts = products;
            }
        }
        if (products && products.length > 0) {
            const randomIndex = Math.floor(Math.random() * products.length);
            const randomItem = products[randomIndex];
            if (randomItem && randomItem.id) {
                window.location.href = `/product.html?id=${randomItem.id}`;
                return;
            }
        }
        window.location.href = '/product.html';
    } catch (err) {
        console.error('Error selecting random product:', err);
        window.location.href = '/#catalog';
    }
}
window.goToRandomProduct = goToRandomProduct;

function renderProducts(products) {
    const productsList = document.getElementById('products-list');
    if (!productsList) return;
    productsList.innerHTML = '';
    
    if (products.length === 0) {
        productsList.innerHTML = `<div style="grid-column: 1/-1; text-align: center; color: var(--text-secondary); padding: 3rem 0;">ไม่มีสินค้าที่ตรงกับเงื่อนไขที่เลือก</div>`;
        return;
    }

    const wishlistIds = getWishlistIds();

    products.forEach((prod, index) => {
        const card = document.createElement('div');
        card.className = 'product-card';
        card.setAttribute('data-aos', 'fade-up');
        card.setAttribute('data-aos-delay', (index % 4) * 100);
        
        let badgeHtml = '';
        if (prod.badge === 'HOT') {
            badgeHtml = `<span class="product-badge badge-hot"><ion-icon name="flame" style="font-size: 0.8rem;"></ion-icon> HOT</span>`;
        } else if (prod.badge === 'NEW') {
            badgeHtml = `<span class="product-badge badge-new"><ion-icon name="sparkles" style="font-size: 0.8rem;"></ion-icon> NEW</span>`;
        }

        const isFav = wishlistIds.includes(Number(prod.id));
        const isCompared = compareList.includes(Number(prod.id));
        const sizeLabel = `${prod.lens_width_mm || 50}-${prod.bridge_mm || 20}-${prod.temple_mm || 145}`;
        const avgRating = Number(prod.avg_rating || 0);
        const reviewCount = Number(prod.review_count || 0);
        const ratingHtml = reviewCount > 0
            ? `<span style="display:inline-flex;align-items:center;gap:6px;font-size:0.75rem;color:var(--text-secondary);"><span>ขนาด ${sizeLabel}</span><span style="display:inline-flex;align-items:center;gap:2px;color:#d69e2e;font-weight:600;"><ion-icon name="star"></ion-icon>${avgRating.toFixed(1)}</span></span>`
            : `<span style="font-size:0.75rem;color:var(--text-secondary);">ขนาด ${sizeLabel}</span>`;

        let stockHtml = '';
        if (parseInt(prod.stock) <= 0) {
            stockHtml = `
                <span style="color: var(--text-secondary); display: flex; align-items: center; gap: 0.25rem; font-size: 0.8rem; font-weight: 600;">
                    <ion-icon name="close-circle-outline" style="font-size: 0.95rem; color: #e53e3e;"></ion-icon>
                    สินค้าหมดชั่วคราว
                </span>
            `;
        } else if (parseInt(prod.stock) < 5) {
            stockHtml = `
                <span style="color: #e53e3e; display: flex; align-items: center; gap: 0.25rem; font-size: 0.8rem; font-weight: 700; animation: blinkAnimation 1.5s infinite;">
                    <ion-icon name="alert-circle-outline" style="font-size: 0.95rem;"></ion-icon>
                    ใกล้หมด! เหลือ ${prod.stock} ชิ้น
                </span>
            `;
        } else {
            stockHtml = `
                <span style="color: var(--text-secondary); display: flex; align-items: center; gap: 0.25rem; font-size: 0.8rem; font-weight: 500;">
                    <ion-icon name="cube-outline" style="font-size: 0.95rem; color: #4a5568;"></ion-icon>
                    พร้อมส่ง (${prod.stock})
                </span>
            `;
        }

        card.style.cursor = 'pointer';
        card.setAttribute('onclick', `window.location.href='/product.html?id=${prod.id}'`);

        card.innerHTML = `
            ${badgeHtml}
            <div class="product-card-quick-tools" onclick="event.stopPropagation()">
                <button type="button" class="card-tool-btn ${isFav ? 'active-heart' : ''}" onclick="toggleProductWishlist(${prod.id}, event)" title="บันทึกในรายการโปรด" aria-label="รายการโปรด">
                    <ion-icon name="${isFav ? 'heart' : 'heart-outline'}"></ion-icon>
                </button>
                <button type="button" class="card-tool-btn ${isCompared ? 'active-compare' : ''}" onclick="toggleCompareProduct(${prod.id}, event)" title="เทียบแว่นรุ่นนี้" aria-label="เทียบแว่น">
                    <ion-icon name="git-compare-outline"></ion-icon>
                </button>
            </div>
            <div class="product-image-container">
                <img src="${escapeHtml(prod.image_url)}" alt="${escapeHtml(prod.name)}" loading="lazy" style="max-width: 100%; max-height: 100%; object-fit: contain;" onerror="this.onerror=null; this.src='/assets/round.svg';">
            </div>
            <div style="display:flex; justify-content:space-between; align-items:center; gap:0.5rem;">
                <div class="product-brand">${escapeHtml(prod.brand)}</div>
                ${ratingHtml}
            </div>
            <div class="product-name">${escapeHtml(prod.name)}</div>
            <div class="product-meta" style="margin-bottom: 0.4rem;">ทรง: ${getThaiShape(prod.frame_shape)} | ${prod.category === 'Optical' ? 'แว่นสายตา' : 'แว่นกันแดด'} | Fit: ${escapeHtml(prod.fit_size || 'Medium')}</div>
            <div style="margin-bottom: 1rem; min-height: 20px; display: flex; align-items: center;">
                ${stockHtml}
            </div>
            <div class="product-footer" onclick="event.stopPropagation()">
                <div class="product-price">${parseFloat(prod.price).toLocaleString()} ฿</div>
                <div style="display: flex; gap: 0.45rem;">
                    <a href="/tryon.html?product=${prod.id}" class="btn btn-outline" style="padding: 0.5rem 0.75rem; font-size: 0.8rem;" title="ลองแว่น AR">
                        <ion-icon name="camera-outline" style="font-size: 1.15rem;"></ion-icon>
                    </a>
                    <a href="/product.html?id=${prod.id}" class="btn btn-primary" style="padding: 0.5rem 0.95rem; font-size: 0.8rem; text-decoration: none;">
                        ดูรายละเอียด
                    </a>
                </div>
            </div>
        `;
        productsList.appendChild(card);
    });

    if (typeof AOS !== 'undefined') {
        AOS.refresh();
    }
}

function getThaiShape(shape) {
    const shapes = {
        'Round': 'ทรงกลม',
        'Square': 'ทรงเหลี่ยม',
        'Aviator': 'ทรงนักบิน',
        'Oval': 'ทรงรี',
        'CatEye': 'ทรงแคทอาย'
    };
    return shapes[shape] || shape;
}

// 3. Product Multi-Filtering, Price Filter & Sorting
const filterState = {
    category: 'All',
    shape: 'All',
    search: '',
    priceRange: 'all',
    sort: 'default'
};

function filterCategory(category, btnElement) {
    const buttons = document.querySelectorAll('.category-filter-btn');
    buttons.forEach(btn => btn.classList.remove('active'));
    btnElement.classList.add('active');
    
    filterState.category = category;
    applyFilters();
}

function filterShape(shape, btnElement) {
    const buttons = document.querySelectorAll('.shape-filter-btn');
    buttons.forEach(btn => btn.classList.remove('active'));
    btnElement.classList.add('active');
    
    filterState.shape = shape;
    applyFilters();
}

function handlePriceFilterChange(e) {
    filterState.priceRange = e.target.value || 'all';
    applyFilters();
}

function handleSortChange(e) {
    filterState.sort = e.target.value || 'default';
    applyFilters();
}
window.handlePriceFilterChange = handlePriceFilterChange;
window.handleSortChange = handleSortChange;

function handleSearchInput(e) {
    filterState.search = e.target.value.toLowerCase().trim();
    applyFilters();
}

function applyFilters() {
    let filtered = [...allProducts];

    if (filterState.category !== 'All') {
        filtered = filtered.filter(p => p.category === filterState.category);
    }
    if (filterState.shape !== 'All') {
        filtered = filtered.filter(p => p.frame_shape === filterState.shape);
    }
    if (filterState.priceRange === 'under1500') {
        filtered = filtered.filter(p => Number(p.price) <= 1500);
    } else if (filterState.priceRange === '1500to5000') {
        filtered = filtered.filter(p => Number(p.price) > 1500 && Number(p.price) <= 5000);
    } else if (filterState.priceRange === 'over5000') {
        filtered = filtered.filter(p => Number(p.price) > 5000);
    }
    if (filterState.search !== '') {
        filtered = filtered.filter(p => 
            (p.name || '').toLowerCase().includes(filterState.search) || 
            (p.brand || '').toLowerCase().includes(filterState.search) || 
            (p.material || '').toLowerCase().includes(filterState.search) ||
            getThaiShape(p.frame_shape).includes(filterState.search)
        );
    }

    if (filterState.sort === 'price-asc') {
        filtered.sort((a, b) => Number(a.price) - Number(b.price));
    } else if (filterState.sort === 'price-desc') {
        filtered.sort((a, b) => Number(b.price) - Number(a.price));
    } else if (filterState.sort === 'rating-desc') {
        filtered.sort((a, b) => Number(b.avg_rating || 0) - Number(a.avg_rating || 0));
    } else if (filterState.sort === 'newest') {
        filtered.sort((a, b) => Number(b.id) - Number(a.id));
    }

    renderProducts(filtered);
}

// ==========================================
// AUTHENTICATION MODAL FUNCTIONS
// ==========================================
let currentAuthMode = 'login';

function openAuthModal(mode = 'login') {
    currentAuthMode = mode;
    const modal = document.getElementById('auth-modal');
    const title = document.getElementById('auth-title');
    const emailGroup = document.getElementById('email-group');
    const submitBtn = document.getElementById('auth-submit-btn');
    const toggleText = document.getElementById('auth-toggle-text');
    
    document.getElementById('auth-username').value = '';
    document.getElementById('auth-password').value = '';
    document.getElementById('auth-email').value = '';

    const googleBtnSpan = document.querySelector('#auth-google-btn span');
    const strengthContainer = document.getElementById('password-strength-container');

    if (mode === 'login') {
        title.innerText = 'เข้าสู่ระบบ';
        emailGroup.style.display = 'none';
        submitBtn.innerText = 'เข้าสู่ระบบ';
        toggleText.innerHTML = 'ยังไม่มีบัญชีผู้ใช้งาน? <a href="#" onclick="toggleAuthMode()">สมัครสมาชิกที่นี่</a>';
        if (googleBtnSpan) googleBtnSpan.innerText = 'เข้าสู่ระบบด้วย Google';
        if (strengthContainer) strengthContainer.style.display = 'none';
    } else {
        title.innerText = 'สมัครสมาชิก';
        emailGroup.style.display = 'block';
        submitBtn.innerText = 'สมัครสมาชิก';
        toggleText.innerHTML = 'มีบัญชีอยู่แล้ว? <a href="#" onclick="toggleAuthMode()">เข้าสู่ระบบที่นี่</a>';
        if (googleBtnSpan) googleBtnSpan.innerText = 'สมัครสมาชิกด้วย Google';
        if (strengthContainer) {
            strengthContainer.style.display = 'block';
            // Reset UI values
            const label = document.getElementById('strength-label');
            const commonWarning = document.getElementById('common-warning');
            if (label) label.innerText = 'ความปลอดภัย: ว่างเปล่า';
            if (commonWarning) commonWarning.style.display = 'none';
            resetRulesUI();
            resetBarsUI();
        }
    }

    modal.style.display = 'flex';
    lockModalScroll();
}

function toggleAuthMode() {
    openAuthModal(currentAuthMode === 'login' ? 'register' : 'login');
}

async function handleAuthSubmit(e) {
    e.preventDefault();
    const username = document.getElementById('auth-username').value;
    const password = document.getElementById('auth-password').value;
    const email = document.getElementById('auth-email').value;

    if (currentAuthMode === 'register') {
        const COMMON_PASSWORDS = /^(?:password|passw0rd|qwerty|letmein|welcome|admin|iloveyou|monkey|dragon|abc123|111111|123123|123456)/i;
        const REPEATED_CHARS = /(.)\1{3,}/;
        const SEQUENTIAL_CHARS = /(?:0123|1234|2345|3456|4567|5678|6789|abcd|bcde|cdef|defg|qwer|wert|erty|asdf)/i;
        
        const isGuessable = COMMON_PASSWORDS.test(password) || REPEATED_CHARS.test(password) || SEQUENTIAL_CHARS.test(password);
        
        if (password.length < 8) {
            alert('รหัสผ่านต้องมีความยาวอย่างน้อย 8 ตัวอักษรขึ้นไปครับ');
            return;
        }
        if (!(/[a-z]/.test(password) && /[A-Z]/.test(password))) {
            alert('รหัสผ่านต้องประกอบด้วยตัวอักษรพิมพ์ใหญ่ (A-Z) และพิมพ์เล็ก (a-z) ครับ');
            return;
        }
        if (!(/\d/.test(password) || /[!-/:-@[-`{-~]/.test(password))) {
            alert('รหัสผ่านต้องมีตัวเลขหรืออักขระพิเศษอย่างน้อย 1 ตัวครับ');
            return;
        }
        if (isGuessable) {
            alert('รหัสผ่านนี้คาดเดาง่ายเกินไป (เป็นคำที่คนใช้บ่อย หรือมีตัวอักษรเรียง/ซ้ำกัน) กรุณาตั้งใหม่เพื่อความปลอดภัยครับ');
            return;
        }
    }

    const url = currentAuthMode === 'login' ? '/api/auth/login' : '/api/auth/register';
    const body = currentAuthMode === 'login' 
        ? { username, password } 
        : { username, email, password };

    try {
        const response = await apiFetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        });
        const data = await response.json();

        if (data.success) {
            alert(currentAuthMode === 'login' ? 'เข้าสู่ระบบสำเร็จ!' : 'สมัครสมาชิกสำเร็จ! กรุณาเข้าสู่ระบบด้วยบัญชีใหม่');
            closeModal('auth-modal');
            
            if (currentAuthMode === 'login') {
                currentUser = data.user;
                csrfToken = data.csrfToken;
                await checkLoginStatus();
            } else {
                openAuthModal('login');
            }
        } else {
            alert(data.message || 'เกิดข้อผิดพลาด กรุณาลองใหม่');
        }
    } catch (error) {
        console.error('Auth error:', error);
        alert('ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์เพื่อทำการตรวจสอบสิทธิ์ได้');
    }
}

async function handleLogout() {
    try {
        await apiFetch('/api/auth/logout', { method: 'POST' });
    } finally {
        currentUser = null;
        csrfToken = null;
        sessionStorage.removeItem('baan_waenta_guest');
        alert('ออกจากระบบแล้ว');
        window.location.replace('/login.html');
    }
}

// Load Google Identity Services SDK dynamically
(function() {
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    document.head.appendChild(script);
})();

let googleTokenClient = null;
let googleClientId = null;

async function initGoogleAuth() {
    if (typeof google === 'undefined') {
        setTimeout(initGoogleAuth, 100);
        return;
    }
    if (!googleClientId) {
        try {
            const response = await apiFetch('/api/config');
            const config = await response.json();
            googleClientId = config.googleClientId;
        } catch (_) {
            setTimeout(initGoogleAuth, 1000);
            return;
        }
    }
    googleTokenClient = google.accounts.oauth2.initTokenClient({
        client_id: googleClientId,
        scope: 'email profile openid',
        callback: async (tokenResponse) => {
            if (tokenResponse && tokenResponse.access_token) {
                try {
                    // The backend validates the token, audience, expiry, and verified email with Google.
                    const authRes = await apiFetch('/api/auth/google', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ access_token: tokenResponse.access_token })
                    });
                    const authData = await authRes.json();
                    
                    if (authData.success) {
                        currentUser = authData.user;
                        csrfToken = authData.csrfToken;
                        await checkLoginStatus();
                        closeModal('auth-modal');
                        alert(`เข้าสู่ระบบด้วย Google สำเร็จ!\nยินดีต้อนรับ คุณ ${authData.user.name}`);
                        window.location.reload();
                    } else {
                        alert(authData.message || 'เกิดข้อผิดพลาดในการยืนยันตัวตนกับระบบ');
                    }
                } catch (err) {
                    console.error('Google profile fetch error:', err);
                    alert('เกิดข้อผิดพลาดในการโหลดโปรไฟล์ Google');
                }
            }
        },
        error_callback: (err) => {
            console.error('Google OAuth error_callback:', err);
            let msg = 'เกิดข้อผิดพลาดในการเชื่อมต่อกับ Google';
            const errType = err ? (err.type || err.error || '') : '';
            const errMsg = err ? (err.message || '') : '';
            if (errType === 'popup_closed' || errMsg.includes('Popup window closed') || errMsg.includes('popup_closed')) {
                msg = 'หน้าต่างเลือกบัญชี Google ถูกปิดก่อนดำเนินการเสร็จสิ้น';
            } else if (errType === 'popup_failed_to_open' || errMsg.includes('popup_failed_to_open')) {
                msg = 'เบราว์เซอร์บล็อกหน้าต่างป๊อปอัป กรุณาอนุญาตป๊อปอัปสำหรับเว็บไซต์นี้';
            } else if (errType === 'access_denied') {
                msg = 'คุณยกเลิกการให้สิทธิ์เข้าสู่ระบบ Google';
            } else if (errMsg) {
                msg = errMsg;
            }
            alert(msg);
        }
    });
}

window.addEventListener('load', initGoogleAuth);

async function loginWithGoogle() {
    if (!googleTokenClient) {
        alert('ระบบล็อกอิน Google กำลังเตรียมการ กรุณารอ 1-2 วินาทีแล้วลองใหม่อีกครั้ง');
        return;
    }
    googleTokenClient.requestAccessToken();
}

// QuickView Media State
let qvCurrentImages = [];
let qvCurrentIndex = 0;
let wishlist = JSON.parse(localStorage.getItem('baan_waenta_wishlist') || '[]');

async function openLensModal(productId) {
    activeLensProduct = allProducts.find(p => p.id === productId);
    if (!activeLensProduct) return;

    // 1. Populate Header & Details
    const nameEl = document.getElementById('qv-name');
    const brandEl = document.getElementById('qv-brand');
    const descEl = document.getElementById('qv-desc');
    const catBadge = document.getElementById('qv-category-badge');
    const vtoLink = document.getElementById('qv-vto-link');

    if (nameEl) nameEl.innerText = activeLensProduct.name;
    if (brandEl) brandEl.innerText = activeLensProduct.brand || 'Baan Waenta';
    if (catBadge) catBadge.innerText = activeLensProduct.category === 'Optical' ? 'แว่นสายตา' : 'แว่นกันแดด';
    if (vtoLink) vtoLink.href = `/tryon.html?product=${activeLensProduct.id}`;
    if (descEl) {
        descEl.innerText = `กรอบแว่นตา ${activeLensProduct.brand || ''} รุ่น ${activeLensProduct.name} ทรง ${getThaiShape(activeLensProduct.frame_shape)} ผลิตจากวัสดุคุณภาพสูง เบาสบาย ทนทาน`;
    }

    // Keep hidden legacy spans synced
    const legacyName = document.getElementById('lens-prod-name');
    const legacyPrice = document.getElementById('lens-prod-price');
    if (legacyName) legacyName.innerText = activeLensProduct.name;
    if (legacyPrice) legacyPrice.innerText = `ราคากรอบแว่น: ${parseFloat(activeLensProduct.price).toLocaleString()} บาท`;

    // 2. Prepare Carousel Images (Dynamic from gallery_images in DB, with fallback)
    const baseImg = activeLensProduct.image_url;
    qvCurrentImages = [];
    if (activeLensProduct.gallery_images) {
        let galleryList = [];
        try {
            galleryList = typeof activeLensProduct.gallery_images === 'string'
                ? JSON.parse(activeLensProduct.gallery_images)
                : activeLensProduct.gallery_images;
        } catch (_) {
            galleryList = [];
        }
        if (Array.isArray(galleryList) && galleryList.length > 0) {
            const angleLabels = [
                'ด้านหน้า (ภาพปก)',
                'รายละเอียดแว่นตา',
                'มุมด้านข้าง',
                'มุมด้านหลัง',
                'แบบสวมใส่จริง'
            ];
            qvCurrentImages = galleryList.map((imgSrc, idx) => ({
                src: imgSrc,
                label: angleLabels[idx] || `มุมที่ ${idx + 1}`
            }));
        }
    }

    if (!qvCurrentImages || qvCurrentImages.length === 0) {
        if (activeLensProduct.name && (activeLensProduct.name.includes('Prada') || activeLensProduct.brand === 'Prada')) {
            qvCurrentImages = [
                { src: '/assets/prada_front.jpg', label: 'ด้านหน้า' },
                { src: '/assets/prada_angle1.jpg', label: 'มุม 1' },
                { src: '/assets/prada_detail.jpg', label: 'รายละเอียด' },
                { src: '/assets/prada_angle2.jpg', label: 'ด้านข้าง' },
                { src: '/assets/prada_model.jpg', label: 'นายแบบสวมใส่จริง' }
            ];
        } else if (activeLensProduct.id === 35 || (activeLensProduct.image_url && (activeLensProduct.image_url.includes('5.1.png') || activeLensProduct.image_url.endsWith('/5.1.png'))) || (activeLensProduct.name && (activeLensProduct.name.includes('Viper') || activeLensProduct.name.includes('Sport Shield'))) || (activeLensProduct.model_3d_url && (activeLensProduct.model_3d_url.includes('model 5') || activeLensProduct.model_3d_url.includes('model5')))) {
            qvCurrentImages = [
                { src: '/assets/5.1.png', label: 'ด้านหน้า' },
                { src: '/assets/5.2.png', label: 'รายละเอียดแว่นตา' },
                { src: '/assets/5.3.png', label: 'ด้านข้าง' },
                { src: '/assets/5.4.png', label: 'มุมด้านหลัง' },
                { src: '/assets/5.5.png', label: 'นายแบบสวมใส่จริง' }
            ];
        } else if (activeLensProduct.id === 34 || (activeLensProduct.image_url && (activeLensProduct.image_url.includes('4.1.png') || activeLensProduct.image_url.endsWith('/4.1.png'))) || (activeLensProduct.name && activeLensProduct.name.includes('Classic Retro Round Gold')) || (activeLensProduct.model_3d_url && activeLensProduct.model_3d_url.includes('glasses model4'))) {
            qvCurrentImages = [
                { src: '/assets/4.1.png', label: 'ด้านหน้า' },
                { src: '/assets/4.2.png', label: 'มุม 3/4' },
                { src: '/assets/4.3.png', label: 'ด้านข้าง' },
                { src: '/assets/4.4.png', label: 'มุมด้านหลัง' },
                { src: '/assets/4.5.png', label: 'นางแบบสวมใส่จริง' }
            ];
        } else if (activeLensProduct.id === 33 || (activeLensProduct.image_url && (activeLensProduct.image_url.includes('3.1.png') || activeLensProduct.image_url.endsWith('/3.1.png'))) || (activeLensProduct.name && activeLensProduct.name.includes('Crystal Pantos')) || (activeLensProduct.model_3d_url && activeLensProduct.model_3d_url.includes('glasses 3'))) {
            qvCurrentImages = [
                { src: '/assets/3.1.png', label: 'ด้านหน้า' },
                { src: '/assets/3.2.png', label: 'มุม 3/4' },
                { src: '/assets/3.3.png', label: 'ด้านข้าง' },
                { src: '/assets/3.4.png', label: 'มุมด้านหลัง' },
                { src: '/assets/3.5.png', label: 'นายแบบสวมใส่จริง' }
            ];
        } else if (activeLensProduct.id === 32 || (activeLensProduct.image_url && (activeLensProduct.image_url.includes('/1.png') || activeLensProduct.image_url.endsWith('/1.png'))) || (activeLensProduct.name && activeLensProduct.name.includes('Modern Half-Rim')) || (activeLensProduct.model_3d_url && activeLensProduct.model_3d_url.includes('glasses 2'))) {
            qvCurrentImages = [
                { src: '/assets/1.png', label: 'ด้านหน้า' },
                { src: '/assets/2.png', label: 'มุม 3/4' },
                { src: '/assets/3.png', label: 'ด้านข้าง' },
                { src: '/assets/4.png', label: 'มุมเฉียงหลัง' },
                { src: '/assets/5.png', label: 'นางแบบสวมใส่จริง' }
            ];
        } else {
            let modelImg = '/assets/model1.jpg';
            if (activeLensProduct.id % 3 === 1) modelImg = '/assets/model2.jpg';
            if (activeLensProduct.id % 3 === 2) modelImg = '/assets/model3.jpg';

            let sideImg = '/assets/vto_model.jpg';
            if (activeLensProduct.id % 2 === 0) sideImg = '/assets/1.png';

            qvCurrentImages = [
                { src: baseImg, label: 'มุมตรง' },
                { src: modelImg, label: 'ขณะสวมใส่' },
                { src: sideImg, label: 'มุมเฉียง' }
            ];
        }
    }
    qvCurrentIndex = 0;
    renderQuickViewCarousel();

    // 3. Reset Lens Selection to Normal (1)
    selectQuickViewLens(1);

    // 4. Reset Prescription Fields
    const prescCheck = document.getElementById('enter-presc-check');
    const prescFields = document.getElementById('prescription-fields');
    if (prescCheck) prescCheck.checked = false;
    if (prescFields) prescFields.style.display = 'none';

    // 5. Sunglasses specific adjustments
    const isSunglasses = activeLensProduct.category === 'Sunglasses';
    const lensGroup = document.getElementById('lens-type-group');
    const simContainer = document.getElementById('lens-simulator-container');
    const prescGroup = document.getElementById('prescription-toggle-group');

    if (isSunglasses) {
        if (lensGroup) lensGroup.style.display = 'none';
        if (simContainer) simContainer.style.display = 'none';
        if (prescGroup) prescGroup.style.display = 'none';
    } else {
        if (lensGroup) lensGroup.style.display = 'block';
        if (simContainer) simContainer.style.display = 'flex';
        if (prescGroup) prescGroup.style.display = 'block';
    }

    // 6. Update Wishlist Button State
    updateQuickViewWishlistUI();

    // 6.5 Setup 3D Viewer if available
    const btn3D = document.getElementById('qv-3d-btn');
    const view3D = document.getElementById('qv-3d-view');
    const viewCarousel = document.getElementById('qv-carousel-view');
    const modelViewer = document.getElementById('qv-model-viewer');
    
    // Always reset to 2D view on open
    if (viewCarousel) viewCarousel.style.display = 'flex';
    if (view3D) view3D.style.display = 'none';
    if (btn3D) {
        if (activeLensProduct.model_3d_url) {
            btn3D.style.display = 'inline-flex';
            btn3D.classList.remove('disabled-feature');
            btn3D.setAttribute('onclick', 'toggle3DView()');
            btn3D.title = "หมุนดูสินค้า 360 องศา";
            if (modelViewer) {
                modelViewer.src = activeLensProduct.model_3d_url;
                const isModel4 = (activeLensProduct.model_3d_url && (activeLensProduct.model_3d_url.toLowerCase().includes('model4') || activeLensProduct.model_3d_url.toLowerCase().includes('glasses model4'))) ||
                    activeLensProduct.id === 34 || (activeLensProduct.name && activeLensProduct.name.toLowerCase().includes('classic retro round gold'));
                if (isModel4) {
                    modelViewer.setAttribute('orientation', '0deg 0deg 90deg');
                } else {
                    modelViewer.removeAttribute('orientation');
                }
            }
        } else {
            btn3D.style.display = 'none';
        }
    }

    // 7. Load saved prescription if logged in
    if (currentUser && !isSunglasses) {
        try {
            const res = await apiFetch(`/api/prescriptions/${currentUser.id}`);
            const data = await res.json();
            if (data.success && data.prescription) {
                const presc = data.prescription;
                document.getElementById('sph-left').value = presc.sphere_left;
                document.getElementById('sph-right').value = presc.sphere_right;
                document.getElementById('cyl-left').value = presc.cylinder_left;
                document.getElementById('cyl-right').value = presc.cylinder_right;
                document.getElementById('axis-left').value = presc.axis_left;
                document.getElementById('axis-right').value = presc.axis_right;
                document.getElementById('pd-value').value = presc.pd;
                
                if (prescCheck) prescCheck.checked = true;
                if (prescFields) prescFields.style.display = 'block';
            }
        } catch (err) {
            console.warn('Could not load user prescription history', err);
        }
    }

    // 8. Bind Confirm Button & Show Modal
    const confirmBtn = document.getElementById('confirm-add-cart-btn');
    if (confirmBtn) confirmBtn.onclick = addActiveProductToCart;

    const lensModal = document.getElementById('lens-modal');
    if (lensModal) {
        lensModal.style.display = 'flex';
        lockModalScroll();
    }
}

function toggle3DView() {
    const view3D = document.getElementById('qv-3d-view');
    const viewCarousel = document.getElementById('qv-carousel-view');
    const btn3D = document.getElementById('qv-3d-btn');
    
    if (!view3D || !viewCarousel || !btn3D) return;
    
    if (view3D.style.display === 'none') {
        // Switch to 3D Mode
        viewCarousel.style.display = 'none';
        view3D.style.display = 'block';
        btn3D.innerHTML = '<ion-icon name="image-outline" style="font-size: 1.15rem;"></ion-icon><span>ดูรูปภาพ (2D)</span>';
        btn3D.classList.add('active-3d');
    } else {
        // Switch to 2D Carousel Mode
        view3D.style.display = 'none';
        viewCarousel.style.display = 'flex';
        btn3D.innerHTML = '<ion-icon name="cube-outline" style="font-size: 1.15rem;"></ion-icon><span>ดูโมเดล 3D (360°)</span>';
        btn3D.classList.remove('active-3d');
    }
}

function renderQuickViewCarousel() {
    const mainImg = document.getElementById('qv-main-image');
    const thumbsContainer = document.getElementById('qv-thumbnails-container');

    if (mainImg && qvCurrentImages.length > 0) {
        mainImg.style.opacity = '0';
        setTimeout(() => {
            mainImg.onerror = function() {
                this.onerror = null;
                this.src = '/assets/round.svg';
            };
            mainImg.src = qvCurrentImages[qvCurrentIndex].src;
            mainImg.style.opacity = '1';
        }, 150);
    }

    if (thumbsContainer) {
        thumbsContainer.innerHTML = qvCurrentImages.map((img, idx) => `
            <div class="quickview-thumb-dot ${idx === qvCurrentIndex ? 'active' : ''}" onclick="setQuickViewImageIndex(${idx})" title="${img.label}">
                <img src="${img.src}" alt="${img.label}" onerror="this.onerror=null; this.src='/assets/round.svg';">
            </div>
        `).join('');
    }
}

function navigateQuickViewImage(direction) {
    if (!qvCurrentImages.length) return;
    qvCurrentIndex = (qvCurrentIndex + direction + qvCurrentImages.length) % qvCurrentImages.length;
    renderQuickViewCarousel();
}

function setQuickViewImageIndex(index) {
    if (index >= 0 && index < qvCurrentImages.length) {
        qvCurrentIndex = index;
        renderQuickViewCarousel();
    }
}

function selectQuickViewLens(lensVal) {
    const lensSelect = document.getElementById('lens-type-select');
    if (lensSelect) lensSelect.value = String(lensVal);

    // Update active class on lens cards
    [1, 2, 3].forEach(id => {
        const card = document.getElementById(`qv-lens-card-${id}`);
        if (card) {
            if (id === lensVal) card.classList.add('active');
            else card.classList.remove('active');
        }
    });

    const labelMap = {
        1: 'เลนส์ธรรมดา (+0฿)',
        2: 'เลนส์กรองแสงสีฟ้า (+500฿)',
        3: 'เลนส์ปรับแสงออโต้ตามแดด (+1,000฿)'
    };
    const activeLabel = document.getElementById('qv-active-lens-label');
    if (activeLabel) activeLabel.innerText = labelMap[lensVal] || '';

    updateLensPricing();
}

function updateLensPricing() {
    if (!activeLensProduct) return;
    const lensSelect = document.getElementById('lens-type-select');
    let addonPrice = 0;
    if (lensSelect) {
        const activeOption = lensSelect.options[lensSelect.selectedIndex];
        if (activeOption) {
            addonPrice = parseFloat(activeOption.getAttribute('data-addon')) || 0;
        }
    }
    const totalPrice = parseFloat(activeLensProduct.price) + addonPrice;
    
    const priceDisplay = document.getElementById('qv-price');
    const legacyTotalPrice = document.getElementById('lens-total-price');
    if (priceDisplay) priceDisplay.innerText = totalPrice.toLocaleString();
    if (legacyTotalPrice) legacyTotalPrice.innerText = totalPrice.toLocaleString();

    // Update Interactive Lens Simulator
    if (typeof updateLensSimulation === 'function' && lensSelect) {
        updateLensSimulation(parseInt(lensSelect.value));
    }
}

function toggleQuickViewWishlist() {
    if (!activeLensProduct) return;
    const prodId = activeLensProduct.id;
    const idx = wishlist.indexOf(prodId);
    
    if (idx > -1) {
        wishlist.splice(idx, 1);
        showToast(`นำ "${activeLensProduct.name}" ออกจากรายการโปรดแล้ว`, 'info');
    } else {
        wishlist.push(prodId);
        showToast(`บันทึก "${activeLensProduct.name}" ลงรายการโปรดเรียบร้อย ❤️`, 'success');
    }
    
    localStorage.setItem('baan_waenta_wishlist', JSON.stringify(wishlist));
    updateQuickViewWishlistUI();
}

function updateQuickViewWishlistUI() {
    if (!activeLensProduct) return;
    const isFav = wishlist.includes(activeLensProduct.id);
    const btn = document.getElementById('qv-wishlist-btn');
    const icon = document.getElementById('qv-wishlist-icon');
    
    if (btn && icon) {
        if (isFav) {
            btn.classList.add('wishlist-active');
            icon.setAttribute('name', 'heart');
        } else {
            btn.classList.remove('wishlist-active');
            icon.setAttribute('name', 'heart-outline');
        }
    }
}

function addActiveProductToCart() {
    const lensSelect = document.getElementById('lens-type-select');
    const selectedOption = lensSelect.options[lensSelect.selectedIndex];
    
    let lensId = parseInt(lensSelect.value);
    let lensType = selectedOption.text.split(' +')[0];
    let priceAddon = parseFloat(selectedOption.getAttribute('data-addon'));
    
    let hasPrescription = document.getElementById('enter-presc-check').checked;
    let prescription = null;

    // Sunglasses specific settings override
    if (activeLensProduct.category === 'Sunglasses') {
        lensId = 1;
        lensType = "เลนส์กันแดดในตัว (Default Tinted Lens)";
        priceAddon = 0;
        hasPrescription = false;
    }

    if (hasPrescription) {
        prescription = {
            sphere_left: parseFloat(document.getElementById('sph-left').value) || 0,
            sphere_right: parseFloat(document.getElementById('sph-right').value) || 0,
            cylinder_left: parseFloat(document.getElementById('cyl-left').value) || 0,
            cylinder_right: parseFloat(document.getElementById('cyl-right').value) || 0,
            axis_left: parseInt(document.getElementById('axis-left').value) || 0,
            axis_right: parseInt(document.getElementById('axis-right').value) || 0,
            pd: parseFloat(document.getElementById('pd-value').value) || 62
        };
    }

    const itemPrice = parseFloat(activeLensProduct.price) + priceAddon;

    let prodImg = activeLensProduct.image_url;
    if (activeLensProduct.name && (activeLensProduct.name.includes('Prada') || activeLensProduct.brand === 'Prada' || activeLensProduct.id === 23)) {
        prodImg = '/assets/prada_front.jpg';
    }

    cart.push({
        product_id: activeLensProduct.id,
        name: activeLensProduct.name,
        brand: activeLensProduct.brand,
        image_url: prodImg,
        lens_id: lensId,
        lens_type: lensType,
        unit_price: itemPrice,
        quantity: 1,
        prescription: prescription
    });

    updateCartUI();
    closeModal('lens-modal');
    if (typeof showToast === 'function') {
        showToast(`เพิ่ม ${activeLensProduct.name} ลงในตะกร้าแล้ว!`, 'success');
    } else {
        alert('เพิ่มสินค้าลงในตะกร้าเรียบร้อยแล้ว!');
    }
}

function updateCartUI() {
    saveCartToStorage();
    const totalCount = cart.reduce((sum, item) => sum + (Number(item.quantity) || 1), 0);
    document.querySelectorAll('#cart-count').forEach(el => {
        el.innerText = totalCount;
    });
}
window.updateCartUI = updateCartUI;

function getCartSubtotal() {
    return cart.reduce((sum, item) => sum + (Number(item.unit_price) || 0) * (Number(item.quantity) || 1), 0);
}

function getCartNetTotal() {
    const subtotal = getCartSubtotal();
    const discount = appliedCoupon ? Number(appliedCoupon.discount_amount || 0) : 0;
    return Math.max(0, Number((subtotal - discount).toFixed(2)));
}

const CLAIMED_COUPONS_KEY = 'baan_waenta_claimed_coupons';
let cachedPublicCoupons = null;

function getClaimedCouponCodes() {
    try {
        const raw = JSON.parse(localStorage.getItem(CLAIMED_COUPONS_KEY) || '[]');
        return Array.isArray(raw) ? raw.map(c => String(c).toUpperCase()) : [];
    } catch (_) {
        return [];
    }
}

async function fetchPublicCouponsOnce() {
    if (Array.isArray(cachedPublicCoupons)) return cachedPublicCoupons;
    try {
        const res = await apiFetch('/api/coupons');
        const data = await res.json();
        if (data.success && Array.isArray(data.coupons)) {
            cachedPublicCoupons = data.coupons;
            return cachedPublicCoupons;
        }
    } catch (_) {}
    return [];
}

function ensureCouponBoxInCartModal() {
    const totalSpan = document.getElementById('cart-total-price');
    if (!totalSpan) return;
    const summaryContainer = totalSpan.closest('div')?.parentElement;
    if (!summaryContainer || document.getElementById('cart-coupon-box')) return;

    const box = document.createElement('div');
    box.id = 'cart-coupon-box';
    box.className = 'coupon-box';
    box.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; gap:0.5rem; margin-bottom:0.55rem; flex-wrap:wrap;">
            <strong style="font-size:0.86rem; display:inline-flex; align-items:center; gap:0.35rem; color:var(--text-primary);">
                <ion-icon name="pricetag-outline" style="color:#2563eb;"></ion-icon> โค้ดส่วนลดที่คุณเก็บไว้
            </strong>
            <a href="/coupons.html" style="font-size:0.78rem; font-weight:600; color:#3b82f6; text-decoration:none; display:inline-flex; align-items:center; gap:3px;">
                <ion-icon name="gift-outline"></ion-icon> ไปหน้าเก็บโค้ดส่วนลด →
            </a>
        </div>
        <div id="cart-claimed-coupons-list" class="cart-voucher-list"></div>
        <div id="cart-coupon-progress-wrap" class="coupon-progress-wrap" style="display:none;">
            <div style="display:flex; justify-content:space-between; align-items:center; font-size:0.76rem; font-weight:600; margin-bottom:4px;">
                <span id="cart-coupon-progress-label" style="color:var(--text-primary);">กำลังตรวจสอบและใช้โค้ดส่วนลด...</span>
                <span id="cart-coupon-progress-pct" style="color:#2563eb;">0%</span>
            </div>
            <div class="coupon-progress-track">
                <div id="cart-coupon-progress-bar" class="coupon-progress-bar" style="width:0%;"></div>
            </div>
        </div>
        <div id="cart-coupon-status" style="font-size:0.8rem; margin:0.45rem 0 0.55rem; display:none;"></div>
        <div id="cart-discount-row" style="display:none; justify-content:space-between; font-size:0.9rem; color:#16a34a; font-weight:600; margin-bottom:0.4rem;">
            <span id="cart-discount-label">ส่วนลดคูปอง:</span>
            <span id="cart-discount-amount">-0 บาท</span>
        </div>
    `;
    summaryContainer.insertBefore(box, summaryContainer.firstChild);
}

async function renderClaimedCouponsInCart() {
    const listEl = document.getElementById('cart-claimed-coupons-list');
    if (!listEl) return;

    const claimedCodes = getClaimedCouponCodes();
    if (claimedCodes.length === 0) {
        listEl.innerHTML = `
            <div style="padding:0.7rem 0.85rem; border-radius:10px; border:1px dashed var(--border-color); background:var(--bg-primary); display:flex; justify-content:space-between; align-items:center; gap:0.6rem; flex-wrap:wrap; font-size:0.8rem; color:var(--text-secondary);">
                <span>คุณยังไม่ได้เก็บโค้ดส่วนลดไว้</span>
                <a href="/coupons.html" class="btn btn-outline" style="padding:0.3rem 0.7rem; font-size:0.76rem; border-radius:999px; text-decoration:none;">ไปเก็บโค้ดเลย</a>
            </div>
        `;
        return;
    }

    const publicCoupons = await fetchPublicCouponsOnce();
    const subtotal = getCartSubtotal();
    const matched = claimedCodes
        .map(code => publicCoupons.find(c => String(c.code).toUpperCase() === code) || { code, discount_type: 'fixed', discount_value: 0, min_order_amount: 0, _fallback: true })
        .filter(Boolean);

    listEl.innerHTML = matched.map(c => {
        const isSelected = appliedCoupon && String(appliedCoupon.code).toUpperCase() === String(c.code).toUpperCase();
        const minOrder = Number(c.min_order_amount || 0);
        const meetsMin = subtotal >= minOrder;
        const label = c._fallback
            ? `โค้ด ${escapeHtml(c.code)}`
            : (c.discount_type === 'percent' ? `ลด ${Number(c.discount_value)}%` : `ลด ฿${Number(c.discount_value).toLocaleString()}`);
        const sub = c._fallback
            ? 'แตะเพื่อตรวจสอบสิทธิ์'
            : (minOrder > 0 ? `ขั้นต่ำ ฿${minOrder.toLocaleString()}` : 'ไม่มีขั้นต่ำ');

        return `
            <button type="button" class="cart-voucher-item ${isSelected ? 'selected' : ''} ${!meetsMin && !c._fallback ? 'ineligible' : ''}" onclick="${isSelected ? 'clearCartCoupon()' : `applyCartCoupon('${escapeHtml(c.code)}')`}">
                <div style="text-align:left;">
                    <div style="font-weight:700; font-size:0.82rem; display:flex; align-items:center; gap:5px;">
                        <span style="font-family:monospace;">${escapeHtml(c.code)}</span>
                        <span style="color:#2563eb;">• ${label}</span>
                    </div>
                    <div style="font-size:0.72rem; color:var(--text-secondary);">${sub}${!meetsMin && !c._fallback ? ` (ซื้อเพิ่มอีก ฿${(minOrder - subtotal).toLocaleString()})` : ''}</div>
                </div>
                <span class="cart-voucher-action">${isSelected ? '✓ ใช้อยู่ (แตะยกเลิก)' : 'เลือกใช้'}</span>
            </button>
        `;
    }).join('');
}

let isApplyingCoupon = false;

async function applyCartCoupon(overrideCode = null) {
    if (isApplyingCoupon) return;
    const statusEl = document.getElementById('cart-coupon-status');
    const progWrap = document.getElementById('cart-coupon-progress-wrap');
    const progBar = document.getElementById('cart-coupon-progress-bar');
    const progPct = document.getElementById('cart-coupon-progress-pct');
    const progLabel = document.getElementById('cart-coupon-progress-label');

    const code = String(overrideCode || '').trim().toUpperCase();
    if (!code) {
        appliedCoupon = null;
        refreshCartTotalsUI();
        if (statusEl) statusEl.style.display = 'none';
        return;
    }

    isApplyingCoupon = true;
    if (statusEl) statusEl.style.display = 'none';
    if (progWrap) progWrap.style.display = 'block';

    let pct = 1;
    const setProg = (v, text) => {
        if (progBar) progBar.style.width = `${v}%`;
        if (progPct) progPct.innerText = `${v}%`;
        if (text && progLabel) progLabel.innerText = text;
    };
    setProg(1, `กำลังตรวจสอบโค้ด ${code}...`);

    const timer = setInterval(() => {
        if (pct < 86) {
            pct += Math.max(2, Math.round((88 - pct) * 0.22));
            if (pct > 86) pct = 86;
            const label = pct < 45 ? `กำลังตรวจสอบสิทธิ์โค้ด ${code}...` : 'กำลังคำนวณส่วนลดในตะกร้า...';
            setProg(pct, label);
        }
    }, 90);

    const subtotal = getCartSubtotal();
    try {
        const res = await apiFetch('/api/coupons/validate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ code, subtotal })
        });
        const data = await res.json();
        clearInterval(timer);
        setProg(100, data.success ? `ใช้โค้ด ${code} สำเร็จ!` : 'ตรวจสอบเสร็จสิ้น');

        if (data.success) {
            appliedCoupon = { ...data.coupon, discount_amount: data.discount_amount };
            if (statusEl) {
                statusEl.style.display = 'flex';
                statusEl.style.justifyContent = 'space-between';
                statusEl.style.alignItems = 'center';
                statusEl.style.color = '#16a34a';
                statusEl.innerHTML = `<span><ion-icon name="checkmark-circle-outline"></ion-icon> ${escapeHtml(data.message)}</span><button type="button" onclick="clearCartCoupon()" style="background:none;border:none;color:#e53e3e;cursor:pointer;font-size:0.78rem;text-decoration:underline;">ยกเลิกโค้ด</button>`;
            }
            if (typeof showToast === 'function') showToast(data.message, 'success');
        } else {
            appliedCoupon = null;
            if (statusEl) {
                statusEl.style.display = 'block';
                statusEl.style.color = '#e53e3e';
                statusEl.innerText = data.message || 'โค้ดส่วนลดไม่ถูกต้อง';
            }
        }
    } catch (_) {
        clearInterval(timer);
        setProg(100, 'เชื่อมต่อไม่สำเร็จ');
        if (statusEl) {
            statusEl.style.display = 'block';
            statusEl.style.color = '#e53e3e';
            statusEl.innerText = 'ไม่สามารถตรวจสอบโค้ดส่วนลดได้';
        }
    } finally {
        isApplyingCoupon = false;
        setTimeout(() => {
            if (progWrap) progWrap.style.display = 'none';
        }, 500);
        refreshCartTotalsUI();
        renderClaimedCouponsInCart();
    }
}
window.applyCartCoupon = applyCartCoupon;

function clearCartCoupon() {
    appliedCoupon = null;
    const statusEl = document.getElementById('cart-coupon-status');
    if (statusEl) statusEl.style.display = 'none';
    refreshCartTotalsUI();
    renderClaimedCouponsInCart();
}
window.clearCartCoupon = clearCartCoupon;

function refreshCartTotalsUI() {
    const subtotal = getCartSubtotal();
    const discountRow = document.getElementById('cart-discount-row');
    const discountLabel = document.getElementById('cart-discount-label');
    const discountAmt = document.getElementById('cart-discount-amount');
    const totalEl = document.getElementById('cart-total-price');

    if (appliedCoupon && subtotal > 0) {
        let recalculated = appliedCoupon.discount_type === 'percent'
            ? subtotal * (Number(appliedCoupon.discount_value) / 100)
            : Number(appliedCoupon.discount_value);
        if (subtotal < Number(appliedCoupon.min_order_amount || 0)) {
            appliedCoupon = null;
        } else {
            appliedCoupon.discount_amount = Number(Math.min(subtotal, recalculated).toFixed(2));
        }
    } else if (subtotal === 0) {
        appliedCoupon = null;
    }

    if (appliedCoupon && discountRow && discountAmt) {
        discountRow.style.display = 'flex';
        if (discountLabel) discountLabel.innerText = `ส่วนลด (${appliedCoupon.code}):`;
        discountAmt.innerText = `-${Number(appliedCoupon.discount_amount).toLocaleString()} บาท`;
    } else if (discountRow) {
        discountRow.style.display = 'none';
    }

    if (totalEl) totalEl.innerText = getCartNetTotal().toLocaleString();
}

function updateCartQuantity(index, delta) {
    if (!cart[index]) return;
    const nextQty = (Number(cart[index].quantity) || 1) + delta;
    if (nextQty <= 0) {
        cart.splice(index, 1);
    } else if (nextQty <= 20) {
        cart[index].quantity = nextQty;
    }
    updateCartUI();
    openCartModal();
}
window.updateCartQuantity = updateCartQuantity;

// ==========================================
// CART & CHECKOUT FLOW
// ==========================================
function openCartModal() {
    const modal = document.getElementById('cart-modal');
    const listDiv = document.getElementById('cart-items-list');
    if (!modal || !listDiv) return;

    ensureCouponBoxInCartModal();
    listDiv.innerHTML = '';

    // Reset shipping form state
    const formDiv = document.getElementById('shipping-info-form');
    const actionBtn = document.getElementById('checkout-action-btn');
    if (formDiv) formDiv.style.display = 'none';
    if (actionBtn) {
        actionBtn.innerHTML = '<ion-icon name="cash-outline"></ion-icon> ดำเนินการสั่งซื้อสินค้า';
        actionBtn.style.backgroundColor = '';
        actionBtn.style.borderColor = '';
        actionBtn.style.color = '';
    }

    // Reset payment method selection
    const codRadio = document.querySelector('input[name="payment-method"][value="COD"]');
    if (codRadio) codRadio.checked = true;
    const bankDetails = document.getElementById('bank-transfer-details');
    if (bankDetails) bankDetails.style.display = 'none';
    const qrDetails = document.getElementById('qr-code-details');
    if (qrDetails) qrDetails.style.display = 'none';
    const slipUploadBox = document.getElementById('slip-upload-section');
    if (slipUploadBox) slipUploadBox.style.display = 'none';

    uploadedSlipBase64 = null;
    const slipInput = document.getElementById('slip-file-input');
    if (slipInput) slipInput.value = '';
    const previewContainer = document.getElementById('slip-preview-container');
    if (previewContainer) previewContainer.style.display = 'none';

    if (cart.length === 0) {
        appliedCoupon = null;
        listDiv.innerHTML = `<div style="text-align: center; color: var(--text-secondary); padding: 2rem 0;">ไม่มีสินค้าในตะกร้า</div>`;
        refreshCartTotalsUI();
        modal.style.display = 'flex';
        lockModalScroll();
        return;
    }

    cart.forEach((item, index) => {
        const qty = Number(item.quantity) || 1;
        const lineTotal = (Number(item.unit_price) || 0) * qty;
        const row = document.createElement('div');
        row.style.display = 'flex';
        row.style.gap = '0.9rem';
        row.style.marginBottom = '1.1rem';
        row.style.borderBottom = '1px solid var(--border-color)';
        row.style.paddingBottom = '1rem';
        row.style.alignItems = 'center';

        let prescHtml = '';
        if (item.prescription) {
            const p = item.prescription;
            prescHtml = `
                <div style="font-size: 0.74rem; background-color: var(--bg-primary); padding: 0.4rem 0.55rem; border-radius: 6px; margin-top: 0.35rem; border: 1px solid var(--border-color);">
                    <strong>ค่าสายตา:</strong> R(OD) SPH ${escapeHtml(p.sphere_right)} CYL ${escapeHtml(p.cylinder_right)} AX ${escapeHtml(p.axis_right)} | L(OS) SPH ${escapeHtml(p.sphere_left)} CYL ${escapeHtml(p.cylinder_left)} AX ${escapeHtml(p.axis_left)} | PD ${escapeHtml(p.pd)}mm
                </div>
            `;
        }
        const indexBadge = item.lens_index && item.lens_index !== '1.56'
            ? `<span style="display:inline-block;margin-left:4px;padding:1px 6px;border-radius:999px;font-size:0.7rem;background:rgba(37,99,235,0.12);color:var(--accent);font-weight:600;">Index ${escapeHtml(item.lens_index)}</span>`
            : '';

        row.innerHTML = `
            <div style="width: 68px; height: 50px; background-color: #ffffff; border: 1px solid var(--border-color); border-radius: 8px; padding: 0.2rem; display: flex; align-items: center; justify-content: center; overflow: hidden; flex-shrink: 0;">
                <img src="${escapeHtml(item.image_url || '/assets/round.svg')}" alt="${escapeHtml(item.name)}" style="max-width: 100%; max-height: 100%; object-fit: contain;">
            </div>
            <div style="flex: 1; min-width: 0;">
                <h4 style="font-size: 0.92rem; font-weight: 600; margin: 0 0 0.2rem 0;">${escapeHtml(item.name)}</h4>
                <p style="font-size: 0.78rem; color: var(--text-secondary); margin: 0;">${escapeHtml(item.lens_type || '')}${indexBadge}</p>
                ${prescHtml}
                <div class="qty-stepper" style="margin-top: 0.5rem;">
                    <button type="button" onclick="updateCartQuantity(${index}, -1)" aria-label="ลดจำนวน">−</button>
                    <span>${qty}</span>
                    <button type="button" onclick="updateCartQuantity(${index}, 1)" aria-label="เพิ่มจำนวน">+</button>
                </div>
            </div>
            <div style="text-align: right; flex-shrink: 0;">
                <div style="font-weight: 700; font-family: var(--font-heading);">${lineTotal.toLocaleString()} ฿</div>
                <button type="button" onclick="removeFromCart(${index})" style="background: none; border: none; color: #e53e3e; font-size: 0.78rem; cursor: pointer; text-decoration: underline; margin-top: 0.3rem;">
                    ลบ
                </button>
            </div>
        `;
        listDiv.appendChild(row);
    });

    refreshCartTotalsUI();
    renderClaimedCouponsInCart();
    modal.style.display = 'flex';
    lockModalScroll();
}

function removeFromCart(index) {
    cart.splice(index, 1);
    updateCartUI();
    openCartModal();
}

let pendingCheckoutDetails = null;

function handleCheckoutClick() {
    if (!currentUser) {
        if (typeof showToast === 'function') {
            showToast('กรุณาเข้าสู่ระบบก่อนทำการสั่งซื้อสินค้าครับ', 'info');
        } else {
            alert('กรุณาเข้าสู่ระบบก่อนทำการสั่งซื้อสินค้าครับ');
        }
        closeModal('cart-modal');
        if (document.getElementById('auth-modal')) {
            openAuthModal('login');
        } else {
            const redirectTarget = encodeURIComponent(window.location.pathname + window.location.search);
            window.location.href = `/login.html?redirect=${redirectTarget}`;
        }
        return;
    }

    if (cart.length === 0) {
        alert('ไม่มีสินค้าในตะกร้า');
        return;
    }

    const formDiv = document.getElementById('shipping-info-form');
    const actionBtn = document.getElementById('checkout-action-btn');

    if (formDiv.style.display === 'none') {
        formDiv.style.display = 'block';
        const shipNameInput = document.getElementById('ship-name');
        if (shipNameInput && !shipNameInput.value && currentUser.name) {
            shipNameInput.value = currentUser.name;
        }
        actionBtn.innerHTML = '<ion-icon name="checkmark-circle-outline"></ion-icon> ยืนยันการสั่งซื้อและชำระเงิน';
        actionBtn.style.backgroundColor = '#2f855a';
        actionBtn.style.borderColor = '#2f855a';
        actionBtn.style.color = '#ffffff';
    } else {
        const shipName = document.getElementById('ship-name').value.trim();
        const shipPhone = document.getElementById('ship-phone').value.trim();
        const shipAddress = document.getElementById('ship-address').value.trim();

        if (!shipName || !shipPhone || !shipAddress) {
            alert('กรุณากรอกข้อมูลและที่อยู่การจัดส่งสินค้าให้ครบถ้วนเพื่อดำเนินการต่อครับ');
            return;
        }

        const paymentRadios = document.getElementsByName('payment-method');
        let selectedPayment = 'COD';
        for (const radio of paymentRadios) {
            if (radio.checked) {
                selectedPayment = radio.value;
                break;
            }
        }

        const totalAmount = getCartNetTotal();

        if (selectedPayment === 'COD') {
            checkoutOrder(shipName, shipPhone, shipAddress, 'COD', null);
        } else {
            pendingCheckoutDetails = { shipName, shipPhone, shipAddress, selectedPayment: 'QRCode', totalAmount };
            closeModal('cart-modal');
            openPaymentModal('QRCode', totalAmount);
        }
    }
}

async function checkoutOrder(shipName, shipPhone, shipAddress, paymentMethod, slipBase64) {
    const itemWithPresc = cart.find(item => item.prescription !== null);
    const prescToSave = itemWithPresc ? itemWithPresc.prescription : null;

    const orderPayload = {
        shipping_name: shipName,
        shipping_phone: shipPhone,
        shipping_address: shipAddress,
        payment_method: paymentMethod,
        slip_image_base64: slipBase64,
        coupon_code: appliedCoupon ? appliedCoupon.code : null,
        items: cart.map(item => ({
            product_id: item.product_id,
            quantity: Number(item.quantity) || 1,
            lens_id: item.lens_id,
            lens_index: item.lens_index || '1.56',
            prescription: item.prescription || null
        })),
        prescription: prescToSave
    };

    try {
        const response = await apiFetch('/api/orders', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(orderPayload)
        });
        const data = await response.json();

        if (data.success) {
            if (paymentMethod === 'COD' || slipBase64 === uploadedSlipBase64) {
                const message = data.status === 'payment_review'
                    ? 'สั่งซื้อสำเร็จและอยู่ระหว่างตรวจสอบการชำระเงิน'
                    : 'สั่งซื้อสำเร็จและอยู่ระหว่างดำเนินการ';
                if (typeof showToast === 'function') showToast(message, 'success');
                else alert(message);
            }
            cart = [];
            appliedCoupon = null;
            updateCartUI();
            closeModal('cart-modal');
            
            const sn = document.getElementById('ship-name');
            const sp = document.getElementById('ship-phone');
            const sa = document.getElementById('ship-address');
            if (sn) sn.value = '';
            if (sp) sp.value = '';
            if (sa) sa.value = '';
            
            if (paymentMethod === 'COD' || slipBase64 === uploadedSlipBase64) {
                openOrdersModal();
            }
            return true;
        } else {
            alert('เกิดข้อผิดพลาดในการสั่งซื้อ: ' + (data.message || 'กรุณาลองใหม่'));
            return false;
        }
    } catch (error) {
        console.error('Checkout error:', error);
        alert('ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์เพื่อดำเนินการสั่งซื้อได้');
        return false;
    }
}

function buildOrderTimelineHtml(status) {
    if (status === 'cancelled') {
        return `<div class="order-timeline-cancelled"><ion-icon name="close-circle-outline"></ion-icon> คำสั่งซื้อนี้ถูกยกเลิกแล้ว</div>`;
    }
    const steps = [
        { key: 'pending', label: 'รับออเดอร์', icon: 'receipt-outline' },
        { key: 'payment_review', label: 'ตรวจชำระเงิน', icon: 'card-outline' },
        { key: 'paid', label: 'ประกอบเลนส์', icon: 'glasses-outline' },
        { key: 'shipped', label: 'จัดส่งแล้ว', icon: 'paper-plane-outline' },
        { key: 'completed', label: 'สำเร็จ', icon: 'checkmark-done-outline' }
    ];
    const orderRank = { pending: 0, payment_review: 1, paid: 2, shipped: 3, completed: 4 };
    const currentIdx = orderRank[status] ?? 0;
    return `
        <div class="order-timeline">
            ${steps.map((step, idx) => {
                const stateClass = idx < currentIdx ? 'done' : (idx === currentIdx ? 'active' : '');
                return `
                    <div class="order-timeline-step ${stateClass}">
                        <div class="timeline-dot"><ion-icon name="${step.icon}"></ion-icon></div>
                        <span>${step.label}</span>
                    </div>
                `;
            }).join('')}
        </div>
    `;
}

async function cancelCustomerOrder(orderId) {
    const confirmed = typeof customConfirm === 'function'
        ? await customConfirm(`ยืนยันยกเลิกคำสั่งซื้อ #${orderId} ใช่หรือไม่? (ระบบจะคืนสต็อกสินค้าอัตโนมัติ)`)
        : confirm(`ยืนยันยกเลิกคำสั่งซื้อ #${orderId} ใช่หรือไม่?`);
    if (!confirmed) return;

    try {
        const res = await apiFetch(`/api/orders/${orderId}/cancel`, { method: 'POST' });
        const data = await res.json();
        if (data.success) {
            if (typeof showToast === 'function') showToast(data.message || 'ยกเลิกคำสั่งซื้อเรียบร้อยแล้ว', 'success');
            openOrdersModal();
        } else {
            alert(data.message || 'ไม่สามารถยกเลิกคำสั่งซื้อได้');
        }
    } catch (_) {
        alert('ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์เพื่อยกเลิกคำสั่งซื้อได้');
    }
}
window.cancelCustomerOrder = cancelCustomerOrder;

function copyTrackingNumber(tracking) {
    if (!tracking) return;
    navigator.clipboard?.writeText(tracking).then(() => {
        if (typeof showToast === 'function') showToast(`คัดลอกเลขพัสดุ ${tracking} แล้ว`, 'success');
    }).catch(() => {});
}
window.copyTrackingNumber = copyTrackingNumber;

async function openOrdersModal() {
    if (!currentUser) return;
    
    const modal = document.getElementById('orders-modal');
    const listDiv = document.getElementById('orders-history-list')
        || document.getElementById('orders-list-content');
    if (!listDiv) {
        console.error('Orders history container was not found');
        return;
    }
    listDiv.innerHTML = '<div style="text-align: center; padding: 2rem;">กำลังโหลดประวัติการสั่งซื้อ...</div>';
    modal.style.display = 'flex';
    lockModalScroll();

    try {
        const res = await apiFetch(`/api/orders/user/${currentUser.id}`);
        const data = await res.json();
        
        if (data.success) {
            listDiv.innerHTML = '';
            
            if (data.orders.length === 0) {
                listDiv.innerHTML = '<div style="text-align: center; color: var(--text-secondary); padding: 2rem;">คุณยังไม่มีประวัติการสั่งซื้อสินค้ากับทางร้าน</div>';
                return;
            }

            const grouped = {};
            data.orders.forEach(row => {
                if (!grouped[row.order_id]) {
                    grouped[row.order_id] = {
                        id: row.order_id,
                        total: row.total_amount,
                        coupon_code: row.coupon_code,
                        discount_amount: row.discount_amount,
                        status: row.status,
                        date: new Date(row.created_at).toLocaleDateString('th-TH'),
                        shipping_name: row.shipping_name,
                        shipping_phone: row.shipping_phone,
                        shipping_address: row.shipping_address,
                        payment_method: row.payment_method,
                        slip_image: row.slip_image,
                        tracking_number: row.tracking_number,
                        items: []
                    };
                }
                let itemImg = row.product_image || row.image_url;
                if (!itemImg || (row.product_name && (row.product_name.includes('Prada') || row.product_id === 23))) {
                    itemImg = '/assets/prada_front.jpg';
                }
                grouped[row.order_id].items.push({
                    name: row.product_name,
                    quantity: row.quantity,
                    lens_type: row.lens_type,
                    lens_index: row.lens_index,
                    prescription: row.prescription,
                    unit_price: row.unit_price,
                    image_url: itemImg
                });
            });

            Object.values(grouped).forEach(order => {
                const card = document.createElement('div');
                card.style.border = '1px solid var(--border-color)';
                card.style.borderRadius = '14px';
                card.style.padding = '1.2rem';
                card.style.backgroundColor = 'var(--bg-secondary)';

                let badgeClass = 'badge-pending';
                let statusText = 'รอดำเนินการ';
                if (order.status === 'paid') {
                    badgeClass = 'badge-paid';
                    statusText = 'ชำระเงินแล้ว / กำลังประกอบเลนส์';
                } else if (order.status === 'payment_review') {
                    statusText = 'รอตรวจสอบการชำระเงิน';
                } else if (order.status === 'shipped') {
                    badgeClass = 'badge-shipped';
                    statusText = 'จัดส่งเรียบร้อย';
                } else if (order.status === 'completed') {
                    badgeClass = 'badge-shipped';
                    statusText = 'สำเร็จ';
                } else if (order.status === 'cancelled') {
                    statusText = 'ยกเลิกแล้ว';
                }

                let slipHtml = '';
                if (order.slip_image) {
                    slipHtml = `<br><strong>หลักฐานการโอนเงิน:</strong> <a href="javascript:void(0)" data-slip-url="${escapeHtml(order.slip_image)}" class="order-slip-link" style="color: #2b6cb0; text-decoration: underline; font-weight: 600; cursor: pointer;">เปิดดูสลิปโอนเงิน</a>`;
                }

                let trackingHtml = '';
                if (order.tracking_number) {
                    const safeTrack = escapeHtml(order.tracking_number);
                    trackingHtml = `<br><strong>เลขพัสดุจัดส่ง:</strong> <span class="order-tracking-badge" data-copy-track="${safeTrack}" title="คลิกเพื่อคัดลอก" style="background-color: #ebf8ff; border: 1px solid #bee3f8; color: #2b6cb0; font-weight: 700; font-family: monospace; padding: 0.15rem 0.5rem; border-radius: 6px; margin-top: 0.25rem; display: inline-flex; align-items: center; gap: 0.3rem; cursor: pointer;"><ion-icon name="paper-plane-outline"></ion-icon> ${safeTrack} <ion-icon name="copy-outline"></ion-icon></span> <a href="https://track.thailandpost.co.th/?trackNumber=${encodeURIComponent(order.tracking_number)}" target="_blank" rel="noopener noreferrer" style="font-size:0.76rem; color:var(--accent); margin-left:4px;">เช็กพัสดุ ↗</a>`;
                }

                let paymentMethodText = 'เก็บเงินปลายทาง (COD)';
                if (order.payment_method === 'BankTransfer') {
                    paymentMethodText = 'โอนผ่านบัญชีธนาคาร';
                } else if (order.payment_method === 'QRCode') {
                    paymentMethodText = 'สแกน QR-code (PromptPay)';
                } else if (order.payment_method === 'CreditCard') {
                    paymentMethodText = 'บัตรเครดิต / เดบิต';
                }

                const couponHtml = order.coupon_code && Number(order.discount_amount) > 0
                    ? `<div style="font-size:0.8rem; color:#16a34a; font-weight:600;">โค้ดส่วนลด ${escapeHtml(order.coupon_code)}: -${Number(order.discount_amount).toLocaleString()} ฿</div>`
                    : '';

                const cancelBtnHtml = order.status === 'pending'
                    ? `<button type="button" onclick="cancelCustomerOrder(${order.id})" class="btn btn-outline" style="padding:0.35rem 0.75rem; font-size:0.78rem; color:#e53e3e; border-color:#feb2b2; border-radius:8px;">ยกเลิกคำสั่งซื้อ</button>`
                    : '';

                card.innerHTML = `
                    <div style="display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid var(--border-color); padding-bottom: 0.6rem; margin-bottom: 0.75rem; flex-wrap: wrap; gap: 0.5rem;">
                        <span style="font-weight: 700;">หมายเลขออเดอร์ #${order.id}</span>
                        <div style="display: flex; gap: 0.5rem; align-items: center;">
                            <span style="font-size: 0.8rem; color: var(--text-secondary);">${order.date}</span>
                            <span class="badge ${badgeClass}" style="padding: 0.25rem 0.55rem; border-radius: 6px; font-size: 0.75rem;">${statusText}</span>
                        </div>
                    </div>
                    ${buildOrderTimelineHtml(order.status)}
                    <div style="display: flex; flex-direction: column; gap: 0.6rem; margin-bottom: 0.8rem;">
                        ${order.items.map(item => `
                            <div style="display: flex; align-items: center; gap: 0.8rem; background: var(--bg-primary); padding: 0.55rem 0.8rem; border-radius: 8px; border: 1px solid var(--border-color);">
                                <div style="width: 50px; height: 38px; background: #ffffff; border-radius: 4px; padding: 2px; display: flex; align-items: center; justify-content: center; overflow: hidden; flex-shrink: 0;">
                                    <img src="${escapeHtml(item.image_url || '/assets/prada_front.jpg')}" alt="${escapeHtml(item.name)}" style="max-width: 100%; max-height: 100%; object-fit: contain;">
                                </div>
                                <div style="flex: 1; min-width: 0;">
                                    <div style="color: var(--text-primary); font-weight: 600; font-size: 0.88rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${escapeHtml(item.name)}</div>
                                    <div style="font-size: 0.78rem; color: var(--text-secondary);">${escapeHtml(item.lens_type || '')}${item.lens_index && item.lens_index !== '1.56' ? ` (Index ${escapeHtml(item.lens_index)})` : ''} <span style="font-weight: 600; color: var(--text-primary);">x${item.quantity}</span></div>
                                    ${item.prescription ? `<div style="font-size:0.72rem;color:var(--accent);margin-top:2px;">ค่าสายตา: R ${escapeHtml(item.prescription.sphere_right)}/${escapeHtml(item.prescription.cylinder_right)} | L ${escapeHtml(item.prescription.sphere_left)}/${escapeHtml(item.prescription.cylinder_left)} | PD ${escapeHtml(item.prescription.pd)}mm</div>` : ''}
                                </div>
                                <div style="font-size: 0.85rem; font-weight: 600; color: var(--text-primary);">
                                    ${parseFloat(item.unit_price * item.quantity).toLocaleString()} ฿
                                </div>
                            </div>
                        `).join('')}
                    </div>
                    <div style="font-size: 0.8rem; color: var(--text-secondary); background-color: var(--bg-primary); padding: 0.65rem; border-radius: 8px; margin-bottom: 0.6rem; line-height: 1.5;">
                        <strong>ที่อยู่จัดส่ง:</strong> ${escapeHtml(order.shipping_name || 'ไม่ระบุ')} (${escapeHtml(order.shipping_phone || 'ไม่ระบุ')})<br>
                        ${escapeHtml(order.shipping_address || 'ไม่ระบุที่อยู่')}<br>
                        <strong>ช่องทางการชำระเงิน:</strong> ${paymentMethodText}
                        ${slipHtml}
                        ${trackingHtml}
                    </div>
                    <div style="display: flex; justify-content: space-between; align-items: center; padding-top: 0.55rem; border-top: 1px solid var(--border-color); margin-top: 0.5rem; flex-wrap: wrap; gap: 0.5rem;">
                        <div>
                            ${couponHtml}
                            ${cancelBtnHtml}
                        </div>
                        <div style="text-align: right;">
                            <span style="font-size: 0.82rem; color: var(--text-secondary); margin-right: 6px;">ยอดรวมทั้งสิ้น:</span>
                            <span style="font-weight: 700; color: var(--accent); font-size: 1.1rem; font-family: var(--font-heading);">${parseFloat(order.total).toLocaleString()} ฿</span>
                        </div>
                    </div>
                `;
                card.querySelectorAll('[data-slip-url]').forEach(el => {
                    el.addEventListener('click', () => viewOrderSlip(el.getAttribute('data-slip-url')));
                });
                card.querySelectorAll('[data-copy-track]').forEach(el => {
                    el.addEventListener('click', () => copyTrackingNumber(el.getAttribute('data-copy-track')));
                });
                listDiv.appendChild(card);
            });

        } else {
            listDiv.innerHTML = '<div style="text-align: center; color: red; padding: 2rem;">ไม่สามารถโหลดประวัติการสั่งซื้อได้</div>';
        }
    } catch (err) {
        console.error(err);
        listDiv.innerHTML = '<div style="text-align: center; color: red; padding: 2rem;">เกิดข้อผิดพลาดในการดึงข้อมูล</div>';
    }
}

function copyBankAccount() {
    const accNo = document.getElementById('bank-acc-no').innerText;
    navigator.clipboard.writeText(accNo.replace(/-/g, '')).then(() => {
        alert('คัดลอกเลขที่บัญชี กสิกรไทย 157-1-2-6845-7 เรียบร้อยแล้ว! (คัดลอกแบบลบขีดกลางออก เพื่อให้คุณนำไปวางในแอปธนาคารได้ทันทีครับ)');
    }).catch(err => {
        console.error('Copy failed:', err);
    });
}

function togglePaymentDetails() {
    const paymentRadios = document.getElementsByName('payment-method');
    let selected = 'COD';
    for (const radio of paymentRadios) {
        if (radio.checked) {
            selected = radio.value;
            break;
        }
    }
    
    const codLabel = document.getElementById('pay-method-cod-label');
    const qrLabel = document.getElementById('pay-method-qr-label');
    if (codLabel && qrLabel) {
        if (selected === 'COD') {
            codLabel.style.borderColor = 'var(--accent)';
            qrLabel.style.borderColor = 'var(--border-color)';
        } else {
            qrLabel.style.borderColor = 'var(--accent)';
            codLabel.style.borderColor = 'var(--border-color)';
        }
    }
}
window.togglePaymentDetails = togglePaymentDetails;

function previewSlipImage(event) {
    const file = event.target.files && event.target.files[0];
    const previewContainer = document.getElementById('slip-preview-container');
    const previewImg = document.getElementById('slip-preview');
    
    if (!file) {
        uploadedSlipBase64 = null;
        if (previewContainer) previewContainer.style.display = 'none';
        if (previewImg) previewImg.src = '';
        return;
    }
    
    const reader = new FileReader();
    reader.onload = function(e) {
        uploadedSlipBase64 = e.target.result;
        if (previewImg) previewImg.src = uploadedSlipBase64;
        if (previewContainer) previewContainer.style.display = 'block';
    };
    reader.readAsDataURL(file);
}
window.previewSlipImage = previewSlipImage;

function handleSlipUpload(event) {
    previewSlipImage(event);
}
window.handleSlipUpload = handleSlipUpload;

// Helper: Modal Scroll Locking (iOS, iPadOS, Mobile & Desktop)
let savedScrollY = 0;
let isScrollLocked = false;

function lockModalScroll() {
    if (isScrollLocked) return;
    savedScrollY = window.pageYOffset || document.documentElement.scrollTop || document.body.scrollTop || 0;

    document.documentElement.classList.add('modal-locked');
    document.body.classList.add('modal-locked');

    // Freeze body position on iOS Safari / iPad / Mobile to completely prevent background scroll
    document.body.style.top = `-${savedScrollY}px`;
    document.body.style.position = 'fixed';
    document.body.style.width = '100%';
    document.body.style.left = '0';
    document.body.style.right = '0';
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';

    isScrollLocked = true;
}
window.lockModalScroll = lockModalScroll;

function unlockModalScroll() {
    // Only unlock if NO modal is currently visible
    const anyModalOpen = Array.from(document.querySelectorAll('.modal, .ar-3d-modal-wrapper')).some(m => {
        return m.style.display && m.style.display !== 'none';
    });
    if (anyModalOpen) {
        return; // Another modal is still open, keep locked
    }

    if (!isScrollLocked) return;

    document.documentElement.classList.remove('modal-locked');
    document.body.classList.remove('modal-locked');

    document.body.style.position = '';
    document.body.style.top = '';
    document.body.style.width = '';
    document.body.style.left = '';
    document.body.style.right = '';
    document.body.style.overflow = '';
    document.documentElement.style.overflow = '';

    isScrollLocked = false;
    window.scrollTo(0, savedScrollY);
}
window.unlockModalScroll = unlockModalScroll;

// Helper: Open Modal with automatic scroll freeze
function openModal(modalId) {
    const el = document.getElementById(modalId);
    if (el) {
        el.style.display = 'flex';
        lockModalScroll();
    }
}
window.openModal = openModal;

// Helper: Close Modals
function closeModal(modalId) {
    const el = document.getElementById(modalId);
    if (el) el.style.display = 'none';
    unlockModalScroll();
}
window.closeModal = closeModal;

// Close modal when clicking outside (on backdrop)
window.addEventListener('click', function(event) {
    const modals = document.querySelectorAll('.modal');
    modals.forEach(modal => {
        if (event.target === modal) {
            modal.style.display = 'none';
            unlockModalScroll();
        }
    });
});

// Prevent background touch scrolling on iOS/iPad when touching modal backdrop
document.addEventListener('touchmove', function(e) {
    if (isScrollLocked) {
        const scrollable = e.target.closest('.modal-content, .ar-3d-modal-content');
        if (!scrollable) {
            e.preventDefault();
        }
    }
}, { passive: false });

// Auto-sync scroll lock with any active modal
document.addEventListener('DOMContentLoaded', () => {
    const checkModals = () => {
        const anyModalOpen = Array.from(document.querySelectorAll('.modal, .ar-3d-modal-wrapper')).some(m => {
            return m.style.display && m.style.display !== 'none';
        });
        if (anyModalOpen) {
            lockModalScroll();
        } else {
            unlockModalScroll();
        }
    };

    const modalObserver = new MutationObserver(checkModals);
    document.querySelectorAll('.modal, .ar-3d-modal-wrapper').forEach(modal => {
        modalObserver.observe(modal, { attributes: true, attributeFilter: ['style', 'class'] });
    });
});

// ==========================================
// AUTOMATIC IMAGE SLIDESHOW (CAROUSEL)
// ==========================================
let currentSlide = 0;
const totalSlides = 3;
let slideshowInterval;

function initSlideshow() {
    const container = document.querySelector('.slides-container');
    const dots = document.querySelectorAll('.dot');
    if (!container || dots.length === 0) return;

    // Start auto slide every 4 seconds
    slideshowInterval = setInterval(() => {
        currentSlide = (currentSlide + 1) % totalSlides;
        updateSlidePosition(container, dots);
    }, 4000);
}

function setSlide(index) {
    // Reset interval when user clicks manually to avoid fast double-skipping
    clearInterval(slideshowInterval);
    
    currentSlide = index;
    const container = document.querySelector('.slides-container');
    const dots = document.querySelectorAll('.dot');
    
    if (container && dots.length > 0) {
        updateSlidePosition(container, dots);
        // Restart interval
        slideshowInterval = setInterval(() => {
            currentSlide = (currentSlide + 1) % totalSlides;
            updateSlidePosition(container, dots);
        }, 4000);
    }
}

function updateSlidePosition(container, dots) {
    // Translate the container: Slide 0 = 0%, Slide 1 = -33.3333%, Slide 2 = -66.6666%
    const offset = currentSlide * 33.3333;
    container.style.transform = `translateX(-${offset}%)`;
    
    // Update active dots
    dots.forEach((dot, idx) => {
        dot.style.opacity = idx === currentSlide ? '1' : '0.5';
    });
}

// ==========================================================================
// PREMIUM UX/UI UPGRADES: THEMING, SCROLL EFFECTS, ACCORDION, SIMULATOR, TILT
// ==========================================================================

// 1. Theme Configuration (Dark / Light Mode)
function initTheme() {
    const savedTheme = localStorage.getItem('baan_waenta_theme') || 'light';
    document.documentElement.setAttribute('data-theme', savedTheme);
    updateThemeIcon(savedTheme);
}

function toggleTheme() {
    const currentTheme = document.documentElement.getAttribute('data-theme') || 'light';
    const newTheme = currentTheme === 'light' ? 'dark' : 'light';
    
    document.documentElement.setAttribute('data-theme', newTheme);
    localStorage.setItem('baan_waenta_theme', newTheme);
    updateThemeIcon(newTheme);
}

function updateThemeIcon(theme) {
    const themeIcons = document.querySelectorAll('#theme-icon, .theme-icon-indicator');
    themeIcons.forEach(icon => {
        if (theme === 'dark') {
            icon.setAttribute('name', 'sunny-outline');
        } else {
            icon.setAttribute('name', 'moon-outline');
        }
    });
}

function toggleMobileCategoryMenu(event) {
    if (event) event.stopPropagation();
    const menu = document.getElementById('mobile-cat-dropdown-menu');
    if (menu) {
        menu.classList.toggle('show');
    }
}

function closeMobileCategoryMenu() {
    const menu = document.getElementById('mobile-cat-dropdown-menu');
    if (menu) {
        menu.classList.remove('show');
    }
}

document.addEventListener('click', (e) => {
    if (!e.target.closest('.mobile-dropdown-container')) {
        closeMobileCategoryMenu();
    }
});

window.toggleMobileCategoryMenu = toggleMobileCategoryMenu;
window.closeMobileCategoryMenu = closeMobileCategoryMenu;

// 2. Scroll Progress & Floating Back-to-Top Button
function initScrollEffects() {
    window.addEventListener('scroll', () => {
        // Scroll Progress Bar calculation
        const scrollBar = document.getElementById('scroll-progress');
        if (scrollBar) {
            const winScroll = document.body.scrollTop || document.documentElement.scrollTop;
            const height = document.documentElement.scrollHeight - document.documentElement.clientHeight;
            const scrolled = height > 0 ? (winScroll / height) * 100 : 0;
            scrollBar.style.width = scrolled + "%";
        }

        // Back-to-Top Button display toggle
        const backToTopBtn = document.getElementById('back-to-top-btn');
        if (backToTopBtn) {
            if (document.body.scrollTop > 300 || document.documentElement.scrollTop > 300) {
                backToTopBtn.classList.add('show');
            } else {
                backToTopBtn.classList.remove('show');
            }
        }
    });
}

function scrollToTop() {
    window.scrollTo({
        top: 0,
        behavior: 'smooth'
    });
}

// 3. Interactive FAQ Accordion
function toggleFaq(element) {
    const faqItem = element.parentElement;
    const isActive = faqItem.classList.contains('active');

    // Close all other FAQ items first for Accordion behavior
    const allItems = document.querySelectorAll('.faq-item');
    allItems.forEach(item => {
        item.classList.remove('active');
    });

    if (!isActive) {
        faqItem.classList.add('active');
    }
}

// 4. 3D Tilt Effect for Customer Review Cards
function handleTilt(e, card) {
    const cardRect = card.getBoundingClientRect();
    const cardWidth = cardRect.width;
    const cardHeight = cardRect.height;
    
    // Mouse coordinates relative to card center
    const mouseX = e.clientX - cardRect.left - cardWidth / 2;
    const mouseY = e.clientY - cardRect.top - cardHeight / 2;
    
    // Calculate rotation angles (max 12 degrees)
    const rotateX = -(mouseY / (cardHeight / 2)) * 12;
    const rotateY = (mouseX / (cardWidth / 2)) * 12;
    
    // Apply 3D transformations
    card.style.transform = `perspective(1000px) rotateX(${rotateX}deg) rotateY(${rotateY}deg) scale3d(1.02, 1.02, 1.02)`;
}

function resetTilt(card) {
    card.style.transform = 'perspective(1000px) rotateX(0deg) rotateY(0deg) scale3d(1, 1, 1)';
}

// 5. Interactive Lens Simulator Logic
function updateLensSimulation(lensValue) {
    const tintOverlay = document.getElementById('lens-sim-tint');
    const blueBeam = document.getElementById('lens-sim-blue-beam');
    const blockedLabel = document.getElementById('lens-sim-blocked-label');
    const simText = document.getElementById('lens-sim-text');
    const sliderGroup = document.getElementById('lens-sim-slider-group');
    const uvSlider = document.getElementById('lens-uv-slider');
    const bgImage = document.getElementById('lens-sim-bg');

    if (!tintOverlay || !blueBeam || !simText || !sliderGroup) return;

    // Reset default states
    tintOverlay.style.backgroundColor = 'rgba(0, 0, 0, 0)';
    blueBeam.style.opacity = '0';
    blockedLabel.style.opacity = '0';
    sliderGroup.style.display = 'none';
    if (bgImage) bgImage.style.filter = 'brightness(1.05)';

    switch(lensValue) {
        case 1: // Normal Lens
            simText.innerText = "เลนส์ธรรมดา (Normal Lens) : รับภาพปกติทั่วไป";
            if (bgImage) bgImage.src = '/assets/model1.jpg';
            break;
        case 2: // Blue Block Lens
            // Amber tint overlay and sepia photo warming effect (subtle/natural warming)
            tintOverlay.style.backgroundColor = 'rgba(217, 119, 6, 0.07)';
            blueBeam.style.opacity = '1';
            blockedLabel.style.opacity = '1';
            if (bgImage) {
                bgImage.style.filter = 'sepia(0.20) saturate(1.1) brightness(1.01)';
                bgImage.src = '/assets/model2.jpg';
            }
            simText.innerText = "เลนส์กรองแสงสีฟ้า : ตัดแสงสีฟ้า 95% ปกป้องสายตา";
            break;
        case 3: // Photochromic Auto Lens
            sliderGroup.style.display = 'flex';
            if (bgImage) bgImage.src = '/assets/model3.jpg';
            if (uvSlider) {
                uvSlider.value = 0; // reset
                updateLensSimulationSlider(0);
            }
            break;
    }
}

function updateLensSimulationSlider(uvValue) {
    const tintOverlay = document.getElementById('lens-sim-tint');
    const simText = document.getElementById('lens-sim-text');
    const bgImage = document.getElementById('lens-sim-bg');

    if (!tintOverlay || !simText) return;

    const parsedVal = parseInt(uvValue);
    
    // Darken lens based on UV intensity slider (from transparent to very dark sunglasses tint)
    const opacityFactor = (parsedVal / 100) * 0.85; // max opacity 0.85 (very dark sunglasses filter)
    tintOverlay.style.backgroundColor = `rgba(26, 27, 30, ${opacityFactor})`;
    
    // Dim the background significantly as the lens gets darker (heavy sun glass effect)
    if (bgImage) {
        const brightnessFactor = 1.05 - (parsedVal / 100) * 0.40; // drop brightness to 0.40 for strong sunlight filtering
        bgImage.style.filter = `brightness(${brightnessFactor})`;
    }

    if (parsedVal === 0) {
        simText.innerText = "เลนส์ปรับแสงออโต้ : ในร่มเลนส์ใสเคลียร์";
    } else {
        simText.innerText = `เลนส์เข้มขึ้นเป็นเลนส์กันแดด (UV ${parsedVal}% • ปรับความเข้มระดับพอเหมาะ)`;
    }
}

function togglePrescriptionFields() {
    const chk = document.getElementById('enter-presc-check');
    const fields = document.getElementById('prescription-fields');
    if (chk && fields) {
        fields.style.display = chk.checked ? 'block' : 'none';
    }
}
window.togglePrescriptionFields = togglePrescriptionFields;

// ==========================================
// CUSTOMER REVIEWS DYNAMIC SYSTEM
// ==========================================
async function loadAndRenderReviews() {
    try {
        const res = await apiFetch('/api/reviews');
        const data = await res.json();
        if (data.success) {
            renderReviewsGrid(data.reviews);
        }
    } catch (error) {
        console.error('Error fetching reviews:', error);
    }
}

function renderReviewsGrid(reviews) {
    const grid = document.getElementById('reviews-list-grid');
    if (!grid) return;
    grid.innerHTML = '';
    
    reviews.forEach((rev, idx) => {
        // Generate stars
        let starsHtml = '';
        for (let i = 1; i <= 5; i++) {
            if (i <= rev.rating) {
                starsHtml += '<ion-icon name="star"></ion-icon>';
            } else {
                starsHtml += '<ion-icon name="star-outline"></ion-icon>';
            }
        }
        
        const card = document.createElement('div');
        card.className = 'review-card';
        card.setAttribute('data-aos', 'fade-up');
        card.setAttribute('data-aos-delay', (idx % 3) * 100);
        
        // Bind tilt effects
        card.addEventListener('mousemove', (e) => handleTilt(e, card));
        card.addEventListener('mouseleave', () => resetTilt(card));
        
        card.innerHTML = `
            <div class="review-stars" style="color: #f6ad55; display: flex; gap: 0.2rem; margin-bottom: 1rem;">
                ${starsHtml}
            </div>
            <p class="review-text" style="font-size: 0.92rem; line-height: 1.6; font-style: italic; margin-bottom: 1.5rem;">
                "${escapeHtml(rev.comment)}"
            </p>
            <div class="review-user" style="display: flex; align-items: center; gap: 0.8rem;">
                <div class="review-avatar" style="width: 40px; height: 40px; border-radius: 50%; flex-shrink: 0; background-color: var(--text-primary); color: var(--bg-primary); display: flex; align-items: center; justify-content: center; font-size: 1.2rem; border: 1px solid var(--border-color); transition: background-color 0.3s ease, color 0.3s ease; overflow: hidden;">
                    ${rev.avatar_url 
                        ? `<img src="${escapeHtml(rev.avatar_url)}" style="width: 100%; height: 100%; object-fit: cover;" referrerpolicy="no-referrer">`
                        : '<ion-icon name="person"></ion-icon>'
                    }
                </div>
                <div class="review-details">
                    <div style="display:flex; align-items:center; gap:0.45rem; flex-wrap:wrap; margin-bottom:0.25rem;">
                        <h5 style="margin: 0; font-size: 0.95rem; font-weight: 600;">${escapeHtml(rev.user_name)}</h5>
                        ${rev.verified_purchase ? '<span class="verified-badge"><ion-icon name="checkmark-circle"></ion-icon> ผู้ซื้อจริง</span>' : ''}
                    </div>
                    <span style="font-size: 0.75rem; color: var(--text-secondary); display: block;">${escapeHtml(rev.product_name || 'แว่นตาทั่วไป')}</span>
                </div>
            </div>
        `;
        grid.appendChild(card);
    });
}

function populateReviewProductSelect() {
    const select = document.getElementById('review-product-select');
    if (!select) return;
    select.innerHTML = '<option value="แว่นตาทั่วไป">-- เลือกแว่นตาที่สั่งซื้อ --</option>';
    allProducts.forEach(p => {
        const opt = document.createElement('option');
        opt.value = p.name;
        opt.innerText = p.name;
        select.appendChild(opt);
    });
}

function setFormRating(rating) {
    document.getElementById('review-rating-value').value = rating;
    const stars = document.querySelectorAll('.star-rating-selector .form-star');
    stars.forEach((star, idx) => {
        if (idx < rating) {
            star.setAttribute('name', 'star');
            star.style.color = '#f6ad55';
        } else {
            star.setAttribute('name', 'star-outline');
            star.style.color = '#cbd5e0';
        }
    });
}

async function submitReview(e) {
    e.preventDefault();
    if (!currentUser) return alert('กรุณาเข้าสู่ระบบก่อนแสดงความคิดเห็น');
    
    const rating = parseInt(document.getElementById('review-rating-value').value) || 5;
    const comment = document.getElementById('review-comment').value.trim();
    const productSelect = document.getElementById('review-product-select');
    const product_name = productSelect ? productSelect.value : 'แว่นตาทั่วไป';
    
    if (!comment) return alert('กรุณากรอกข้อความรีวิว');
    
    try {
        const res = await apiFetch('/api/reviews', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                rating,
                comment,
                product_name
            })
        });
        const data = await res.json();
        if (data.success) {
            alert('บันทึกความเห็นของคุณเรียบร้อยแล้ว ขอบคุณสำหรับรีวิวครับ!');
            document.getElementById('review-comment').value = '';
            if (productSelect) productSelect.value = 'แว่นตาทั่วไป';
            setFormRating(5);
            loadAndRenderReviews();
        } else {
            alert(data.error || 'เกิดข้อผิดพลาดในการบันทึกความคิดเห็น');
        }
    } catch (err) {
        console.error('Error submitting review:', err);
        alert('ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ได้');
    }
}

function openUserProfileModal() {
    if (!currentUser) return;
    
    toggleProfileEdit(false);
    
    // Set avatar with hover upload icon layer
    const avatarContainer = document.getElementById('profile-avatar-container');
    if (avatarContainer) {
        avatarContainer.innerHTML = (currentUser.avatar_url 
            ? `<img src="${escapeHtml(currentUser.avatar_url)}" style="width: 100%; height: 100%; object-fit: cover;" referrerpolicy="no-referrer">`
            : `<ion-icon name="person-outline" style="color: var(--bg-primary);"></ion-icon>`) + `
            <div class="avatar-hover-overlay" style="position: absolute; top: 0; left: 0; width: 100%; height: 100%; background-color: rgba(0, 0, 0, 0.5); color: #fff; display: flex; flex-direction: column; align-items: center; justify-content: center; font-size: 0.7rem; opacity: 0; transition: opacity 0.2s ease;">
                <ion-icon name="camera-outline" style="font-size: 1.4rem; margin-bottom: 0.15rem;"></ion-icon>
                เปลี่ยนรูป
            </div>`;
    }
    
    // Set text details
    document.getElementById('profile-name').innerText = currentUser.name;
    document.getElementById('profile-username').innerText = currentUser.username || currentUser.name.split(' ')[0];
    document.getElementById('profile-email').innerText = currentUser.email || 'ไม่ได้ระบุ';
    
    const roleSpan = document.getElementById('profile-role');
    if (roleSpan) {
        if (currentUser.role === 'admin') {
            roleSpan.innerText = 'ผู้ดูแลระบบ (Admin)';
            roleSpan.style.color = '#c53030';
            roleSpan.style.backgroundColor = '#fed7d7';
        } else {
            roleSpan.innerText = 'ลูกค้าทั่วไป (Customer)';
            roleSpan.style.color = '#2b6cb0';
            roleSpan.style.backgroundColor = '#ebf8ff';
        }
    }
    
    // Open modal
    const modal = document.getElementById('profile-modal');
    if (modal) {
        modal.style.display = 'flex';
        lockModalScroll();
    }
}

function triggerAvatarUpload() {
    const fileInput = document.getElementById('avatar-file-input');
    if (fileInput) fileInput.click();
}

async function handleAvatarFileChange(e) {
    const file = e.target.files[0];
    if (!file) return;
    
    const reader = new FileReader();
    reader.onload = async function(event) {
        const base64Data = event.target.result;
        
        const avatarContainer = document.getElementById('profile-avatar-container');
        const originalHTML = avatarContainer.innerHTML;
        avatarContainer.innerHTML = `<div style="font-size: 0.8rem; color: #fff; background-color: rgba(0,0,0,0.5); width: 100%; height: 100%; display: flex; align-items: center; justify-content: center;">อัปโหลด...</div>`;
        
        try {
            const res = await apiFetch('/api/auth/update-avatar', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    avatar_data: base64Data
                })
            });
            const data = await res.json();
            
            if (data.success) {
                currentUser.avatar_url = data.avatar_url;
                await checkLoginStatus();
                
                // Re-render modal avatar
                avatarContainer.innerHTML = `<img src="${data.avatar_url}" style="width: 100%; height: 100%; object-fit: cover;" referrerpolicy="no-referrer">
                    <div class="avatar-hover-overlay" style="position: absolute; top: 0; left: 0; width: 100%; height: 100%; background-color: rgba(0, 0, 0, 0.5); color: #fff; display: flex; flex-direction: column; align-items: center; justify-content: center; font-size: 0.7rem; opacity: 0; transition: opacity 0.2s ease;">
                        <ion-icon name="camera-outline" style="font-size: 1.4rem; margin-bottom: 0.15rem;"></ion-icon>
                        เปลี่ยนรูป
                    </div>`;
                
                // Refresh home reviews if present
                if (document.getElementById('reviews-list-grid')) {
                    loadAndRenderReviews();
                }
                
                alert('เปลี่ยนรูปโปรไฟล์ของคุณสำเร็จแล้ว!');
            } else {
                alert(data.message || 'เกิดข้อผิดพลาดในการบันทึกรูปโปรไฟล์');
                avatarContainer.innerHTML = originalHTML;
            }
        } catch (err) {
            console.error('Update avatar error:', err);
            alert('ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์เพื่ออัปเดตรูปโปรไฟล์ได้');
            avatarContainer.innerHTML = originalHTML;
        }
    };
    reader.readAsDataURL(file);
}

function toggleProfileEdit(isEdit) {
    const nameSpan = document.getElementById('profile-name');
    const nameInput = document.getElementById('edit-profile-name');
    const usernameSpan = document.getElementById('profile-username');
    const usernameInput = document.getElementById('edit-profile-username');
    
    const viewActions = document.getElementById('profile-view-actions');
    const editActions = document.getElementById('profile-edit-actions');
    const logoutBtn = document.getElementById('profile-logout-btn');
    
    if (isEdit) {
        // Switch to edit mode
        nameSpan.style.display = 'none';
        nameInput.style.display = 'block';
        nameInput.value = currentUser.name;
        
        usernameSpan.style.display = 'none';
        usernameInput.style.display = 'block';
        usernameInput.value = currentUser.username || currentUser.name;
        
        viewActions.style.display = 'none';
        editActions.style.display = 'flex';
        logoutBtn.style.display = 'none';
    } else {
        // Switch to view mode
        nameSpan.style.display = 'block';
        nameInput.style.display = 'none';
        
        usernameSpan.style.display = 'block';
        usernameInput.style.display = 'none';
        
        viewActions.style.display = 'flex';
        editActions.style.display = 'none';
        logoutBtn.style.display = 'block';
    }
}

async function saveProfileChanges() {
    const newName = document.getElementById('edit-profile-name').value.trim();
    const newUsername = document.getElementById('edit-profile-username').value.trim();
    
    if (!newName || !newUsername) {
        alert('กรุณากรอกข้อมูลให้ครบถ้วน');
        return;
    }
    
    try {
        const res = await apiFetch('/api/auth/update-profile', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                name: newName,
                username: newUsername
            })
        });
        const data = await res.json();
        
        if (data.success) {
            currentUser = data.user;
            await checkLoginStatus();
            
            document.getElementById('profile-name').innerText = newName;
            document.getElementById('profile-username').innerText = newUsername;
            
            // Switch back to view mode
            toggleProfileEdit(false);
            
            // Refresh home page reviews if present to show updated name
            if (document.getElementById('reviews-list-grid')) {
                loadAndRenderReviews();
            }
            
            alert('อัปเดตข้อมูลโปรไฟล์เรียบร้อยแล้ว!');
        } else {
            alert(data.message || 'เกิดข้อผิดพลาดในการอัปเดตข้อมูล');
        }
    } catch (err) {
        console.error('Error updating profile:', err);
        alert('ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์เพื่ออัปเดตข้อมูลโปรไฟล์ได้');
    }
}

// ==========================================
// PASSWORD STRENGTH INTERACTIVE INDICATOR
// ==========================================
function initPasswordStrengthListener() {
    const passwordInput = document.getElementById('auth-password');
    if (passwordInput) {
        passwordInput.addEventListener('input', handlePasswordInput);
    }
}

function handlePasswordInput(e) {
    if (currentAuthMode !== 'register') return;
    
    const value = e.target.value;
    const label = document.getElementById('strength-label');
    const commonWarning = document.getElementById('common-warning');
    const ruleLength = document.getElementById('rule-length');
    const ruleCase = document.getElementById('rule-case');
    const ruleDigitSymbol = document.getElementById('rule-digit-symbol');
    const bars = document.querySelectorAll('.strength-bar');
    
    if (!value) {
        if (label) label.innerText = 'ความปลอดภัย: ว่างเปล่า';
        if (commonWarning) commonWarning.style.display = 'none';
        resetRulesUI();
        resetBarsUI();
        return;
    }
    
    // 1. Evaluate rules based on user customization
    const hasLength = value.length >= 8;
    const hasCase = /[a-z]/.test(value) && /[A-Z]/.test(value);
    const hasDigitSymbol = /\d/.test(value) || /[!-/:-@[-`{-~]/.test(value);
    
    updateRuleItem(ruleLength, hasLength);
    updateRuleItem(ruleCase, hasCase);
    updateRuleItem(ruleDigitSymbol, hasDigitSymbol);
    
    // 2. Check common sequential/repeated patterns
    const COMMON_PASSWORDS = /^(?:password|passw0rd|qwerty|letmein|welcome|admin|iloveyou|monkey|dragon|abc123|111111|123123|123456)/i;
    const REPEATED_CHARS = /(.)\1{3,}/;
    const SEQUENTIAL_CHARS = /(?:0123|1234|2345|3456|4567|5678|6789|abcd|bcde|cdef|defg|qwer|wert|erty|asdf)/i;
    
    const isGuessable = COMMON_PASSWORDS.test(value) || REPEATED_CHARS.test(value) || SEQUENTIAL_CHARS.test(value);
    
    // 3. Calculate Score
    let score = 0;
    if (isGuessable) {
        score = 1;
        if (commonWarning) commonWarning.style.display = 'inline';
    } else {
        if (commonWarning) commonWarning.style.display = 'none';
        let passed = 0;
        if (hasLength) passed++;
        if (hasCase) passed++;
        if (hasDigitSymbol) passed++;
        score = 1 + passed; // Score ranges from 1 to 4
    }
    
    // 4. Update Bars & Labels
    const labels = ["ว่างเปล่า", "เสี่ยงมาก (คาดเดาง่าย)", "อ่อน", "ปานกลาง", "ปลอดภัยสูง"];
    if (label) label.innerText = `ความปลอดภัย: ${labels[score]}`;
    
    // Define bar colors (1 -> red, 2 -> orange-red, 3 -> amber/yellow, 4 -> green)
    let barColor = 'var(--border-color)';
    if (score === 1) barColor = '#ef4444';
    else if (score === 2) barColor = '#f87171';
    else if (score === 3) barColor = '#f59e0b';
    else if (score === 4) barColor = '#10b981';
    
    bars.forEach((bar, index) => {
        if (index < score) {
            bar.style.backgroundColor = barColor;
        } else {
            bar.style.backgroundColor = 'var(--border-color)';
        }
    });
}

function updateRuleItem(element, isMet) {
    if (!element) return;
    const icon = element.querySelector('ion-icon');
    if (isMet) {
        element.style.color = '#10b981'; // Green text
        if (icon) {
            icon.setAttribute('name', 'checkmark-circle');
            icon.style.color = '#10b981';
        }
    } else {
        element.style.color = 'var(--text-secondary)';
        if (icon) {
            icon.setAttribute('name', 'ellipse-outline');
            icon.style.color = 'var(--text-secondary)';
        }
    }
}

function resetRulesUI() {
    const rules = ['rule-length', 'rule-case', 'rule-digit-symbol'];
    rules.forEach(id => {
        const el = document.getElementById(id);
        updateRuleItem(el, false);
    });
}function resetBarsUI() {
    const bars = document.querySelectorAll('.strength-bar');
    bars.forEach(bar => {
        bar.style.backgroundColor = 'var(--border-color)';
    });
}

function openPaymentModal(paymentMethod, totalAmount) {
    const modal = document.getElementById('payment-modal');
    if (!modal) return;
    modal.style.display = 'flex';
    lockModalScroll();
    
    // Reset any previous slip uploads
    uploadedSlipBase64 = null;
    const slipInput1 = document.getElementById('payment-slip');
    if (slipInput1) slipInput1.value = '';
    const slipInput2 = document.getElementById('slip-file-input');
    if (slipInput2) slipInput2.value = '';
    const previewContainer = document.getElementById('slip-preview-container');
    if (previewContainer) previewContainer.style.display = 'none';
    const previewImg = document.getElementById('slip-preview');
    if (previewImg) previewImg.src = '';

    const amountLabel = document.getElementById('pay-amount-label');
    if (amountLabel) amountLabel.innerText = Number(totalAmount).toLocaleString();
    
    const qrAmountSub = document.getElementById('pay-qr-amount-sub');
    if (qrAmountSub) qrAmountSub.innerText = Number(totalAmount).toLocaleString();

    const gatewayContent = document.getElementById('pay-gateway-content');
    if (gatewayContent) gatewayContent.style.display = 'block';

    const processingScreen = document.getElementById('pay-processing');
    if (processingScreen) processingScreen.style.display = 'none';

    const successScreen = document.getElementById('pay-success');
    if (successScreen) successScreen.style.display = 'none';

    const qrImg = document.getElementById('pay-promptpay-qr');
    if (qrImg) {
        qrImg.src = `https://promptpay.io/${MERCHANT_PROMPTPAY_ID}/${totalAmount}.png`;
    }
}
window.openPaymentModal = openPaymentModal;

function copyPromptPayNumber() {
    navigator.clipboard.writeText('0989687435').then(() => {
        if (typeof showToast === 'function') {
            showToast('คัดลอกเบอร์พร้อมเพย์ 098-968-7435 แล้ว', 'success');
        } else {
            alert('คัดลอกเบอร์พร้อมเพย์ 098-968-7435 แล้วครับ');
        }
    }).catch(() => {
        alert('เบอร์พร้อมเพย์: 0989687435');
    });
}
window.copyPromptPayNumber = copyPromptPayNumber;

async function confirmQRPayment() {
    if (!pendingCheckoutDetails) return;

    // Enforce that customer has attached real slip image
    if (!uploadedSlipBase64) {
        alert('กรุณาแนบรูปภาพสลิปหลักฐานการโอนเงินก่อนยืนยันคำสั่งซื้อครับ');
        return;
    }

    const gatewayContent = document.getElementById('pay-gateway-content');
    const processingScreen = document.getElementById('pay-processing');
    const successScreen = document.getElementById('pay-success');

    if (gatewayContent) gatewayContent.style.display = 'none';
    if (processingScreen) processingScreen.style.display = 'block';

    setTimeout(async () => {
        const success = await checkoutOrder(
            pendingCheckoutDetails.shipName,
            pendingCheckoutDetails.shipPhone,
            pendingCheckoutDetails.shipAddress,
            'QRCode',
            uploadedSlipBase64
        );

        if (success) {
            if (processingScreen) processingScreen.style.display = 'none';
            if (successScreen) successScreen.style.display = 'block';

            setTimeout(() => {
                closeModal('payment-modal');
                openOrdersModal();
            }, 1800);
        } else {
            alert('เกิดข้อผิดพลาดในการบันทึกคำสั่งซื้อ กรุณาลองใหม่อีกครั้ง');
            if (processingScreen) processingScreen.style.display = 'none';
            if (gatewayContent) gatewayContent.style.display = 'block';
        }
    }, 800);
}
window.confirmQRPayment = confirmQRPayment;
window.simulateQRSuccess = confirmQRPayment;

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

function formatCardNumber(input) {
    let value = input.value.replace(/\s+/g, '').replace(/[^0-9]/gi, '');
    let matches = value.match(/\d{4,16}/g);
    let match = (matches && matches[0]) || '';
    let parts = [];

    for (let i = 0, len = match.length; i < len; i += 4) {
        parts.push(match.substring(i, i + 4));
    }

    if (parts.length > 0) {
        input.value = parts.join(' ');
    } else {
        input.value = value;
    }
}

function formatExpiry(input) {
    let value = input.value.replace(/\s+/g, '').replace(/[^0-9]/gi, '');
    if (value.length >= 2) {
        input.value = value.substring(0, 2) + '/' + value.substring(2, 4);
    } else {
        input.value = value;
    }
}

function updateCardPreview() {
    const holderInput = document.getElementById('card-holder-name');
    const numberInput = document.getElementById('card-number');
    const expiryInput = document.getElementById('card-expiry');

    const previewName = document.getElementById('preview-card-name');
    const previewNumber = document.getElementById('preview-card-number');
    const previewExpiry = document.getElementById('preview-card-expiry');
    const previewLogo = document.getElementById('preview-card-logo');

    previewName.innerText = holderInput.value.trim() ? holderInput.value.toUpperCase() : 'CARDHOLDER NAME';
    previewNumber.innerText = numberInput.value.trim() ? numberInput.value : '•••• •••• •••• ••••';
    previewExpiry.innerText = expiryInput.value.trim() ? expiryInput.value : 'MM/YY';

    const firstDigit = numberInput.value.replace(/\s+/g, '').charAt(0);
    if (firstDigit === '4') {
        previewLogo.innerText = 'VISA';
    } else if (firstDigit === '5') {
        previewLogo.innerText = 'MASTERCARD';
    } else if (firstDigit === '3') {
        previewLogo.innerText = 'JCB';
    } else {
        previewLogo.innerText = 'CARD';
    }
}

function generateMockSlip(amount) {
    const canvas = document.createElement('canvas');
    canvas.width = 600;
    canvas.height = 800;
    const ctx = canvas.getContext('2d');

    // Draw background (Light Green)
    ctx.fillStyle = '#f0fff4';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Green Border
    ctx.strokeStyle = '#38a169';
    ctx.lineWidth = 12;
    ctx.strokeRect(0, 0, canvas.width, canvas.height);

    // E-Slip Header
    ctx.fillStyle = '#38a169';
    ctx.font = 'bold 36px Arial';
    ctx.textAlign = 'center';
    ctx.fillText('โอนเงินสำเร็จ', canvas.width / 2, 80);

    // Date & Time
    const now = new Date();
    const dateStr = now.toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: 'numeric' });
    const timeStr = now.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    ctx.fillStyle = '#718096';
    ctx.font = '22px Arial';
    ctx.fillText(`${dateStr} - ${timeStr} น.`, canvas.width / 2, 125);

    // Decorative Line
    ctx.strokeStyle = '#cbd5e0';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(40, 160);
    ctx.lineTo(560, 160);
    ctx.stroke();

    // From (Customer name)
    ctx.fillStyle = '#4a5568';
    ctx.font = '24px Arial';
    ctx.textAlign = 'left';
    ctx.fillText('ผู้โอน:', 50, 220);
    
    ctx.fillStyle = '#1a202c';
    ctx.font = 'bold 24px Arial';
    ctx.fillText(currentUser ? currentUser.name : 'ลูกค้าทั่วไป', 180, 220);

    // To (Merchant name)
    ctx.fillStyle = '#4a5568';
    ctx.font = '24px Arial';
    ctx.fillText('ผู้รับโอน:', 50, 280);
    
    ctx.fillStyle = '#1a202c';
    ctx.font = 'bold 24px Arial';
    ctx.fillText('ร้านบ้านแว่นตา Store', 180, 280);
    
    ctx.fillStyle = '#718096';
    ctx.font = '20px Arial';
    ctx.fillText('ธ.กสิกรไทย (KBANK) xxx-x-x6845-x', 180, 310);

    // Decorative Line
    ctx.strokeStyle = '#cbd5e0';
    ctx.beginPath();
    ctx.moveTo(40, 350);
    ctx.lineTo(560, 350);
    ctx.stroke();

    // Transaction ID
    ctx.fillStyle = '#4a5568';
    ctx.font = '24px Arial';
    ctx.fillText('เลขที่อ้างอิง:', 50, 400);
    
    const randomRef = '012' + Math.floor(Math.random() * 900000000000 + 100000000000);
    ctx.fillStyle = '#1a202c';
    ctx.font = 'bold 24px Arial';
    ctx.fillText(randomRef, 180, 400);

    // Amount
    ctx.fillStyle = '#4a5568';
    ctx.font = '24px Arial';
    ctx.fillText('จำนวนเงิน:', 50, 490);
    
    ctx.fillStyle = '#38a169';
    ctx.font = 'bold 36px Arial';
    ctx.fillText(`${parseFloat(amount).toLocaleString()} บาท`, 180, 490);

    // Bottom Notice
    ctx.fillStyle = '#edf2f7';
    ctx.fillRect(6, 700, canvas.width - 12, 94);
    
    ctx.fillStyle = '#718096';
    ctx.font = 'italic 18px Arial';
    ctx.textAlign = 'center';
    ctx.fillText('ใบเสร็จรับเงินอิเล็กทรอนิกส์ฉบับนี้ถูกสร้างและอนุมัติโดยระบบชำระเงินจำลอง (Sandbox)', canvas.width / 2, 755);

    return canvas.toDataURL('image/png');
}


// ==========================================
// WISHLIST DRAWER & COMPARE FRAMES TRAY (Shared across Storefront & Product Page)
// ==========================================
function toggleProductWishlist(productId, event) {
    if (event) event.stopPropagation();
    const pid = Number(productId);
    if (!pid) return;
    const ids = getWishlistIds();
    const idx = ids.indexOf(pid);
    const prod = allProducts.find(p => Number(p.id) === pid);
    if (idx > -1) {
        ids.splice(idx, 1);
        if (typeof showToast === 'function') showToast(`นำ "${prod?.name || 'สินค้า'}" ออกจากรายการโปรดแล้ว`, 'info');
    } else {
        ids.push(pid);
        if (typeof showToast === 'function') showToast(`บันทึก "${prod?.name || 'สินค้า'}" ลงรายการโปรดแล้ว ❤️`, 'success');
    }
    saveWishlistIds(ids);
    if (document.getElementById('products-list')) {
        applyFilters();
    }
    if (document.getElementById('wishlist-drawer-backdrop')?.classList.contains('open')) {
        renderWishlistDrawerBody();
    }
}
window.toggleProductWishlist = toggleProductWishlist;

function ensureWishlistDrawer() {
    if (document.getElementById('wishlist-drawer-backdrop')) return;
    const backdrop = document.createElement('div');
    backdrop.id = 'wishlist-drawer-backdrop';
    backdrop.className = 'bw-drawer-backdrop';
    backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) closeWishlistDrawer();
    });
    backdrop.innerHTML = `
        <div class="bw-drawer" role="dialog" aria-modal="true" aria-label="รายการโปรด">
            <div class="bw-drawer-header">
                <h3 style="margin:0; font-size:1.1rem; display:flex; align-items:center; gap:0.45rem;">
                    <ion-icon name="heart" style="color:#e53e3e;"></ion-icon> รายการโปรดของคุณ (<span class="wishlist-count-badge">0</span>)
                </h3>
                <button type="button" onclick="closeWishlistDrawer()" style="background:none;border:none;font-size:1.5rem;cursor:pointer;color:var(--text-secondary);" aria-label="ปิด">&times;</button>
            </div>
            <div class="bw-drawer-body" id="wishlist-drawer-body"></div>
        </div>
    `;
    document.body.appendChild(backdrop);
}

async function openWishlistDrawer() {
    ensureWishlistDrawer();
    const backdrop = document.getElementById('wishlist-drawer-backdrop');
    backdrop.classList.add('open');
    lockModalScroll();
    if (!allProducts || allProducts.length === 0) {
        try {
            const res = await apiFetch('/api/products');
            const data = await res.json();
            if (data.success && Array.isArray(data.products)) allProducts = data.products;
        } catch (_) {}
    }
    renderWishlistDrawerBody();
}
window.openWishlistDrawer = openWishlistDrawer;

function closeWishlistDrawer() {
    const backdrop = document.getElementById('wishlist-drawer-backdrop');
    if (backdrop) backdrop.classList.remove('open');
    unlockModalScroll();
}
window.closeWishlistDrawer = closeWishlistDrawer;

function renderWishlistDrawerBody() {
    const body = document.getElementById('wishlist-drawer-body');
    if (!body) return;
    const ids = getWishlistIds();
    updateWishlistBadge();
    if (ids.length === 0) {
        body.innerHTML = `
            <div style="text-align:center; padding:3rem 1rem; color:var(--text-secondary);">
                <ion-icon name="heart-outline" style="font-size:3rem; opacity:0.4;"></ion-icon>
                <p style="margin-top:0.8rem;">ยังไม่มีแว่นตาในรายการโปรด</p>
                <a href="/#catalog" onclick="closeWishlistDrawer()" class="btn btn-primary" style="margin-top:0.8rem; border-radius:999px; text-decoration:none; display:inline-flex;">เลือกชมแว่นตา</a>
            </div>
        `;
        return;
    }

    const items = ids.map(id => allProducts.find(p => Number(p.id) === id)).filter(Boolean);
    if (items.length === 0) {
        body.innerHTML = `<div style="text-align:center; padding:2rem; color:var(--text-secondary);">ไม่พบข้อมูลสินค้าที่บันทึกไว้</div>`;
        return;
    }

    body.innerHTML = items.map(prod => `
        <div style="display:flex; gap:0.85rem; padding:0.85rem; border:1px solid var(--border-color); border-radius:12px; background:var(--bg-primary); align-items:center;">
            <img src="${escapeHtml(prod.image_url)}" alt="${escapeHtml(prod.name)}" style="width:68px; height:52px; object-fit:contain; background:#fff; border-radius:8px; padding:4px; flex-shrink:0;" onerror="this.src='/assets/round.svg'">
            <div style="flex:1; min-width:0;">
                <div style="font-size:0.75rem; color:var(--text-secondary);">${escapeHtml(prod.brand)}</div>
                <div style="font-weight:700; font-size:0.9rem; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(prod.name)}</div>
                <div style="font-weight:700; color:var(--accent); font-size:0.92rem; margin-top:2px;">${Number(prod.price).toLocaleString()} ฿</div>
                <div style="display:flex; gap:0.4rem; margin-top:0.5rem;">
                    <a href="/product.html?id=${prod.id}" class="btn btn-primary" style="padding:0.32rem 0.65rem; font-size:0.75rem; border-radius:8px; text-decoration:none;">ดูสินค้า</a>
                    <a href="/tryon.html?product=${prod.id}" class="btn btn-outline" style="padding:0.32rem 0.65rem; font-size:0.75rem; border-radius:8px; text-decoration:none;">ลองแว่น</a>
                    <button type="button" onclick="toggleProductWishlist(${prod.id})" style="background:none;border:none;color:#e53e3e;font-size:0.76rem;cursor:pointer;margin-left:auto;">ลบ</button>
                </div>
            </div>
        </div>
    `).join('');
}

function saveCompareList() {
    try {
        localStorage.setItem(COMPARE_STORAGE_KEY, JSON.stringify(compareList));
    } catch (_) {}
}

function toggleCompareProduct(productId, event) {
    if (event) event.stopPropagation();
    const pid = Number(productId);
    if (!pid) return;
    const idx = compareList.indexOf(pid);
    if (idx > -1) {
        compareList.splice(idx, 1);
    } else {
        if (compareList.length >= 3) {
            if (typeof showToast === 'function') showToast('เปรียบเทียบได้สูงสุด 3 รุ่นพร้อมกันครับ', 'info');
            return;
        }
        compareList.push(pid);
        if (typeof showToast === 'function') showToast('เพิ่มเข้าแถบเปรียบเทียบแว่นแล้ว', 'success');
    }
    saveCompareList();
    renderCompareTray();
    if (document.getElementById('products-list')) {
        applyFilters();
    }
}
window.toggleCompareProduct = toggleCompareProduct;

function clearCompareList() {
    compareList = [];
    saveCompareList();
    renderCompareTray();
    if (document.getElementById('products-list')) applyFilters();
}
window.clearCompareList = clearCompareList;

function renderCompareTray() {
    let tray = document.getElementById('compare-tray');
    if (!tray) {
        tray = document.createElement('div');
        tray.id = 'compare-tray';
        tray.className = 'compare-tray';
        document.body.appendChild(tray);
    }
    const items = compareList.map(id => allProducts.find(p => Number(p.id) === Number(id))).filter(Boolean);
    if (items.length === 0) {
        tray.classList.remove('show');
        return;
    }
    tray.classList.add('show');
    tray.innerHTML = `
        <div class="compare-tray-thumbs">
            ${items.map(p => `
                <div class="compare-thumb-pill">
                    <img src="${escapeHtml(p.image_url)}" alt="${escapeHtml(p.name)}">
                    <span>${escapeHtml(p.name)}</span>
                    <button type="button" onclick="toggleCompareProduct(${p.id})" style="background:none;border:none;color:var(--text-secondary);cursor:pointer;font-size:0.9rem;padding:0;" aria-label="ลบ">&times;</button>
                </div>
            `).join('')}
        </div>
        <button type="button" class="btn btn-primary" onclick="openCompareModal()" style="padding:0.45rem 0.95rem; font-size:0.82rem; border-radius:999px; white-space:nowrap;">
            <ion-icon name="git-compare-outline"></ion-icon> เทียบแว่น (${items.length}/3)
        </button>
        <button type="button" onclick="clearCompareList()" style="background:none;border:none;color:var(--text-secondary);font-size:0.8rem;cursor:pointer;">ล้าง</button>
    `;
}
window.renderCompareTray = renderCompareTray;

function openCompareModal() {
    const items = compareList.map(id => allProducts.find(p => Number(p.id) === Number(id))).filter(Boolean);
    if (items.length === 0) return;

    let modal = document.getElementById('compare-frames-modal');
    if (!modal) {
        modal = document.createElement('div');
        modal.id = 'compare-frames-modal';
        modal.className = 'modal';
        modal.innerHTML = `
            <div class="modal-content" style="max-width: 860px; width: 95%;">
                <span class="modal-close" onclick="closeModal('compare-frames-modal')">&times;</span>
                <h3 style="margin-bottom: 1rem; display:flex; align-items:center; gap:0.5rem;">
                    <ion-icon name="git-compare-outline" style="color:var(--accent);"></ion-icon> เปรียบเทียบแว่นตาแบบเคียงข้าง
                </h3>
                <div id="compare-table-container" style="overflow-x:auto;"></div>
            </div>
        `;
        document.body.appendChild(modal);
    }

    const container = document.getElementById('compare-table-container');
    container.innerHTML = `
        <table class="compare-table">
            <tbody>
                <tr>
                    <th>รุ่นแว่นตา</th>
                    ${items.map(p => `
                        <td>
                            <img src="${escapeHtml(p.image_url)}" alt="${escapeHtml(p.name)}" style="height:70px; max-width:120px; object-fit:contain; background:#fff; border-radius:8px; padding:4px; margin-bottom:6px;">
                            <div style="font-weight:700; font-size:0.9rem;">${escapeHtml(p.name)}</div>
                            <div style="font-size:0.76rem; color:var(--text-secondary);">${escapeHtml(p.brand)}</div>
                        </td>
                    `).join('')}
                </tr>
                <tr>
                    <th>ราคากรอบ</th>
                    ${items.map(p => `<td style="font-weight:700; color:var(--accent); font-size:1rem;">${Number(p.price).toLocaleString()} ฿</td>`).join('')}
                </tr>
                <tr>
                    <th>ประเภท / ทรง</th>
                    ${items.map(p => `<td>${p.category === 'Optical' ? 'แว่นสายตา' : 'แว่นกันแดด'} • ${getThaiShape(p.frame_shape)}</td>`).join('')}
                </tr>
                <tr>
                    <th>ขนาดกรอบ (mm)</th>
                    ${items.map(p => `<td><strong>${p.lens_width_mm || 50}-${p.bridge_mm || 20}-${p.temple_mm || 145}</strong></td>`).join('')}
                </tr>
                <tr>
                    <th>ความพอดี (Fit)</th>
                    ${items.map(p => `<td>${escapeHtml(p.fit_size || 'Medium')}</td>`).join('')}
                </tr>
                <tr>
                    <th>น้ำหนัก / วัสดุ</th>
                    ${items.map(p => `<td>${Number(p.weight_g || 22).toFixed(1)} g<br><span style="font-size:0.75rem;color:var(--text-secondary);">${escapeHtml(p.material || 'Acetate / Metal')}</span></td>`).join('')}
                </tr>
                <tr>
                    <th>รองรับ 3D AR</th>
                    ${items.map(p => `<td>${p.model_3d_url ? '<span style="color:#16a34a;font-weight:700;">✓ 3D AR + 360°</span>' : '2D Try-On'}</td>`).join('')}
                </tr>
                <tr>
                    <th>คะแนนรีวิว</th>
                    ${items.map(p => `<td>${Number(p.review_count) > 0 ? `⭐ ${Number(p.avg_rating).toFixed(1)} (${p.review_count})` : 'ยังไม่มีรีวิว'}</td>`).join('')}
                </tr>
                <tr>
                    <th>ดำเนินการ</th>
                    ${items.map(p => `
                        <td>
                            <div style="display:flex; flex-direction:column; gap:6px;">
                                <a href="/product.html?id=${p.id}" class="btn btn-primary" style="padding:0.4rem 0.7rem; font-size:0.78rem; text-decoration:none; justify-content:center;">ดูรายละเอียด</a>
                                <a href="/tryon.html?product=${p.id}" class="btn btn-outline" style="padding:0.4rem 0.7rem; font-size:0.78rem; text-decoration:none; justify-content:center;">ลองแว่น AR</a>
                            </div>
                        </td>
                    `).join('')}
                </tr>
            </tbody>
        </table>
    `;
    modal.style.display = 'flex';
    lockModalScroll();
}
window.openCompareModal = openCompareModal;


// ==========================================
// CUSTOM ANIMATED PILL DROPDOWNS (Upgrades all .catalog-select elements)
// ==========================================
function initCustomSelects() {
    const selects = document.querySelectorAll('select.catalog-select');
    selects.forEach(select => {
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
        trigger.setAttribute('aria-haspopup', 'listbox');
        trigger.setAttribute('aria-expanded', 'false');

        const labelSpan = document.createElement('span');
        labelSpan.className = 'bw-select-label';

        const chevron = document.createElement('span');
        chevron.className = 'bw-select-chevron';
        chevron.innerHTML = '<ion-icon name="chevron-down-outline"></ion-icon>';

        trigger.appendChild(labelSpan);
        trigger.appendChild(chevron);

        const menu = document.createElement('div');
        menu.className = 'bw-select-menu';
        menu.setAttribute('role', 'listbox');

        const syncOptions = () => {
            const selectedOpt = select.options[select.selectedIndex];
            labelSpan.innerText = selectedOpt ? selectedOpt.text : '';
            menu.innerHTML = '';
            Array.from(select.options).forEach((opt, idx) => {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = `bw-select-option ${idx === select.selectedIndex ? 'selected' : ''}`;
                btn.setAttribute('role', 'option');
                btn.innerHTML = `<span>${escapeHtml(opt.text)}</span><ion-icon name="checkmark-outline" class="bw-select-check"></ion-icon>`;
                btn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    select.selectedIndex = idx;
                    select.dispatchEvent(new Event('change', { bubbles: true }));
                    syncOptions();
                    wrap.classList.remove('open');
                    trigger.setAttribute('aria-expanded', 'false');
                });
                menu.appendChild(btn);
            });
        };

        syncOptions();

        trigger.addEventListener('click', (e) => {
            e.stopPropagation();
            const isOpen = wrap.classList.contains('open');
            document.querySelectorAll('.bw-select-wrap.open').forEach(other => {
                other.classList.remove('open');
                other.querySelector('.bw-select-trigger')?.setAttribute('aria-expanded', 'false');
            });
            if (!isOpen) {
                wrap.classList.add('open');
                trigger.setAttribute('aria-expanded', 'true');
            }
        });

        wrap.appendChild(trigger);
        wrap.appendChild(menu);
    });

    if (!window.__bwSelectGlobalListener) {
        window.__bwSelectGlobalListener = true;
        document.addEventListener('click', () => {
            document.querySelectorAll('.bw-select-wrap.open').forEach(w => {
                w.classList.remove('open');
                w.querySelector('.bw-select-trigger')?.setAttribute('aria-expanded', 'false');
            });
        });
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                document.querySelectorAll('.bw-select-wrap.open').forEach(w => {
                    w.classList.remove('open');
                    w.querySelector('.bw-select-trigger')?.setAttribute('aria-expanded', 'false');
                });
            }
        });
    }
}
window.initCustomSelects = initCustomSelects;
