// Baan Waenta - Dedicated Product Detail Page Logic
let currentProduct = null;
let currentProductGallery = [];
let currentGalleryIdx = 0;
let isARStarting = false;
let cameraPermissionGranted = false;
let selectedLensIndexCode = '1.56';
let productReviewRating = 5;

const PRODUCT_LENS_INDEX_MAP = {
    '1.56': { label: 'Index 1.56 (มาตรฐาน)', addon: 0 },
    '1.60': { label: 'Index 1.60 (ย่อบาง 20%)', addon: 800 },
    '1.67': { label: 'Index 1.67 (บางพิเศษ 35%)', addon: 1500 },
    '1.74': { label: 'Index 1.74 (บางเฉียบ 50%)', addon: 2500 }
};

function togglePrescriptionFields() {
    const chk = document.getElementById('enter-presc-check');
    const fields = document.getElementById('prescription-fields');
    const badge = document.getElementById('presc-status-badge');
    if (chk && fields) {
        fields.style.display = chk.checked ? 'block' : 'none';
        if (badge) badge.innerText = chk.checked ? 'เปิดกรอกค่าสายตา' : 'หากต้องการ';
        if (chk.checked) evaluateSmartLensIndex();
    }
}
window.togglePrescriptionFields = togglePrescriptionFields;

function previewSimulatorLens(lensVal) {
    [1, 2, 3].forEach(id => {
        const pill = document.getElementById(`sim-pill-${id}`);
        if (pill) pill.classList.toggle('active', id === lensVal);
    });
    if (typeof updateLensSimulation === 'function') {
        updateLensSimulation(lensVal);
    }
}
window.previewSimulatorLens = previewSimulatorLens;

function toggleOpticalSection(section) {
    if (section === 'lens') {
        const chk = document.getElementById('toggle-lens-options-check');
        const body = document.getElementById('lens-options-body');
        if (body) body.style.display = chk?.checked ? 'block' : 'none';
        if (!chk?.checked) selectPageLens(1);
    } else if (section === 'index') {
        const chk = document.getElementById('toggle-lens-index-check');
        const body = document.getElementById('lens-index-body');
        if (body) body.style.display = chk?.checked ? 'block' : 'none';
        if (!chk?.checked) selectLensIndex('1.56');
    } else if (section === 'sim') {
        const chk = document.getElementById('toggle-lens-sim-check');
        const body = document.getElementById('lens-sim-body');
        if (body) body.style.display = chk?.checked ? 'block' : 'none';
        if (chk?.checked) {
            const lensSelect = document.getElementById('lens-type-select');
            previewSimulatorLens(parseInt(lensSelect?.value, 10) || 1);
        }
    }
}
window.toggleOpticalSection = toggleOpticalSection;

document.addEventListener('DOMContentLoaded', async () => {
    // 1. Get product ID from URL query string
    const urlParams = new URLSearchParams(window.location.search);
    const productId = parseInt(urlParams.get('id'));

    if (!productId) {
        window.location.replace('/#catalog');
        return;
    }

    // 2. Fetch product information from allProducts or API
    await loadProductPageData(productId);
});

async function loadProductPageData(productId) {
    try {
        // Instant paint from sessionStorage if already loaded on storefront, while refreshing in background
        const cached = typeof window.readCachedCatalog === 'function' ? window.readCachedCatalog() : null;
        if (cached && cached.length) {
            allProducts = cached;
            currentProduct = allProducts.find(p => p.id === productId) || null;
        }

        if (!currentProduct) {
            const data = typeof window.getSharedProductsCatalog === 'function'
                ? await window.getSharedProductsCatalog()
                : await (await apiFetch('/api/products')).json();

            if (data.success && data.products) {
                allProducts = data.products;
                currentProduct = allProducts.find(p => p.id === productId);
                if (currentProduct && (currentProduct.name.includes('Prada') || currentProduct.brand === 'Prada' || currentProduct.id === 23)) {
                    currentProduct.image_url = '/assets/prada_front.jpg';
                    currentProduct.tryon_image_url = '/assets/prada_front.jpg';
                }
            }
        } else if (typeof window.getSharedProductsCatalog === 'function') {
            // Quietly refresh stock in background without blocking initial product page render
            window.getSharedProductsCatalog().then(fresh => {
                if (fresh && fresh.success && Array.isArray(fresh.products)) {
                    allProducts = fresh.products;
                    const updated = fresh.products.find(p => p.id === productId);
                    if (updated) {
                        currentProduct.stock = updated.stock;
                    }
                }
            }).catch(() => {});
        }

        if (!currentProduct) {
            alert('ไม่พบข้อมูลแว่นตารุ่นนี้');
            window.location.replace('/#catalog');
            return;
        }

        // Assign to global activeLensProduct for cart compatibility
        activeLensProduct = currentProduct;

        // Set document title
        document.title = `${currentProduct.name} - ${currentProduct.brand} | บ้านแว่นตา Store`;

        // Update Text & Meta Elements
        const breadcrumbEl = document.getElementById('breadcrumb-prod-name');
        const nameEl = document.getElementById('product-name');
        const brandEl = document.getElementById('product-brand');
        const catBadge = document.getElementById('product-category-badge');
        const shapeTag = document.getElementById('product-shape-tag');
        const skuTag = document.getElementById('product-sku-tag');
        const descEl = document.getElementById('product-description');
        const stockBadge = document.getElementById('product-stock-badge');
        const vtoLink = document.getElementById('product-vto-link');

        if (breadcrumbEl) breadcrumbEl.innerText = currentProduct.name;
        if (nameEl) nameEl.innerText = currentProduct.name;
        if (brandEl) brandEl.innerText = currentProduct.brand || 'Baan Waenta';
        if (catBadge) catBadge.innerText = currentProduct.category === 'Optical' ? 'แว่นสายตา' : 'แว่นกันแดด';
        if (shapeTag) shapeTag.innerText = `ทรง: ${getThaiShape(currentProduct.frame_shape)}`;
        if (skuTag) skuTag.innerText = `รหัสสินค้า: #BW-${String(currentProduct.id).padStart(3, '0')}`;

        const studioLink = document.getElementById('product-vto-studio-link');
        if (studioLink) studioLink.href = `/tryon.html?product=${currentProduct.id}`;
        const pdShortcut = document.getElementById('measure-pd-shortcut');
        if (pdShortcut) pdShortcut.href = `/tryon.html?product=${currentProduct.id}&tool=pd`;

        // Populate Frame Measurements & Fit Guide
        const lw = currentProduct.lens_width_mm || 50;
        const br = currentProduct.bridge_mm || 20;
        const tp = currentProduct.temple_mm || 145;
        const wt = Number(currentProduct.weight_g || 22.0).toFixed(1);
        const mat = currentProduct.material || 'Acetate / Metal';
        const fit = currentProduct.fit_size || 'Medium';
        const elSize = document.getElementById('frame-size-code');
        const elMat = document.getElementById('frame-material-text');
        const elWt = document.getElementById('frame-weight-text');
        const elFit = document.getElementById('frame-fit-badge');
        const elLw = document.getElementById('fit-lens-width');
        const elBr = document.getElementById('fit-bridge-width');
        const elTp = document.getElementById('fit-temple-length');
        if (elSize) elSize.innerText = `${lw}-${br}-${tp} mm`;
        if (elMat) elMat.innerText = mat;
        if (elWt) elWt.innerText = `${wt} g`;
        if (elFit) elFit.innerText = `ความพอดี: ${fit}`;
        if (elLw) elLw.innerText = `${lw} mm`;
        if (elBr) elBr.innerText = `${br} mm`;
        if (elTp) elTp.innerText = `${tp} mm`;
        
        if (descEl) {
            descEl.innerText = `กรอบแว่นตาแบรนด์ ${currentProduct.brand || ''} รุ่น ${currentProduct.name} ทรง ${getThaiShape(currentProduct.frame_shape)} ผลิตจากวัสดุคุณภาพสูง ทนทาน น้ำหนักเบา สวมใส่สบาย ออกแบบตามหลักสรีรศาสตร์ เหมาะสำหรับสวมใส่ในชีวิตประจำวันและการทำงาน`;
        }

        if (stockBadge) {
            if (parseInt(currentProduct.stock) <= 0) {
                stockBadge.innerText = 'สินค้าหมดชั่วคราว';
                stockBadge.style.background = '#e53e3e';
                const addBtn = document.getElementById('product-add-cart-btn');
                if (addBtn) {
                    addBtn.disabled = true;
                    addBtn.innerText = 'สินค้าหมดชั่วคราว';
                    addBtn.style.opacity = '0.6';
                    addBtn.style.cursor = 'not-allowed';
                }
            } else if (parseInt(currentProduct.stock) < 5) {
                stockBadge.innerText = `เหลือเพียง ${currentProduct.stock} ชิ้นสุดท้าย`;
                stockBadge.style.background = '#dd6b20';
            } else {
                stockBadge.innerText = `มีสินค้าพร้อมส่งในคลัง ${currentProduct.stock} ชิ้น`;
                stockBadge.style.background = '#2f855a';
            }
        }

        // Setup Carousel Images (Dynamic from gallery_images in DB, with fallback)
        currentProductGallery = [];
        if (currentProduct.gallery_images) {
            let galleryList = [];
            try {
                galleryList = typeof currentProduct.gallery_images === 'string'
                    ? JSON.parse(currentProduct.gallery_images)
                    : currentProduct.gallery_images;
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
                currentProductGallery = galleryList.map((imgSrc, idx) => ({
                    src: imgSrc,
                    label: angleLabels[idx] || `มุมที่ ${idx + 1}`
                }));
            }
        }

        // Fallback for legacy products if gallery_images is empty
        if (!currentProductGallery || currentProductGallery.length === 0) {
            if (currentProduct.name && (currentProduct.name.includes('Prada') || currentProduct.brand === 'Prada')) {
                currentProductGallery = [
                    { src: '/assets/prada_front.jpg', label: 'ด้านหน้า' },
                    { src: '/assets/prada_angle1.jpg', label: 'มุม 1' },
                    { src: '/assets/prada_detail.jpg', label: 'รายละเอียด' },
                    { src: '/assets/prada_angle2.jpg', label: 'ด้านข้าง' },
                    { src: '/assets/prada_model.jpg', label: 'นายแบบสวมใส่จริง' }
                ];
            } else if (currentProduct.id === 35 || (currentProduct.image_url && (currentProduct.image_url.includes('5.1.png') || currentProduct.image_url.endsWith('/5.1.png'))) || (currentProduct.name && (currentProduct.name.includes('Viper') || currentProduct.name.includes('Sport Shield'))) || (currentProduct.model_3d_url && (currentProduct.model_3d_url.includes('model 5') || currentProduct.model_3d_url.includes('model5')))) {
                currentProductGallery = [
                    { src: '/assets/5.1.png', label: 'ด้านหน้า' },
                    { src: '/assets/5.2.png', label: 'รายละเอียดแว่นตา' },
                    { src: '/assets/5.3.png', label: 'ด้านข้าง' },
                    { src: '/assets/5.4.png', label: 'มุมด้านหลัง' },
                    { src: '/assets/5.5.png', label: 'นายแบบสวมใส่จริง' }
                ];
            } else if (currentProduct.id === 34 || (currentProduct.image_url && (currentProduct.image_url.includes('4.1.png') || currentProduct.image_url.endsWith('/4.1.png'))) || (currentProduct.name && currentProduct.name.includes('Classic Retro Round Gold')) || (currentProduct.model_3d_url && currentProduct.model_3d_url.includes('glasses model4'))) {
                currentProductGallery = [
                    { src: '/assets/4.1.png', label: 'ด้านหน้า' },
                    { src: '/assets/4.2.png', label: 'มุม 3/4' },
                    { src: '/assets/4.3.png', label: 'ด้านข้าง' },
                    { src: '/assets/4.4.png', label: 'มุมด้านหลัง' },
                    { src: '/assets/4.5.png', label: 'นางแบบสวมใส่จริง' }
                ];
            } else if (currentProduct.id === 33 || (currentProduct.image_url && (currentProduct.image_url.includes('3.1.png') || currentProduct.image_url.endsWith('/3.1.png'))) || (currentProduct.name && currentProduct.name.includes('Crystal Pantos')) || (currentProduct.model_3d_url && currentProduct.model_3d_url.includes('glasses 3'))) {
                currentProductGallery = [
                    { src: '/assets/3.1.png', label: 'ด้านหน้า' },
                    { src: '/assets/3.2.png', label: 'มุม 3/4' },
                    { src: '/assets/3.3.png', label: 'ด้านข้าง' },
                    { src: '/assets/3.4.png', label: 'มุมด้านหลัง' },
                    { src: '/assets/3.5.png', label: 'นายแบบสวมใส่จริง' }
                ];
            } else if (currentProduct.id === 32 || (currentProduct.image_url && (currentProduct.image_url.includes('/1.png') || currentProduct.image_url.endsWith('/1.png'))) || (currentProduct.name && currentProduct.name.includes('Modern Half-Rim')) || (currentProduct.model_3d_url && currentProduct.model_3d_url.includes('glasses 2'))) {
                currentProductGallery = [
                    { src: '/assets/1.png', label: 'ด้านหน้า' },
                    { src: '/assets/2.png', label: 'มุม 3/4' },
                    { src: '/assets/3.png', label: 'ด้านข้าง' },
                    { src: '/assets/4.png', label: 'มุมเฉียงหลัง' },
                    { src: '/assets/5.png', label: 'นางแบบสวมใส่จริง' }
                ];
            } else {
                let modelImg = '/assets/model1.jpg';
                if (currentProduct.id % 3 === 1) modelImg = '/assets/model2.jpg';
                if (currentProduct.id % 3 === 2) modelImg = '/assets/model3.jpg';

                let sideImg = '/assets/vto_model.jpg';
                if (currentProduct.id % 2 === 0) sideImg = '/assets/1.png';

                currentProductGallery = [
                    { src: currentProduct.image_url, label: 'มุมตรง' },
                    { src: modelImg, label: 'ขณะสวมใส่' },
                    { src: sideImg, label: 'มุมเฉียง' }
                ];
            }
        }
        currentGalleryIdx = 0;
        renderProductGallery();

        // Lens selection, Index & Simulator reset
        selectedLensIndexCode = '1.56';
        selectPageLens(1);
        selectLensIndex('1.56');

        // Sunglasses check
        const isSunglasses = currentProduct.category === 'Sunglasses';
        const lensGroup = document.getElementById('product-lens-selection-group');
        const indexGroup = document.getElementById('product-lens-index-group');
        const simContainer = document.getElementById('lens-simulator-container');
        const prescGroup = document.getElementById('prescription-toggle-group');

        if (isSunglasses) {
            if (lensGroup) lensGroup.style.display = 'none';
            if (indexGroup) indexGroup.style.display = 'none';
            if (simContainer) simContainer.style.display = 'none';
            if (prescGroup) prescGroup.style.display = 'none';
        } else {
            if (lensGroup) lensGroup.style.display = 'block';
            if (indexGroup) indexGroup.style.display = 'block';
            if (simContainer) simContainer.style.display = 'block';
            if (prescGroup) prescGroup.style.display = 'block';
        }

        // Auto-fill PD from Camera PD Estimator if measured earlier
        const measuredPd = localStorage.getItem('baan_waenta_measured_pd');
        if (measuredPd && !isSunglasses) {
            const pdNum = parseFloat(measuredPd);
            if (pdNum >= 45 && pdNum <= 80) {
                const pdInput = document.getElementById('pd-value');
                const pdBadge = document.getElementById('pd-camera-badge');
                if (pdInput) pdInput.value = pdNum.toFixed(1);
                if (pdBadge) pdBadge.style.display = 'inline';
            }
        }

        // Wishlist & Compare state
        updateProductPageWishlistUI();
        if (typeof renderCompareTray === 'function') renderCompareTray();
        loadProductSpecificReviews(currentProduct.id);

        // Check if user has prescription history
        if (currentUser && !isSunglasses) {
            try {
                const prescRes = await apiFetch(`/api/prescriptions/${currentUser.id}`);
                const prescData = await prescRes.json();
                if (prescData.success && prescData.prescription) {
                    const presc = prescData.prescription;
                    document.getElementById('sph-left').value = presc.sphere_left;
                    document.getElementById('sph-right').value = presc.sphere_right;
                    document.getElementById('cyl-left').value = presc.cylinder_left;
                    document.getElementById('cyl-right').value = presc.cylinder_right;
                    document.getElementById('axis-left').value = presc.axis_left;
                    document.getElementById('axis-right').value = presc.axis_right;
                    document.getElementById('pd-value').value = presc.pd;

                    const badge = document.getElementById('presc-status-badge');
                    if (badge) badge.innerText = 'มีค่าสายตาเดิม (ติ๊กเพื่อใช้)';
                }
            } catch (err) {
                console.warn('Could not load user prescription history', err);
            }
        }
        
        // Setup 3D Viewer if available
        const btn3D = document.getElementById('product-3d-btn');
        const view3D = document.getElementById('product-3d-view');
        const viewCarousel = document.getElementById('product-carousel-view');
        const modelViewer = document.getElementById('product-model-viewer');
        
        // Always reset to 2D view on page load
        if (viewCarousel) viewCarousel.style.display = 'block';
        if (view3D) view3D.style.display = 'none';
        if (btn3D) {
            if (currentProduct.model_3d_url) {
                btn3D.style.display = 'flex';
                btn3D.classList.remove('disabled-card');
                if (modelViewer) {
                    modelViewer.src = currentProduct.model_3d_url;
                }
            } else {
                btn3D.style.display = 'none';
            }
        }

    } catch (error) {
        console.error('Error loading product page:', error);
        alert('เกิดข้อผิดพลาดในการโหลดข้อมูลสินค้า');
    }
}

let lastGalleryDirection = 0; // -1 prev, +1 next, 0 initial
let galleryInteractiveInitialized = false;

function initGalleryInteractions() {
    if (galleryInteractiveInitialized) return;
    galleryInteractiveInitialized = true;

    const stage = document.getElementById('product-carousel-view');
    const mainImg = document.getElementById('product-page-main-img');
    if (!stage || !mainImg) return;

    // Click image itself to open Fullscreen Lightbox (Hover-to-zoom is exclusively inside Lightbox)
    stage.addEventListener('click', (e) => {
        if (e.target.closest('button')) return;
        openProductLightbox(e);
    });

    // 2. Touch Swipe support for mobile/tablet
    let touchStartX = 0;
    let touchStartY = 0;
    stage.addEventListener('touchstart', (e) => {
        if (!e.touches.length) return;
        touchStartX = e.touches[0].clientX;
        touchStartY = e.touches[0].clientY;
    }, { passive: true });

    stage.addEventListener('touchend', (e) => {
        if (!e.changedTouches.length) return;
        const dx = e.changedTouches[0].clientX - touchStartX;
        const dy = e.changedTouches[0].clientY - touchStartY;
        if (Math.abs(dx) > 42 && Math.abs(dx) > Math.abs(dy)) {
            navigateProductImage(dx < 0 ? 1 : -1);
        }
    }, { passive: true });

    // 3. Keyboard arrow navigation (Left / Right) & Escape for Lightbox
    window.addEventListener('keydown', (e) => {
        const tag = (document.activeElement?.tagName || '').toLowerCase();
        if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
        const arModal = document.getElementById('ar-3d-modal');
        if (arModal && arModal.style.display === 'flex') return;

        if (e.key === 'ArrowRight') {
            navigateProductImage(1);
        } else if (e.key === 'ArrowLeft') {
            navigateProductImage(-1);
        } else if (e.key === 'Escape') {
            closeProductLightbox();
        }
    });
}

function renderProductGallery(direction = 0) {
    initGalleryInteractions();
    const mainImg = document.getElementById('product-page-main-img');
    const thumbsContainer = document.getElementById('product-page-thumbs');
    const anglePill = document.getElementById('gallery-angle-pill');
    const dotsBar = document.getElementById('gallery-dots-bar');
    const currentItem = currentProductGallery[currentGalleryIdx];

    if (mainImg && currentItem) {
        mainImg.classList.remove('slide-in-next', 'slide-in-prev', 'fade-in-smooth');
        // Slide out smoothly then slide in from direction
        if (direction !== 0) {
            mainImg.style.opacity = '0';
            mainImg.style.transform = `translateX(${direction > 0 ? '-24px' : '24px'}) scale(0.97)`;
            setTimeout(() => {
                mainImg.onerror = function() {
                    this.onerror = null;
                    this.src = '/assets/round.svg';
                };
                mainImg.src = currentItem.src;
                mainImg.style.opacity = '';
                mainImg.style.transform = '';
                void mainImg.offsetWidth;
                mainImg.classList.add(direction > 0 ? 'slide-in-next' : 'slide-in-prev');
            }, 120);
        } else {
            mainImg.onerror = function() {
                this.onerror = null;
                this.src = '/assets/round.svg';
            };
            mainImg.src = currentItem.src;
            void mainImg.offsetWidth;
            mainImg.classList.add('fade-in-smooth');
        }
    }

    if (anglePill && currentItem) {
        anglePill.innerText = `${currentGalleryIdx + 1} / ${currentProductGallery.length} • ${currentItem.label}`;
    }

    if (dotsBar) {
        dotsBar.innerHTML = currentProductGallery.map((img, idx) => `
            <button type="button" class="gallery-dot ${idx === currentGalleryIdx ? 'active' : ''}" onclick="setProductImageIndex(${idx})" aria-label="ดูภาพที่ ${idx + 1}: ${escapeHtml(img.label)}"></button>
        `).join('');
    }

    if (thumbsContainer) {
        thumbsContainer.innerHTML = currentProductGallery.map((img, idx) => `
            <div class="gallery-thumb-item ${idx === currentGalleryIdx ? 'active' : ''}" onclick="setProductImageIndex(${idx})" title="${escapeHtml(img.label)}">
                <img src="${escapeHtml(img.src)}" alt="${escapeHtml(img.label)}" onerror="this.onerror=null; this.src='/assets/round.svg';">
            </div>
        `).join('');
    }

    // Sync Lightbox if currently open
    const lbImg = document.getElementById('product-lightbox-img');
    const lbCap = document.getElementById('product-lightbox-caption');
    if (lbImg && currentItem && document.getElementById('product-lightbox-modal')?.classList.contains('open')) {
        lbImg.src = currentItem.src;
        if (lbCap) lbCap.innerText = `${currentProduct?.name || ''} — ${currentGalleryIdx + 1}/${currentProductGallery.length} (${currentItem.label})`;
    }
}

function navigateProductImage(direction, event) {
    if (event) event.stopPropagation();
    if (!currentProductGallery.length) return;
    lastGalleryDirection = direction;
    currentGalleryIdx = (currentGalleryIdx + direction + currentProductGallery.length) % currentProductGallery.length;
    renderProductGallery(direction);
}
window.navigateProductImage = navigateProductImage;

function setProductImageIndex(index) {
    if (index >= 0 && index < currentProductGallery.length && index !== currentGalleryIdx) {
        const dir = index > currentGalleryIdx ? 1 : -1;
        currentGalleryIdx = index;
        renderProductGallery(dir);
    }
}
window.setProductImageIndex = setProductImageIndex;

function openProductLightbox(event) {
    if (event) event.stopPropagation();
    const currentItem = currentProductGallery[currentGalleryIdx];
    if (!currentItem) return;

    let lb = document.getElementById('product-lightbox-modal');
    if (!lb) {
        lb = document.createElement('div');
        lb.id = 'product-lightbox-modal';
        lb.className = 'product-lightbox';
        lb.addEventListener('click', (e) => {
            if (e.target === lb) closeProductLightbox();
        });
        lb.innerHTML = `
            <button type="button" class="lb-close-btn" onclick="closeProductLightbox()" aria-label="ปิด">
                <ion-icon name="close-outline"></ion-icon>
            </button>
            <button type="button" class="lb-arrow prev" onclick="navigateProductImage(-1, event)" aria-label="ก่อนหน้า">
                <ion-icon name="chevron-back-outline"></ion-icon>
            </button>
            <div class="lb-stage">
                <div class="lb-img-frame" id="lb-img-frame">
                    <img id="product-lightbox-img" src="" alt="ภาพขยายแว่นตา">
                </div>
                <div class="lb-caption" id="product-lightbox-caption"></div>
                <div style="font-size:0.75rem; color:#94a3b8;">ชี้เมาส์บนภาพเพื่อซูมดูดีเทลแว่นตา</div>
            </div>
            <button type="button" class="lb-arrow next" onclick="navigateProductImage(1, event)" aria-label="ถัดไป">
                <ion-icon name="chevron-forward-outline"></ion-icon>
            </button>
        `;
        document.body.appendChild(lb);

        const lbFrame = document.getElementById('lb-img-frame');
        const lbImgEl = document.getElementById('product-lightbox-img');
        if (lbFrame && lbImgEl) {
            lbFrame.addEventListener('mousemove', (ev) => {
                if (window.matchMedia('(pointer: coarse)').matches) return;
                const rect = lbFrame.getBoundingClientRect();
                const xPct = Math.max(0, Math.min(100, ((ev.clientX - rect.left) / rect.width) * 100));
                const yPct = Math.max(0, Math.min(100, ((ev.clientY - rect.top) / rect.height) * 100));
                lbImgEl.style.transformOrigin = `${xPct}% ${yPct}%`;
                lbFrame.classList.add('is-zooming');
            });
            lbFrame.addEventListener('mouseleave', () => {
                lbFrame.classList.remove('is-zooming');
                lbImgEl.style.transformOrigin = 'center center';
            });
        }
    }

    document.getElementById('product-lightbox-img').src = currentItem.src;
    document.getElementById('product-lightbox-caption').innerText = `${currentProduct?.name || ''} — ${currentGalleryIdx + 1}/${currentProductGallery.length} (${currentItem.label})`;
    lb.classList.add('open');
    lockPageScroll();
}
window.openProductLightbox = openProductLightbox;

function closeProductLightbox() {
    const lb = document.getElementById('product-lightbox-modal');
    if (lb && lb.classList.contains('open')) {
        lb.classList.remove('open');
        unlockPageScroll();
    }
}
window.closeProductLightbox = closeProductLightbox;

function selectPageLens(lensVal) {
    const lensSelect = document.getElementById('lens-type-select');
    if (lensSelect) lensSelect.value = String(lensVal);

    [1, 2, 3].forEach(id => {
        const card = document.getElementById(`page-lens-card-${id}`);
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
    const activeLabel = document.getElementById('product-active-lens-name');
    if (activeLabel) activeLabel.innerText = labelMap[lensVal] || '';

    updatePageLensPricing();
}

function selectLensIndex(code) {
    if (!PRODUCT_LENS_INDEX_MAP[code]) code = '1.56';
    selectedLensIndexCode = code;
    ['1.56', '1.60', '1.67', '1.74'].forEach(c => {
        const card = document.getElementById(`lens-index-card-${c.replace('.', '')}`);
        if (card) card.classList.toggle('active', c === code);
    });
    const info = PRODUCT_LENS_INDEX_MAP[code];
    const lbl = document.getElementById('product-active-index-name');
    if (lbl) lbl.innerText = `Index ${code} (+${info.addon.toLocaleString()}฿)`;
    updatePageLensPricing();
}
window.selectLensIndex = selectLensIndex;

function evaluateSmartLensIndex() {
    const sphL = Math.abs(parseFloat(document.getElementById('sph-left')?.value) || 0);
    const sphR = Math.abs(parseFloat(document.getElementById('sph-right')?.value) || 0);
    const maxSph = Math.max(sphL, sphR);
    const tipEl = document.getElementById('lens-index-smart-tip');

    ['160', '167', '174'].forEach(id => {
        const tag = document.getElementById(`rec-tag-${id}`);
        if (tag) tag.style.display = 'none';
    });

    let rec = null;
    if (maxSph >= 6.0) rec = { code: '1.74', id: '174', text: `สายตาสูงสุด ±${maxSph.toFixed(2)} — แนะนำเลนส์ย่อบาง Index 1.74 เพื่อความบางเบาและลดขอบหนา` };
    else if (maxSph >= 4.0) rec = { code: '1.67', id: '167', text: `สายตาสูงสุด ±${maxSph.toFixed(2)} — แนะนำเลนส์ย่อบาง Index 1.67 (บางลง 35%)` };
    else if (maxSph >= 2.0) rec = { code: '1.60', id: '160', text: `สายตาสูงสุด ±${maxSph.toFixed(2)} — แนะนำเลนส์ย่อบาง Index 1.60 (บางลง 20% น้ำหนักเบา)` };

    if (rec) {
        const tag = document.getElementById(`rec-tag-${rec.id}`);
        if (tag) tag.style.display = 'inline-block';
        if (tipEl) {
            tipEl.style.display = 'block';
            tipEl.innerHTML = `<ion-icon name="bulb-outline" style="vertical-align:-2px;"></ion-icon> <strong>คำแนะนำจากผู้เชี่ยวชาญ:</strong> ${rec.text}`;
        }
    } else if (tipEl) {
        tipEl.style.display = 'none';
    }
}
window.evaluateSmartLensIndex = evaluateSmartLensIndex;

function updatePageLensPricing() {
    if (!currentProduct) return;
    const lensSelect = document.getElementById('lens-type-select');
    let addonPrice = 0;
    if (lensSelect && currentProduct.category !== 'Sunglasses') {
        const activeOption = lensSelect.options[lensSelect.selectedIndex];
        if (activeOption) {
            addonPrice = parseFloat(activeOption.getAttribute('data-addon')) || 0;
        }
    }
    const indexAddon = currentProduct.category === 'Sunglasses'
        ? 0
        : (PRODUCT_LENS_INDEX_MAP[selectedLensIndexCode]?.addon || 0);

    const totalPrice = parseFloat(currentProduct.price) + addonPrice + indexAddon;

    const priceDisplay = document.getElementById('product-total-price');
    const legacyTotal = document.getElementById('lens-total-price');
    if (priceDisplay) priceDisplay.innerText = totalPrice.toLocaleString();
    if (legacyTotal) legacyTotal.innerText = totalPrice.toLocaleString();

    if (typeof updateLensSimulation === 'function' && lensSelect && currentProduct.category !== 'Sunglasses') {
        const val = parseInt(lensSelect.value, 10) || 1;
        previewSimulatorLens(val);
    }
}

function toggleCurrentProductWishlist() {
    if (!currentProduct) return;
    if (typeof window.toggleProductWishlist === 'function') {
        window.toggleProductWishlist(currentProduct.id);
    }
    updateProductPageWishlistUI();
}
window.toggleCurrentProductWishlist = toggleCurrentProductWishlist;

function toggleCurrentProductCompare() {
    if (!currentProduct) return;
    if (typeof window.toggleCompareProduct === 'function') {
        window.toggleCompareProduct(currentProduct.id);
    }
}
window.toggleCurrentProductCompare = toggleCurrentProductCompare;

function updateProductPageWishlistUI() {
    if (!currentProduct) return;
    const localWishlist = JSON.parse(localStorage.getItem('baan_waenta_wishlist') || '[]').map(Number);
    const isFav = localWishlist.includes(Number(currentProduct.id));
    const btn = document.getElementById('product-wishlist-btn');
    const icon = document.getElementById('product-wishlist-icon');
    const modalIcon = document.getElementById('modal-wishlist-icon');

    if (btn && icon) {
        btn.classList.toggle('wishlist-active', isFav);
        icon.setAttribute('name', isFav ? 'heart' : 'heart-outline');
    }
    if (modalIcon) {
        modalIcon.setAttribute('name', isFav ? 'heart' : 'heart-outline');
    }
}

function addProductPageToCart() {
    if (!currentProduct) return;
    const isSunglasses = currentProduct.category === 'Sunglasses';
    const lensSelect = document.getElementById('lens-type-select');
    const selectedOption = lensSelect?.options[lensSelect.selectedIndex];

    let lensId = isSunglasses ? 1 : (parseInt(lensSelect?.value) || 1);
    let lensType = isSunglasses ? 'เลนส์กันแดดในตัว (Default Tinted Lens)' : (selectedOption ? selectedOption.text.split(' +')[0] : 'เลนส์ธรรมดา');
    let priceAddon = isSunglasses ? 0 : (parseFloat(selectedOption?.getAttribute('data-addon')) || 0);
    let lensIndexCode = isSunglasses ? '1.56' : selectedLensIndexCode;
    let indexAddon = isSunglasses ? 0 : (PRODUCT_LENS_INDEX_MAP[lensIndexCode]?.addon || 0);

    let hasPrescription = !isSunglasses && Boolean(document.getElementById('enter-presc-check')?.checked);
    let prescription = null;
    if (hasPrescription) {
        const cylL = parseFloat(document.getElementById('cyl-left').value) || 0;
        const cylR = parseFloat(document.getElementById('cyl-right').value) || 0;
        const axL = parseInt(document.getElementById('axis-left').value) || 0;
        const axR = parseInt(document.getElementById('axis-right').value) || 0;
        if ((cylL !== 0 && (axL < 1 || axL > 180)) || (cylR !== 0 && (axR < 1 || axR > 180))) {
            if (typeof showToast === 'function') showToast('หากระบุค่าสายตาเอียง (CYL) กรุณาระบุองศา (AXIS) ระหว่าง 1 ถึง 180 ครับ', 'error');
            else alert('หากระบุค่าสายตาเอียง (CYL) กรุณาระบุองศา (AXIS) ระหว่าง 1 ถึง 180 ครับ');
            return;
        }
        prescription = {
            sphere_left: parseFloat(document.getElementById('sph-left').value) || 0,
            sphere_right: parseFloat(document.getElementById('sph-right').value) || 0,
            cylinder_left: cylL,
            cylinder_right: cylR,
            axis_left: axL,
            axis_right: axR,
            pd: parseFloat(document.getElementById('pd-value').value) || 62
        };
    }

    const itemPrice = parseFloat(currentProduct.price) + priceAddon + indexAddon;
    let prodImg = currentProduct.image_url;
    if (currentProduct.name && (currentProduct.name.includes('Prada') || currentProduct.brand === 'Prada' || currentProduct.id === 23)) {
        prodImg = '/assets/prada_front.jpg';
    }

    cart.push({
        product_id: currentProduct.id,
        name: currentProduct.name,
        brand: currentProduct.brand,
        image_url: prodImg,
        lens_id: lensId,
        lens_type: lensType,
        lens_index: lensIndexCode,
        lens_index_addon: indexAddon,
        unit_price: itemPrice,
        quantity: 1,
        prescription
    });

    updateCartUI();
    if (typeof showToast === 'function') {
        showToast(`เพิ่ม ${currentProduct.name} ลงตะกร้าแล้ว!`, 'success');
    } else {
        alert('เพิ่มสินค้าลงในตะกร้าเรียบร้อยแล้ว!');
    }
}

// Product-Specific Reviews on product.html
async function loadProductSpecificReviews(productId) {
    let section = document.getElementById('product-reviews-section');
    const mainEl = document.querySelector('.product-page-main');
    if (!mainEl) return;
    if (!section) {
        section = document.createElement('section');
        section.id = 'product-reviews-section';
        section.style.maxWidth = '1280px';
        section.style.margin = '2.5rem auto 0';
        section.style.padding = '1.8rem';
        section.style.background = 'var(--bg-secondary)';
        section.style.border = '1px solid var(--border-color)';
        section.style.borderRadius = '18px';
        mainEl.appendChild(section);
    }

    try {
        const res = await apiFetch(`/api/reviews?product_id=${productId}`);
        const data = await res.json();
        const reviews = data.success && Array.isArray(data.reviews) ? data.reviews : [];
        const avg = reviews.length ? (reviews.reduce((s, r) => s + Number(r.rating), 0) / reviews.length).toFixed(1) : '0.0';

        section.innerHTML = `
            <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:1rem; margin-bottom:1.25rem;">
                <div>
                    <h2 style="margin:0; font-size:1.25rem; display:flex; align-items:center; gap:0.5rem;">
                        <ion-icon name="chatbubble-ellipses-outline" style="color:var(--accent);"></ion-icon> รีวิวจากผู้ใช้งานจริงสำหรับรุ่นนี้
                    </h2>
                    <p style="margin:0.25rem 0 0; font-size:0.86rem; color:var(--text-secondary);">
                        ${reviews.length > 0 ? `คะแนนเฉลี่ย ⭐ ${avg} / 5.0 จาก ${reviews.length} รีวิว` : 'ยังไม่มีรีวิวสำหรับรุ่นนี้ เป็นคนแรกที่มารีวิวได้เลย!'}
                    </p>
                </div>
            </div>
            <div id="product-reviews-list" style="display:grid; grid-template-columns:repeat(auto-fill, minmax(260px, 1fr)); gap:1rem; margin-bottom:1.5rem;">
                ${reviews.map(r => `
                    <div style="padding:1rem; border-radius:12px; background:var(--bg-primary); border:1px solid var(--border-color);">
                        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.45rem;">
                            <span style="color:#f6ad55; font-size:0.95rem;">${'★'.repeat(Number(r.rating))}${'☆'.repeat(5 - Number(r.rating))}</span>
                            ${r.verified_purchase ? '<span class="verified-badge"><ion-icon name="checkmark-circle"></ion-icon> ผู้ซื้อจริง</span>' : ''}
                        </div>
                        <p style="font-size:0.88rem; line-height:1.55; margin:0 0 0.7rem;">"${escapeHtml(r.comment)}"</p>
                        <div style="font-size:0.78rem; color:var(--text-secondary); font-weight:600;">${escapeHtml(r.user_name)}</div>
                    </div>
                `).join('')}
            </div>
            <div id="product-review-form-wrap" style="border-top:1px solid var(--border-color); padding-top:1.2rem;">
                <h4 style="margin:0 0 0.75rem; font-size:0.95rem;">เขียนรีวิวแว่นรุ่นนี้</h4>
                <div style="display:flex; gap:0.35rem; margin-bottom:0.75rem; font-size:1.4rem; color:#f6ad55; cursor:pointer;" id="prod-star-picker">
                    ${[1, 2, 3, 4, 5].map(n => `<ion-icon name="star" data-star="${n}" onclick="setProductReviewRating(${n})"></ion-icon>`).join('')}
                </div>
                <textarea id="prod-review-comment" placeholder="แชร์ความประทับใจ ความสบายในการสวมใส่ หรือคุณภาพเลนส์..." style="width:100%; min-height:76px; padding:0.75rem; border:1px solid var(--border-color); border-radius:10px; background:var(--bg-primary); color:var(--text-primary); font-family:inherit; margin-bottom:0.75rem;"></textarea>
                <button type="button" class="btn btn-primary" onclick="submitProductReview()" style="border-radius:999px; padding:0.6rem 1.3rem; font-size:0.86rem;">
                    <ion-icon name="send-outline"></ion-icon> ส่งรีวิวสินค้า
                </button>
            </div>
        `;
    } catch (_) {}
}

function setProductReviewRating(n) {
    productReviewRating = n;
    document.querySelectorAll('#prod-star-picker ion-icon').forEach(icon => {
        const starVal = Number(icon.getAttribute('data-star'));
        icon.setAttribute('name', starVal <= n ? 'star' : 'star-outline');
    });
}
window.setProductReviewRating = setProductReviewRating;

async function submitProductReview() {
    if (!currentUser) {
        if (typeof showToast === 'function') showToast('กรุณาเข้าสู่ระบบก่อนส่งรีวิวครับ', 'info');
        window.location.href = `/login.html?redirect=${encodeURIComponent(window.location.pathname + window.location.search)}`;
        return;
    }
    const commentEl = document.getElementById('prod-review-comment');
    const comment = (commentEl?.value || '').trim();
    if (!comment) {
        if (typeof showToast === 'function') showToast('กรุณากรอกข้อความรีวิวก่อนส่งครับ', 'error');
        return;
    }
    try {
        const res = await apiFetch('/api/reviews', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                product_id: currentProduct.id,
                product_name: currentProduct.name,
                rating: productReviewRating,
                comment
            })
        });
        const data = await res.json();
        if (data.success) {
            if (typeof showToast === 'function') showToast(data.verified_purchase ? 'ส่งรีวิวสำเร็จ (ติดป้ายผู้ซื้อจริง ✓)' : 'ส่งรีวิวสำเร็จ ขอบคุณครับ!', 'success');
            if (commentEl) commentEl.value = '';
            loadProductSpecificReviews(currentProduct.id);
        } else {
            if (typeof showToast === 'function') showToast(data.message || 'ส่งรีวิวไม่สำเร็จ', 'error');
        }
    } catch (_) {
        if (typeof showToast === 'function') showToast('ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ได้', 'error');
    }
}
window.submitProductReview = submitProductReview;

function lockPageScroll() {
    if (typeof window.lockModalScroll === 'function') {
        window.lockModalScroll();
    } else {
        document.documentElement.classList.add('modal-locked');
        document.body.classList.add('modal-locked');
    }
}

function unlockPageScroll() {
    if (typeof window.unlockModalScroll === 'function') {
        window.unlockModalScroll();
    } else {
        document.documentElement.classList.remove('modal-locked');
        document.body.classList.remove('modal-locked');
    }
}

// AR/3D Modal Logic (Powered by MindAR Face Tracking & Three.js 6-DOF)
function openAR3DModal(mode = '3d') {
    if (!currentProduct) return;
    
    const modal = document.getElementById('ar-3d-modal');
    if (!modal) return;
    
    // Populate Right Side Details
    const brandEl = document.getElementById('modal-product-brand');
    const titleEl = document.getElementById('modal-product-title');
    const skuEl = document.getElementById('modal-product-sku');
    if (brandEl) brandEl.textContent = currentProduct.brand || 'PRADA';
    if (titleEl) titleEl.textContent = currentProduct.name;
    if (skuEl) skuEl.textContent = `SKU: #BW-${currentProduct.id.toString().padStart(3, '0')}`;
    
    // Set Price (Calculate with current lens selection)
    const lensSelect = document.getElementById('lens-type-select');
    let addon = 0;
    if (lensSelect) {
        const selectedOption = lensSelect.options[lensSelect.selectedIndex];
        if (selectedOption) addon = parseInt(selectedOption.getAttribute('data-addon') || 0);
    }
    const basePrice = typeof currentProduct.price === 'string' ? parseFloat(currentProduct.price.replace(/,/g, '')) : currentProduct.price;
    const totalPrice = basePrice + addon;
    const priceEl = document.getElementById('modal-product-price');
    if (priceEl) {
        priceEl.textContent = `THB ${totalPrice.toLocaleString('en-US', {minimumFractionDigits: 0, maximumFractionDigits: 0})}`;
    }
    
    // Set 3D Model in model-viewer for 3D 360° preview
    const modelViewer = document.getElementById('product-model-viewer');
    const modelUrl = currentProduct.model_3d_url || currentProduct.model3d || '/assets/models/prada_vintage.glb';
    if (modelViewer && modelUrl) {
        modelViewer.src = modelUrl;
        const isModel4 = (modelUrl && (modelUrl.toLowerCase().includes('model4') || modelUrl.toLowerCase().includes('glasses model4'))) ||
            currentProduct.id === 34 || (currentProduct.name && currentProduct.name.toLowerCase().includes('classic retro round gold'));
        if (isModel4) {
            modelViewer.setAttribute('orientation', '0deg 0deg 90deg');
        } else {
            modelViewer.removeAttribute('orientation');
        }
    }
    
    modal.style.display = 'flex';
    lockPageScroll();
    
    requestAnimationFrame(() => {
        switchAR3DView(mode);
    });
}

function closeAR3DModal() {
    const modal = document.getElementById('ar-3d-modal');
    if (modal) {
        modal.style.display = 'none';
    }
    // Stop MindAR engine
    if (typeof window.stopARVirtualTryOn === 'function') {
        window.stopARVirtualTryOn();
    }
    isARStarting = false;
    cameraPermissionGranted = false;
    showCameraPermissionGate();
    unlockPageScroll();
}

function showCameraPermissionGate(message = 'ระบบจะใช้ภาพจากกล้องเพื่อติดตามใบหน้าแบบเรียลไทม์ ภาพจะไม่ถูกอัปโหลดหรือบันทึกไว้', isError = false) {
    const gate = document.getElementById('camera-permission-gate');
    const messageEl = document.getElementById('camera-permission-message');
    const button = document.getElementById('camera-permission-btn');
    if (gate) gate.hidden = false;
    if (messageEl) {
        messageEl.textContent = message;
        messageEl.classList.toggle('error', isError);
    }
    if (button) {
        button.disabled = false;
        button.innerHTML = '<ion-icon name="shield-checkmark-outline"></ion-icon> อนุญาตและเปิดกล้อง';
    }
}

function hideCameraPermissionGate() {
    const gate = document.getElementById('camera-permission-gate');
    if (gate) gate.hidden = true;
}

function getCameraPermissionErrorMessage(error) {
    switch (error && error.name) {
        case 'NotAllowedError':
        case 'SecurityError':
            return 'ยังไม่ได้รับอนุญาตให้ใช้กล้อง หากเคยกดบล็อก โปรดเปิดสิทธิ์กล้องจากไอคอนรูปกุญแจหรือการตั้งค่าเว็บไซต์ แล้วลองอีกครั้ง';
        case 'NotFoundError':
        case 'DevicesNotFoundError':
            return 'ไม่พบกล้องบนอุปกรณ์นี้ โปรดเชื่อมต่อหรือเปิดใช้งานกล้องแล้วลองอีกครั้ง';
        case 'NotReadableError':
        case 'TrackStartError':
            return 'กล้องกำลังถูกใช้งานโดยแอปอื่น โปรดปิดแอปที่ใช้กล้องแล้วลองอีกครั้ง';
        case 'OverconstrainedError':
            return 'ไม่พบกล้องที่รองรับการตั้งค่าที่ต้องการ กรุณาลองใช้กล้องหรือเบราว์เซอร์อื่น';
        default:
            return 'ไม่สามารถเริ่มกล้องได้ กรุณาตรวจสอบสิทธิ์กล้องและลองใหม่อีกครั้ง';
    }
}

async function startProductAR() {
    if (isARStarting || !currentProduct) return;

    const viewport = document.getElementById('mindar-ar-viewport');
    if (!viewport) return;

    if (typeof window.startARVirtualTryOn !== 'function') {
        let tries = 0;
        while (typeof window.startARVirtualTryOn !== 'function' && tries < 20) {
            await new Promise(r => setTimeout(r, 100));
            tries++;
        }
        if (typeof window.startARVirtualTryOn !== 'function') {
            showCameraPermissionGate('กำลังโหลดระบบติดตามใบหน้า กรุณากดลองใหม่อีกครั้ง', true);
            return;
        }
    }

    isARStarting = true;
    hideCameraPermissionGate();
    try {
        await window.startARVirtualTryOn(viewport, currentProduct);
        cameraPermissionGranted = true;
    } catch (error) {
        console.error('AR Virtual Try-On failed:', error);
        cameraPermissionGranted = false;
        showCameraPermissionGate(getCameraPermissionErrorMessage(error), true);
        if (typeof showToast === 'function') {
            showToast('เปิดกล้องไม่สำเร็จ กรุณาตรวจสอบสิทธิ์กล้อง', 'error');
        }
    } finally {
        isARStarting = false;
    }
}

async function requestCameraPermissionAndStart() {
    if (isARStarting) return;

    const button = document.getElementById('camera-permission-btn');
    const messageEl = document.getElementById('camera-permission-message');
    if (button) {
        button.disabled = true;
        button.innerHTML = '<ion-icon name="sync-outline" style="animation: spin 1s linear infinite;"></ion-icon> กำลังขอสิทธิ์กล้อง...';
    }
    if (messageEl) {
        messageEl.textContent = 'เมื่อเบราว์เซอร์แสดงคำถาม โปรดเลือก “อนุญาต” เพื่อเริ่มลองแว่น';
        messageEl.classList.remove('error');
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        showCameraPermissionGate('เบราว์เซอร์นี้ไม่รองรับการเปิดกล้องบนหน้าเว็บ กรุณาเปิดผ่าน HTTPS ด้วย Chrome หรือ Safari รุ่นล่าสุด', true);
        return;
    }

    await startProductAR();
}

async function switchAR3DView(mode) {
    const arContainer = document.getElementById('modal-ar-view-container');
    const tdContainer = document.getElementById('modal-3d-view-container');
    const arBtn = document.getElementById('ar-toggle-btn');
    const tdBtn = document.getElementById('3d-toggle-btn');
    const resetBtn = document.querySelector('.ar-reset-btn');

    if (mode === 'ar') {
        if (arContainer) arContainer.classList.add('active');
        if (tdContainer) tdContainer.classList.remove('active');
        if (arBtn) arBtn.classList.add('active');
        if (tdBtn) tdBtn.classList.remove('active');
        if (resetBtn) resetBtn.style.display = 'flex';
        
        await requestCameraPermissionAndStart();
    } else {
        if (arContainer) arContainer.classList.remove('active');
        if (tdContainer) tdContainer.classList.add('active');
        if (arBtn) arBtn.classList.remove('active');
        if (tdBtn) tdBtn.classList.add('active');
        if (resetBtn) resetBtn.style.display = 'none';
        
        // Stop AR when switching to 3D Orbit mode
        if (typeof window.stopARVirtualTryOn === 'function') {
            window.stopARVirtualTryOn();
        }
        isARStarting = false;
        cameraPermissionGranted = false;
        showCameraPermissionGate();
    }
}

async function handleResetARButtonClick() {
    // Re-center AR tracking safely without recursing into window.resetARView
    if (currentProduct) {
        if (typeof window.resetARView === 'function') {
            window.resetARView();
        }
        if (typeof window.isARVirtualTryOnRunning === 'function' && !window.isARVirtualTryOnRunning()) {
            await requestCameraPermissionAndStart();
        }
    }
}
window.handleResetARButtonClick = handleResetARButtonClick;

// Close modal when clicking outside or pressing Escape
window.addEventListener('click', (event) => {
    const modal = document.getElementById('ar-3d-modal');
    if (event.target === modal) {
        closeAR3DModal();
    }
});

window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
        const modal = document.getElementById('ar-3d-modal');
        if (modal && modal.style.display !== 'none') {
            closeAR3DModal();
        }
    }
});

// Prevent background scrolling when mouse wheel or touch is used over the AR/3D modal
document.addEventListener('DOMContentLoaded', () => {
    const ar3dModal = document.getElementById('ar-3d-modal');
    if (ar3dModal) {
        ar3dModal.addEventListener('wheel', (e) => {
            // Allow wheel zoom exclusively inside 3D model-viewer; block window scroll otherwise
            if (!e.target.closest('model-viewer')) {
                e.preventDefault();
            }
        }, { passive: false });

        ar3dModal.addEventListener('touchmove', (e) => {
            if (!e.target.closest('model-viewer')) {
                e.preventDefault();
            }
        }, { passive: false });
    }
});
