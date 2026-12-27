// ==========================================================================
// BAAN WAENTA — AI FACE SHAPE & OPTICAL PD ANALYZER STUDIO
// Powered by Google MediaPipe Face Landmarker (478 3D Landmarks + Iris)
// ==========================================================================

let allCatalogProducts = [];
let webcamStream = null;
let faceLandmarker = null;
let legacyFaceMesh = null;
let aiEngineType = null; // 'tasks-vision' | 'legacy-facemesh'
let isModelReady = false;
let isScanning = false;
let latestAnalysisResult = null;

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>'"]/g, c => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
    })[c]);
}

function getThaiFrameShape(shape) {
    const map = {
        Round: 'ทรงกลม (Round)',
        Square: 'ทรงเหลี่ยม (Square)',
        Oval: 'ทรงรี (Oval)',
        CatEye: 'ทรงแคทอาย (CatEye)',
        Aviator: 'ทรงนักบิน (Aviator)'
    };
    return map[shape] || shape || 'ทั่วไป';
}

// ==========================================================================
// 1. INITIALIZATION & THEME
// ==========================================================================
document.addEventListener('DOMContentLoaded', () => {
    initTheme();
    checkUserLogin();
    fetchCatalogProducts();
    initAIFaceModel();
});

function initTheme() {
    const savedTheme = localStorage.getItem('baan_waenta_theme') || 'light';
    document.documentElement.setAttribute('data-theme', savedTheme);
    updateThemeIcon(savedTheme);
}

function toggleTheme() {
    const current = document.documentElement.getAttribute('data-theme') || 'light';
    const next = current === 'light' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem('baan_waenta_theme', next);
    updateThemeIcon(next);
}
window.toggleTheme = toggleTheme;

function updateThemeIcon(theme) {
    document.querySelectorAll('#theme-icon, .theme-icon-indicator').forEach(icon => {
        icon.setAttribute('name', theme === 'dark' ? 'sunny-outline' : 'moon-outline');
    });
}

function toggleMobileCategoryMenu(event) {
    if (event) event.stopPropagation();
    document.getElementById('mobile-cat-dropdown-menu')?.classList.toggle('show');
}
function closeMobileCategoryMenu() {
    document.getElementById('mobile-cat-dropdown-menu')?.classList.remove('show');
}
document.addEventListener('click', (e) => {
    if (!e.target.closest('.mobile-dropdown-container')) closeMobileCategoryMenu();
});
window.toggleMobileCategoryMenu = toggleMobileCategoryMenu;
window.closeMobileCategoryMenu = closeMobileCategoryMenu;

async function checkUserLogin() {
    try {
        const res = await fetch('/api/auth/me', { credentials: 'same-origin' });
        if (!res.ok) return;
        const data = await res.json();
        if (data.user?.role === 'admin') {
            const adminNav = document.getElementById('admin-nav');
            const mobileAdminNav = document.getElementById('mobile-admin-nav');
            if (adminNav) adminNav.style.display = 'block';
            if (mobileAdminNav) mobileAdminNav.style.display = 'inline-flex';
        }
    } catch (_) {}
}

async function fetchCatalogProducts() {
    try {
        const res = await fetch('/api/products');
        const data = await res.json();
        if (data.success && Array.isArray(data.products)) {
            allCatalogProducts = data.products;
        }
    } catch (err) {
        console.warn('Could not load catalog products:', err);
    }
}

// ==========================================================================
// 2. AI MODEL LOADER (MediaPipe Tasks Vision FaceLandmarker + Legacy Fallback)
// ==========================================================================
function setModelStatus(text, ok = false) {
    const el = document.getElementById('ai-model-status-text');
    if (el) el.innerText = text;
    const icon = document.querySelector('#ai-model-status ion-icon');
    if (icon) {
        icon.setAttribute('name', ok ? 'checkmark-circle-outline' : 'hardware-chip-outline');
        icon.style.color = ok ? '#10b981' : 'var(--accent)';
    }
}

async function initAIFaceModel() {
    if (isModelReady) return true;
    setModelStatus('กำลังโหลดโมเดล AI Google MediaPipe Face Landmarker (478 จุด 3D + Iris)...');

    // Primary: @mediapipe/tasks-vision FaceLandmarker (Latest high-precision 3D model)
    try {
        const vision = await import('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/+esm');
        const filesetResolver = await vision.FilesetResolver.forVisionTasks(
            'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm'
        );
        try {
            faceLandmarker = await vision.FaceLandmarker.createFromOptions(filesetResolver, {
                baseOptions: {
                    modelAssetPath: 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task',
                    delegate: 'GPU'
                },
                runningMode: 'IMAGE',
                numFaces: 1,
                outputFaceBlendshapes: false,
                outputFacialTransformationMatrixes: true
            });
        } catch (_) {
            // CPU fallback if WebGL delegate unavailable on device
            faceLandmarker = await vision.FaceLandmarker.createFromOptions(filesetResolver, {
                baseOptions: {
                    modelAssetPath: 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task',
                    delegate: 'CPU'
                },
                runningMode: 'IMAGE',
                numFaces: 1,
                outputFaceBlendshapes: false,
                outputFacialTransformationMatrixes: true
            });
        }
        aiEngineType = 'tasks-vision';
        isModelReady = true;
        setModelStatus('โมเดล AI พร้อมใช้งานแล้ว (MediaPipe Face Landmarker 478 จุด 3D + Iris)', true);
        return true;
    } catch (primaryErr) {
        console.warn('Tasks Vision FaceLandmarker failed, falling back to MediaPipe FaceMesh:', primaryErr);
    }

    // Fallback: @mediapipe/face_mesh@0.4 (still 478 landmarks with refineLandmarks=true)
    try {
        const FaceMeshClass = window.FaceMesh;
        if (!FaceMeshClass) throw new Error('FaceMesh script not loaded');
        legacyFaceMesh = new FaceMeshClass({
            locateFile: (file) => `https://cdn.jsdelivr.net/npm/@mediapipe/face_mesh@0.4/${file}`
        });
        legacyFaceMesh.setOptions({
            maxNumFaces: 1,
            refineLandmarks: true,
            minDetectionConfidence: 0.5,
            minTrackingConfidence: 0.5
        });
        aiEngineType = 'legacy-facemesh';
        isModelReady = true;
        setModelStatus('โมเดล AI พร้อมใช้งานแล้ว (MediaPipe Face Mesh 478 จุด + Iris)', true);
        return true;
    } catch (fallbackErr) {
        console.error('All AI face models failed to initialize:', fallbackErr);
        setModelStatus('ไม่สามารถโหลดโมเดล AI จากเครือข่ายได้ กรุณาตรวจสอบอินเทอร์เน็ตแล้วรีเฟรชหน้านี้');
        return false;
    }
}

async function detectFaceLandmarksOnCanvas(sourceCanvas) {
    if (!isModelReady) {
        const ok = await initAIFaceModel();
        if (!ok) throw new Error('ไม่สามารถโหลดโมเดล AI ได้');
    }

    if (aiEngineType === 'tasks-vision' && faceLandmarker) {
        const result = faceLandmarker.detect(sourceCanvas);
        if (result && result.faceLandmarks && result.faceLandmarks.length > 0) {
            return {
                landmarks: result.faceLandmarks[0],
                matrix: result.facialTransformationMatrixes?.[0]?.data || null
            };
        }
        return null;
    }

    if (aiEngineType === 'legacy-facemesh' && legacyFaceMesh) {
        return await new Promise((resolve, reject) => {
            const timeout = setTimeout(() => reject(new Error('AI analysis timed out')), 15000);
            legacyFaceMesh.onResults((results) => {
                clearTimeout(timeout);
                if (results?.multiFaceLandmarks?.length > 0) {
                    resolve({ landmarks: results.multiFaceLandmarks[0], matrix: null });
                } else {
                    resolve(null);
                }
            });
            legacyFaceMesh.send({ image: sourceCanvas }).catch(err => {
                clearTimeout(timeout);
                reject(err);
            });
        });
    }

    return null;
}

// ==========================================================================
// 3. CAMERA & PHOTO CAPTURE FLOW
// ==========================================================================
async function startAICamera() {
    if (isScanning) return;
    stopWebcamStream();

    const video = document.getElementById('ai-webcam-video');
    const idleOverlay = document.getElementById('ai-idle-overlay');
    const guide = document.getElementById('ai-face-guide');
    const resultCanvas = document.getElementById('ai-result-canvas');
    const overlayCanvas = document.getElementById('ai-overlay-canvas');

    try {
        webcamStream = await navigator.mediaDevices.getUserMedia({
            video: {
                facingMode: 'user',
                width: { ideal: 1280 },
                height: { ideal: 960 }
            },
            audio: false
        });
        video.srcObject = webcamStream;
        await video.play();

        if (idleOverlay) idleOverlay.style.display = 'none';
        if (resultCanvas) resultCanvas.style.display = 'none';
        if (overlayCanvas) {
            const octx = overlayCanvas.getContext('2d');
            octx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
        }
        video.style.display = 'block';
        if (guide) guide.classList.add('active');

        document.getElementById('ai-shutter-btn').style.display = 'inline-flex';
        document.getElementById('ai-switch-upload-btn').style.display = 'inline-flex';
        document.getElementById('ai-stop-cam-btn').style.display = 'inline-flex';
        document.getElementById('ai-rescan-btn').style.display = 'none';
        document.getElementById('ai-results-section').classList.remove('show');
    } catch (err) {
        console.error('Camera permission error:', err);
        if (typeof showToast === 'function') {
            showToast('ไม่สามารถเปิดกล้องได้ กรุณาอนุญาตสิทธิ์กล้อง หรือเลือกอัปโหลดรูปภาพแทนครับ', 'error');
        } else {
            alert('ไม่สามารถเปิดกล้องได้ กรุณาอนุญาตสิทธิ์กล้อง หรือเลือกอัปโหลดรูปภาพแทนครับ');
        }
    }
}
window.startAICamera = startAICamera;

function stopWebcamStream() {
    if (webcamStream) {
        try { webcamStream.getTracks().forEach(t => t.stop()); } catch (_) {}
        webcamStream = null;
    }
    const video = document.getElementById('ai-webcam-video');
    if (video) {
        video.srcObject = null;
        video.style.display = 'none';
    }
}

function stopAICameraToIdle() {
    stopWebcamStream();
    document.getElementById('ai-face-guide')?.classList.remove('active');
    document.getElementById('ai-idle-overlay').style.display = 'block';
    document.getElementById('ai-shutter-btn').style.display = 'none';
    document.getElementById('ai-switch-upload-btn').style.display = 'none';
    document.getElementById('ai-stop-cam-btn').style.display = 'none';
}
window.stopAICameraToIdle = stopAICameraToIdle;

function resetAIStudio() {
    if (isScanning) return;
    stopWebcamStream();
    latestAnalysisResult = null;
    const resultCanvas = document.getElementById('ai-result-canvas');
    const overlayCanvas = document.getElementById('ai-overlay-canvas');
    if (resultCanvas) {
        resultCanvas.style.display = 'none';
        resultCanvas.getContext('2d').clearRect(0, 0, resultCanvas.width, resultCanvas.height);
    }
    if (overlayCanvas) {
        overlayCanvas.getContext('2d').clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
    }
    document.getElementById('ai-scan-fx')?.classList.remove('active');
    document.getElementById('ai-face-guide')?.classList.remove('active');
    document.getElementById('ai-idle-overlay').style.display = 'block';
    document.getElementById('ai-shutter-btn').style.display = 'none';
    document.getElementById('ai-switch-upload-btn').style.display = 'none';
    document.getElementById('ai-stop-cam-btn').style.display = 'none';
    document.getElementById('ai-rescan-btn').style.display = 'none';
    document.getElementById('ai-results-section').classList.remove('show');
    const uploadInput = document.getElementById('ai-photo-upload');
    if (uploadInput) uploadInput.value = '';
}
window.resetAIStudio = resetAIStudio;

async function captureAndAnalyze() {
    if (isScanning) return;
    const video = document.getElementById('ai-webcam-video');
    if (!video || !video.videoWidth || !video.videoHeight) {
        if (typeof showToast === 'function') showToast('กล้องยังไม่พร้อม กรุณารอสักครู่แล้วกดถ่ายใหม่ครับ', 'info');
        return;
    }

    const resultCanvas = document.getElementById('ai-result-canvas');
    const w = video.videoWidth;
    const h = video.videoHeight;
    resultCanvas.width = w;
    resultCanvas.height = h;
    const ctx = resultCanvas.getContext('2d');

    // Mirror captured selfie to match the user's preview naturally
    ctx.save();
    ctx.translate(w, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(video, 0, 0, w, h);
    ctx.restore();

    stopWebcamStream();
    document.getElementById('ai-face-guide')?.classList.remove('active');
    document.getElementById('ai-idle-overlay').style.display = 'none';
    resultCanvas.style.display = 'block';

    await runAIAnalysisPipeline(resultCanvas);
}
window.captureAndAnalyze = captureAndAnalyze;

function handleUploadedFacePhoto(event) {
    const file = event.target?.files?.[0];
    if (!file || isScanning) return;
    const reader = new FileReader();
    reader.onload = (e) => {
        const img = new Image();
        img.onload = async () => {
            stopWebcamStream();
            const resultCanvas = document.getElementById('ai-result-canvas');
            const maxDim = 1280;
            let w = img.naturalWidth || img.width;
            let h = img.naturalHeight || img.height;
            if (Math.max(w, h) > maxDim) {
                const ratio = maxDim / Math.max(w, h);
                w = Math.round(w * ratio);
                h = Math.round(h * ratio);
            }
            resultCanvas.width = w;
            resultCanvas.height = h;
            const ctx = resultCanvas.getContext('2d');
            ctx.drawImage(img, 0, 0, w, h);

            document.getElementById('ai-face-guide')?.classList.remove('active');
            document.getElementById('ai-idle-overlay').style.display = 'none';
            resultCanvas.style.display = 'block';

            await runAIAnalysisPipeline(resultCanvas);
        };
        img.src = e.target.result;
    };
    reader.readAsDataURL(file);
}
window.handleUploadedFacePhoto = handleUploadedFacePhoto;

// ==========================================================================
// 4. CLINICAL-GRADE GEOMETRIC FACE SHAPE + IRIS PD ANALYSIS ENGINE
// ==========================================================================
const FACE_PROFILES = {
    Oval: {
        thName: 'หน้ารูปไข่ (Oval)',
        summary: 'สัดส่วนใบหน้าสมดุลที่สุด ความยาวใบหน้ามากกว่าความกว้างโหนกแก้มเล็กน้อย กรามโค้งมนรับกับหน้าผากอย่างลงตัว ใส่แว่นได้แทบทุกทรง',
        idealFrames: ['Square', 'CatEye', 'Round', 'Oval', 'Aviator'],
        primaryFrames: ['Square', 'CatEye'],
        secondaryFrames: ['Round', 'Oval', 'Aviator'],
        tip: 'เหมาะอย่างยิ่งกับกรอบทรงเหลี่ยมมน ทรงแคทอาย หรือทรงกลมที่ความกว้างพอดีกับโหนกแก้ม'
    },
    Round: {
        thName: 'หน้าทรงกลม (Round)',
        summary: 'ความกว้างโหนกแก้มใกล้เคียงกับความยาวใบหน้า ช่วงกรามและคางโค้งมนละมุน ไม่มีเหลี่ยมมุมชัดเจน',
        idealFrames: ['Square', 'CatEye', 'Aviator'],
        primaryFrames: ['Square', 'CatEye'],
        secondaryFrames: ['Aviator', 'Oval'],
        tip: 'แนะนำกรอบทรงเหลี่ยม (Square) หรือแคทอาย (Cat-Eye) เพื่อเพิ่มมิติความคมและช่วยให้ใบหน้าดูเรียวยาวขึ้น'
    },
    Square: {
        thName: 'หน้าทรงเหลี่ยม (Square)',
        summary: 'ความกว้างหน้าผาก โหนกแก้ม และแนวกรามใกล้เคียงกัน มีสันกรามชัดเจนและโครงหน้าดูมีเอกลักษณ์คมเข้ม',
        idealFrames: ['Round', 'Oval', 'Aviator'],
        primaryFrames: ['Round', 'Oval'],
        secondaryFrames: ['Aviator', 'CatEye'],
        tip: 'แนะนำกรอบทรงกลม (Round) หรือทรงรี (Oval) เส้นโค้งของกรอบจะช่วยลดความคมของกรามให้ใบหน้าดูซอฟต์ลง'
    },
    Oblong: {
        thName: 'หน้าทรงยาว (Oblong / Rectangle)',
        summary: 'ความยาวใบหน้าเด่นชัดกว่าความกว้างโหนกแก้ม แนวข้างแก้มและกรามค่อนข้างตรงยาว',
        idealFrames: ['Square', 'Round', 'Aviator'],
        primaryFrames: ['Round', 'Square'],
        secondaryFrames: ['Aviator', 'CatEye'],
        tip: 'แนะนำกรอบทรงสูง (Oversized) ทรงกลม หรือทรงเหลี่ยมกรอบชัด เพื่อช่วยตัดช่วงความยาวของใบหน้าให้สมดุล'
    },
    Heart: {
        thName: 'หน้าทรงหัวใจ (Heart)',
        summary: 'หน้าผากและโหนกแก้มกว้างเด่น แล้วค่อยๆ เรียวเล็กลงสู่ปลายคางที่แหลมละมุน',
        idealFrames: ['Oval', 'Round', 'Aviator'],
        primaryFrames: ['Oval', 'Round'],
        secondaryFrames: ['Aviator', 'Square'],
        tip: 'แนะนำกรอบทรงรี (Oval) ทรงกลมขอบบาง หรือทรงนักบิน เพื่อถ่วงสมดุลช่วงหน้าผากกับคางให้กลมกลืน'
    },
    Diamond: {
        thName: 'หน้าทรงเพชร (Diamond)',
        summary: 'โหนกแก้มเด่นและกว้างที่สุดบนใบหน้า ขณะที่หน้าผากและแนวกราม/คางแคบเรียวกว่าอย่างชัดเจน',
        idealFrames: ['CatEye', 'Oval', 'Round'],
        primaryFrames: ['CatEye', 'Round'],
        secondaryFrames: ['Oval', 'Square'],
        tip: 'แนะนำกรอบทรงแคทอาย (Cat-Eye) ทรงกลม หรือทรงรี เพื่อเน้นช่วงตาและลดความเด่นของโหนกแก้ม'
    },
    Triangle: {
        thName: 'หน้าทรงสามเหลี่ยม (Triangle)',
        summary: 'แนวกรามด้านล่างกว้างและเด่นกว่าช่วงหน้าผาก ทำให้โครงหน้าส่วนล่างมีน้ำหนักมากกว่าส่วนบน',
        idealFrames: ['CatEye', 'Aviator', 'Square'],
        primaryFrames: ['CatEye', 'Aviator'],
        secondaryFrames: ['Square', 'Oval'],
        tip: 'แนะนำกรอบแคทอาย (Cat-Eye) หรือกรอบบนหนา (Browline/Half-Rim) เพื่อดึงสายตาและเพิ่มความกว้างช่วงบนของใบหน้า'
    }
};

function computeClinicalFaceMetrics(landmarks, width, height) {
    const pt = (idx) => {
        const l = landmarks[idx];
        return { x: l.x * width, y: l.y * height, z: (l.z || 0) * width };
    };

    // 1. Pupil centers (Iris landmarks 468 & 473 with safe eye fallback)
    const leftEyeCenter = landmarks[468] ? pt(468) : { x: (pt(33).x + pt(133).x) / 2, y: (pt(33).y + pt(133).y) / 2, z: 0 };
    const rightEyeCenter = landmarks[473] ? pt(473) : { x: (pt(362).x + pt(263).x) / 2, y: (pt(362).y + pt(263).y) / 2, z: 0 };
    const noseBridge = pt(168);

    // Roll angle normalization (de-rotate face so eyes are perfectly horizontal)
    const rollAngle = Math.atan2(rightEyeCenter.y - leftEyeCenter.y, rightEyeCenter.x - leftEyeCenter.x);
    const cosR = Math.cos(-rollAngle);
    const sinR = Math.sin(-rollAngle);
    const cx = noseBridge.x;
    const cy = noseBridge.y;

    const norm = (idx) => {
        const p = pt(idx);
        const dx = p.x - cx;
        const dy = p.y - cy;
        return {
            x: dx * cosR - dy * sinR,
            y: dx * sinR + dy * cosR,
            z: p.z
        };
    };

    const dist2D = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

    // 2. Yaw estimation (head turn left/right) for perspective compensation
    const cheekL = norm(234);
    const cheekR = norm(454);
    const leftCheekSpan = Math.abs(cheekL.x);
    const rightCheekSpan = Math.abs(cheekR.x);
    const yawAsymmetry = Math.abs(leftCheekSpan - rightCheekSpan) / Math.max(leftCheekSpan + rightCheekSpan, 1);
    const yawCompensation = 1 + Math.min(0.12, yawAsymmetry * 0.45);

    // 3. Key horizontal widths (Roll-normalized)
    const foreheadW = (dist2D(norm(103), norm(332)) + dist2D(norm(54), norm(284))) / 2;
    const cheekboneW = Math.max(dist2D(cheekL, cheekR), dist2D(norm(127), norm(356)));
    const jawW = (dist2D(norm(58), norm(288)) + dist2D(norm(172), norm(397))) / 2;
    const chinW = dist2D(norm(149), norm(378));

    // 4. Rule-of-Thirds true hairline estimation (landmark 10 is mid-upper forehead, NOT hairline!)
    const p10 = norm(10);      // top forehead landmark
    const pGlabella = norm(9); // between eyebrows
    const pNoseBase = norm(2); // subnasale
    const pChin = norm(152);   // menton (bottom of chin)

    const lowerThird = Math.max(10, pChin.y - pNoseBase.y);
    const middleThird = Math.max(10, pNoseBase.y - pGlabella.y);
    const avgThird = (lowerThird + middleThird) / 2;
    const observedForehead = Math.max(5, pGlabella.y - p10.y);
    // Blend landmark 10 + anatomical upper third so hairline height is realistic across all faces
    const estimatedUpperThird = Math.max(observedForehead * 1.18, avgThird * 0.94);
    const estimatedTopY = pGlabella.y - estimatedUpperThird;
    const faceLength = Math.max(1, pChin.y - estimatedTopY);

    // 5. Jaw angle (sharpness of jaw corner -> distinguishes Square vs Round/Oval)
    const angleBetween = (a, b, c) => {
        const v1x = a.x - b.x, v1y = a.y - b.y;
        const v2x = c.x - b.x, v2y = c.y - b.y;
        const dot = v1x * v2x + v1y * v2y;
        const mag = Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y);
        if (!mag) return 135;
        return Math.acos(Math.max(-1, Math.min(1, dot / mag))) * (180 / Math.PI);
    };
    const leftJawAngle = angleBetween(cheekL, norm(172), pChin);
    const rightJawAngle = angleBetween(cheekR, norm(397), pChin);
    const avgJawAngle = (leftJawAngle + rightJawAngle) / 2;

    // 6. Ratios
    const lengthToWidth = faceLength / Math.max(cheekboneW, 1);
    const foreheadRatio = foreheadW / Math.max(cheekboneW, 1);
    const jawRatio = jawW / Math.max(cheekboneW, 1);
    const chinTaper = chinW / Math.max(jawW, 1);

    // 7. Gaussian Prototype Scoring Model across all 7 Face Shapes
    const prototypes = {
        Oval:     { lw: 1.44, fh: 0.87, jaw: 0.78, taper: 0.56, angle: 141 },
        Round:    { lw: 1.24, fh: 0.87, jaw: 0.82, taper: 0.62, angle: 145 },
        Square:   { lw: 1.30, fh: 0.92, jaw: 0.91, taper: 0.65, angle: 132 },
        Oblong:   { lw: 1.66, fh: 0.89, jaw: 0.84, taper: 0.59, angle: 140 },
        Heart:    { lw: 1.41, fh: 0.96, jaw: 0.72, taper: 0.48, angle: 144 },
        Diamond:  { lw: 1.45, fh: 0.79, jaw: 0.72, taper: 0.49, angle: 143 },
        Triangle: { lw: 1.38, fh: 0.77, jaw: 0.94, taper: 0.66, angle: 135 }
    };

    const weights = { lw: 3.6, fh: 2.8, jaw: 3.4, taper: 2.0, angle: 0.04 };
    const scores = {};
    let sumExp = 0;

    for (const [shapeKey, proto] of Object.entries(prototypes)) {
        const d2 =
            weights.lw * Math.pow(lengthToWidth - proto.lw, 2) +
            weights.fh * Math.pow(foreheadRatio - proto.fh, 2) +
            weights.jaw * Math.pow(jawRatio - proto.jaw, 2) +
            weights.taper * Math.pow(chinTaper - proto.taper, 2) +
            weights.angle * Math.pow((avgJawAngle - proto.angle) / 10, 2);
        const rawScore = Math.exp(-d2 * 4.2);
        scores[shapeKey] = rawScore;
        sumExp += rawScore;
    }

    let bestShape = 'Oval';
    let bestVal = -1;
    for (const [k, v] of Object.entries(scores)) {
        if (v > bestVal) {
            bestVal = v;
            bestShape = k;
        }
    }

    const rawProb = sumExp > 0 ? bestVal / sumExp : 0.75;
    const confidence = Math.min(97, Math.max(76, Math.round(74 + rawProb * 24)));

    // 8. High-Precision Iris PD Estimator (4-point diameter on both eyes, HVID = 11.7 mm)
    let avgIrisPx = null;
    if (landmarks[469] && landmarks[471] && landmarks[470] && landmarks[472] &&
        landmarks[474] && landmarks[476] && landmarks[475] && landmarks[477]) {
        const lH = dist2D(pt(469), pt(471));
        const lV = dist2D(pt(470), pt(472));
        const rH = dist2D(pt(474), pt(476));
        const rV = dist2D(pt(475), pt(477));
        const samples = [lH, lV, rH, rV].filter(v => v > 2);
        if (samples.length >= 2) {
            avgIrisPx = samples.reduce((a, b) => a + b, 0) / samples.length;
        }
    }

    const pupilDistPx = dist2D(leftEyeCenter, rightEyeCenter) * yawCompensation;
    let totalPdMm = 63.0;
    let faceWidthMm = 136;

    if (avgIrisPx && avgIrisPx > 2.5) {
        const mmPerPx = 11.7 / avgIrisPx;
        totalPdMm = pupilDistPx * mmPerPx;
        faceWidthMm = cheekboneW * yawCompensation * mmPerPx;
    } else {
        // Fallback anthropometric ratio (inter-outer-canthus average ~90 mm)
        const outerEyePx = dist2D(pt(33), pt(263)) * yawCompensation;
        const mmPerPx = 90.0 / Math.max(outerEyePx, 1);
        totalPdMm = pupilDistPx * mmPerPx;
        faceWidthMm = cheekboneW * yawCompensation * mmPerPx;
    }

    totalPdMm = Math.round(Math.min(74, Math.max(54, totalPdMm)) * 2) / 2;
    faceWidthMm = Math.round(Math.min(165, Math.max(115, faceWidthMm)));

    // Monocular PD split using nose bridge midline
    const normLeftPupil = landmarks[468] ? norm(468) : { x: -pupilDistPx / 2, y: 0 };
    const normRightPupil = landmarks[473] ? norm(473) : { x: pupilDistPx / 2, y: 0 };
    const lSpan = Math.abs(normLeftPupil.x);
    const rSpan = Math.abs(normRightPupil.x);
    const totalSpan = Math.max(lSpan + rSpan, 1);
    const leftRatio = Math.min(0.54, Math.max(0.46, lSpan / totalSpan));
    const pdLeft = Math.round(totalPdMm * leftRatio * 2) / 2;
    const pdRight = Math.round((totalPdMm - pdLeft) * 2) / 2;

    const fitTier = faceWidthMm < 130 ? 'Narrow' : (faceWidthMm > 142 ? 'Wide' : 'Medium');

    return {
        shapeKey: bestShape,
        profile: FACE_PROFILES[bestShape],
        confidence,
        pd: {
            total: totalPdMm,
            right: pdRight,
            left: pdLeft
        },
        faceWidthMm,
        fitTier,
        yawWarning: yawAsymmetry > 0.16,
        ratios: {
            lengthToWidth: Number(lengthToWidth.toFixed(2)),
            foreheadPct: Math.min(100, Math.round(foreheadRatio * 100)),
            cheekbonePct: 100,
            jawPct: Math.min(100, Math.round(jawRatio * 100)),
            lengthPct: Math.min(100, Math.round((lengthToWidth / 1.75) * 100))
        },
        // Visual keypoints in original canvas pixel coordinates for drawing cool biometric overlay
        visual: {
            leftEyeCenter,
            rightEyeCenter,
            cheekL: pt(234),
            cheekR: pt(454),
            foreheadL: pt(103),
            foreheadR: pt(332),
            jawL: pt(58),
            jawR: pt(288),
            chin: pt(152),
            foreheadTop: pt(10)
        }
    };
}

// ==========================================================================
// 5. CINEMATIC BIOMETRIC AI SCAN ANIMATION + OVERLAY RENDERER
// ==========================================================================
const FACE_OVAL_INDICES = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109];

function drawBiometricOverlay(overlayCanvas, sourceCanvas, landmarks, metrics, stageProgress) {
    const stageRect = document.getElementById('ai-stage').getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    overlayCanvas.width = Math.round(stageRect.width * dpr);
    overlayCanvas.height = Math.round(stageRect.height * dpr);
    const ctx = overlayCanvas.getContext('2d');
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, stageRect.width, stageRect.height);

    // Compute exact letterboxed mapping of #ai-result-canvas (object-fit: contain) inside #ai-stage
    const srcW = sourceCanvas.width;
    const srcH = sourceCanvas.height;
    const scale = Math.min(stageRect.width / srcW, stageRect.height / srcH);
    const drawW = srcW * scale;
    const drawH = srcH * scale;
    const offsetX = (stageRect.width - drawW) / 2;
    const offsetY = (stageRect.height - drawH) / 2;

    const mapPt = (lm) => ({
        x: offsetX + lm.x * drawW,
        y: offsetY + lm.y * drawH
    });

    // Stage 1: Glowing 478 biometric points
    const visibleCount = Math.floor(landmarks.length * Math.min(1, stageProgress * 2.2));
    ctx.fillStyle = 'rgba(56, 189, 248, 0.72)';
    for (let i = 0; i < visibleCount; i += 2) {
        const p = mapPt(landmarks[i]);
        ctx.beginPath();
        ctx.arc(p.x, p.y, 1.35, 0, Math.PI * 2);
        ctx.fill();
    }

    // Stage 2: Face Contour Silhouette & Width Axes
    if (stageProgress >= 0.32) {
        const alpha = Math.min(1, (stageProgress - 0.32) / 0.3);
        ctx.save();
        ctx.strokeStyle = `rgba(96, 165, 250, ${0.88 * alpha})`;
        ctx.lineWidth = 2;
        ctx.shadowColor = '#38bdf8';
        ctx.shadowBlur = 10;
        ctx.beginPath();
        FACE_OVAL_INDICES.forEach((idx, i) => {
            const p = mapPt(landmarks[idx]);
            if (i === 0) ctx.moveTo(p.x, p.y);
            else ctx.lineTo(p.x, p.y);
        });
        ctx.closePath();
        ctx.stroke();

        // Draw Forehead / Cheekbone / Jaw measurement guide lines
        const drawAxis = (idxA, idxB, color) => {
            const a = mapPt(landmarks[idxA]);
            const b = mapPt(landmarks[idxB]);
            ctx.strokeStyle = color;
            ctx.setLineDash([5, 4]);
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.stroke();
            ctx.setLineDash([]);
        };
        drawAxis(103, 332, `rgba(167, 139, 250, ${0.85 * alpha})`);
        drawAxis(234, 454, `rgba(56, 189, 248, ${0.9 * alpha})`);
        drawAxis(58, 288, `rgba(251, 191, 36, ${0.85 * alpha})`);
        ctx.restore();
    }

    // Stage 3: Iris Target Crosshairs & Emerald PD Ruler
    if (stageProgress >= 0.65 && metrics) {
        const alpha = Math.min(1, (stageProgress - 0.65) / 0.35);
        const lPupil = mapPt(landmarks[468] || landmarks[159]);
        const rPupil = mapPt(landmarks[473] || landmarks[386]);

        ctx.save();
        ctx.globalAlpha = alpha;
        // Iris rings
        [lPupil, rPupil].forEach(p => {
            ctx.strokeStyle = '#10b981';
            ctx.lineWidth = 2;
            ctx.shadowColor = '#10b981';
            ctx.shadowBlur = 10;
            ctx.beginPath();
            ctx.arc(p.x, p.y, 9, 0, Math.PI * 2);
            ctx.stroke();

            ctx.fillStyle = '#34d399';
            ctx.beginPath();
            ctx.arc(p.x, p.y, 2.5, 0, Math.PI * 2);
            ctx.fill();
        });

        // PD measurement line between pupils
        ctx.strokeStyle = '#34d399';
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(lPupil.x, lPupil.y);
        ctx.lineTo(rPupil.x, rPupil.y);
        ctx.stroke();

        // Floating PD pill label right above the ruler
        const midX = (lPupil.x + rPupil.x) / 2;
        const midY = (lPupil.y + rPupil.y) / 2 - 22;
        const labelText = `PD ${metrics.pd.total.toFixed(1)} mm`;
        ctx.font = '700 12px "Outfit", "Prompt", sans-serif';
        const textW = ctx.measureText(labelText).width;
        ctx.shadowBlur = 0;
        ctx.fillStyle = 'rgba(6, 78, 59, 0.92)';
        ctx.strokeStyle = '#34d399';
        ctx.lineWidth = 1.2;
        const boxW = textW + 18;
        const boxH = 24;
        ctx.beginPath();
        ctx.roundRect(midX - boxW / 2, midY - boxH / 2, boxW, boxH, 12);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = '#ecfdf5';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(labelText, midX, midY);
        ctx.restore();
    }
}

async function runAIAnalysisPipeline(sourceCanvas) {
    isScanning = true;
    const scanFx = document.getElementById('ai-scan-fx');
    const bar = document.getElementById('ai-scan-progress-bar');
    const pctEl = document.getElementById('ai-scan-pct');
    const stepText = document.getElementById('ai-scan-step-text');
    const overlayCanvas = document.getElementById('ai-overlay-canvas');

    document.getElementById('ai-shutter-btn').style.display = 'none';
    document.getElementById('ai-switch-upload-btn').style.display = 'none';
    document.getElementById('ai-stop-cam-btn').style.display = 'none';
    document.getElementById('ai-rescan-btn').style.display = 'none';
    document.getElementById('ai-results-section').classList.remove('show');

    scanFx.classList.add('active');
    const setProgress = (p, text) => {
        if (bar) bar.style.width = `${p}%`;
        if (pctEl) pctEl.innerText = `${p}%`;
        if (stepText) stepText.innerText = text;
    };

    try {
        setProgress(15, '1/4 กำลังตรวจจับจุดโครงสร้างใบหน้า 478 จุด 3D...');
        const detection = await detectFaceLandmarksOnCanvas(sourceCanvas);

        if (!detection || !detection.landmarks) {
            scanFx.classList.remove('active');
            document.getElementById('ai-rescan-btn').style.display = 'inline-flex';
            if (typeof showToast === 'function') {
                showToast('AI ไม่พบใบหน้าในภาพ กรุณาถ่ายภาพหน้าตรงที่มีแสงสว่างเพียงพอแล้วลองอีกครั้งครับ', 'error');
            } else {
                alert('AI ไม่พบใบหน้าในภาพ กรุณาถ่ายภาพหน้าตรงที่มีแสงสว่างเพียงพอแล้วลองอีกครั้งครับ');
            }
            return;
        }

        const landmarks = detection.landmarks;
        const metrics = computeClinicalFaceMetrics(landmarks, sourceCanvas.width, sourceCanvas.height);
        latestAnalysisResult = metrics;

        // Smooth staged biometric animation so user sees AI scanning their actual landmarks
        const stages = [
            { p: 32, t: '1/4 ตรวจพบจุดโครงสร้าง 478 จุด กำลังสร้างโครงตาข่ายใบหน้า...', d: 480 },
            { p: 58, t: '2/4 กำลังวิเคราะห์สัดส่วนหน้าผาก โหนกแก้ม แนวกราม และองศาคาง...', d: 550 },
            { p: 82, t: '3/4 กำลังวัดระยะห่างรูม่านตา (PD) และความกว้างใบหน้าจากม่านตา...', d: 550 },
            { p: 100, t: '4/4 กำลังจับคู่กรอบแว่นที่เหมาะกับโครงหน้าของคุณที่สุด...', d: 450 }
        ];

        for (const st of stages) {
            setProgress(st.p, st.t);
            drawBiometricOverlay(overlayCanvas, sourceCanvas, landmarks, metrics, st.p / 100);
            await new Promise(r => setTimeout(r, st.d));
        }

        // Keep final crisp overlay on captured image & hide scanning laser
        drawBiometricOverlay(overlayCanvas, sourceCanvas, landmarks, metrics, 1.0);
        scanFx.classList.remove('active');
        document.getElementById('ai-rescan-btn').style.display = 'inline-flex';

        // Ensure products are loaded before rendering recommendations
        if (!allCatalogProducts.length) await fetchCatalogProducts();

        renderAnalysisResults(metrics);

        // Log real VTO/AI face analytics event to backend
        try {
            fetch('/api/analytics/vto-event', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'same-origin',
                body: JSON.stringify({
                    frame_shape: metrics.profile.primaryFrames[0] || 'Square',
                    mode: 'face_ai',
                    face_shape: metrics.shapeKey
                })
            }).catch(() => {});
        } catch (_) {}
    } catch (err) {
        console.error('AI analysis pipeline failed:', err);
        scanFx.classList.remove('active');
        document.getElementById('ai-rescan-btn').style.display = 'inline-flex';
        if (typeof showToast === 'function') {
            showToast('เกิดข้อผิดพลาดระหว่างวิเคราะห์ใบหน้า กรุณาลองใหม่อีกครั้ง', 'error');
        }
    } finally {
        isScanning = false;
    }
}

// ==========================================================================
// 6. SMART EYEWEAR RECOMMENDATION ENGINE & RESULTS RENDERER
// ==========================================================================
function scoreProductForFace(product, metrics) {
    let score = 50;
    const shape = product.frame_shape || '';
    const profile = metrics.profile;
    const reasons = [];

    // 1. Frame Shape Harmony Score
    if (profile.primaryFrames.includes(shape)) {
        score += 34;
        reasons.push(`กรอบ${getThaiFrameShape(shape)}ช่วยเสริมสมดุลให้${profile.thName}ได้ลงตัวที่สุด`);
    } else if (profile.secondaryFrames.includes(shape)) {
        score += 22;
        reasons.push(`กรอบ${getThaiFrameShape(shape)}เข้ากับสัดส่วน${profile.thName}ได้ดี`);
    } else {
        score += 10;
        reasons.push(`กรอบ${getThaiFrameShape(shape)}สวมใส่ได้ในสไตล์แฟชั่น`);
    }

    // 2. Real Frame Dimension Fit (mm) vs Measured Face Width (mm)
    const prodFit = product.fit_size || 'Medium';
    const frameTotalW = (Number(product.lens_width_mm) || 50) * 2 + (Number(product.bridge_mm) || 20) + 12;
    const widthDiff = Math.abs(frameTotalW - metrics.faceWidthMm);

    if (prodFit === metrics.fitTier || widthDiff <= 7) {
        score += 12;
        reasons.push(`ขนาดกรอบ ${product.lens_width_mm || 50}-${product.bridge_mm || 20}-${product.temple_mm || 145} (${prodFit}) พอดีกับความกว้างใบหน้า ~${metrics.faceWidthMm} mm`);
    } else if (widthDiff <= 14) {
        score += 6;
        reasons.push(`ขนาดกรอบ ${product.lens_width_mm || 50}-${product.bridge_mm || 20}-${product.temple_mm || 145} สวมใส่สบาย`);
    }

    // 3. Rating & 3D AR availability bonus
    if (Number(product.avg_rating) >= 4.5) score += 2;
    if (product.model_3d_url) score += 2;
    if (Number(product.stock) <= 0) score -= 25;

    return {
        product,
        matchPct: Math.min(99, Math.max(68, Math.round(score))),
        reason: reasons.join(' • ')
    };
}

function renderAnalysisResults(metrics) {
    document.getElementById('res-face-shape').innerText = metrics.profile.thName;
    document.getElementById('res-confidence').innerText = `ความมั่นใจ ${metrics.confidence}%`;
    document.getElementById('res-face-summary').innerText = metrics.profile.summary + (metrics.yawWarning ? ' (หมายเหตุ: ภาพเอียงเล็กน้อย แนะนำถ่ายหน้าตรงเพื่อความแม่นยำสูงสุด)' : '');

    // Proportion bars
    const barsEl = document.getElementById('res-ratio-bars');
    if (barsEl) {
        const rows = [
            { label: 'ความยาวหน้า', pct: metrics.ratios.lengthPct, val: `${metrics.ratios.lengthToWidth}x` },
            { label: 'หน้าผาก', pct: metrics.ratios.foreheadPct, val: `${metrics.ratios.foreheadPct}%` },
            { label: 'โหนกแก้ม', pct: metrics.ratios.cheekbonePct, val: '100%' },
            { label: 'แนวกราม', pct: metrics.ratios.jawPct, val: `${metrics.ratios.jawPct}%` }
        ];
        barsEl.innerHTML = rows.map(r => `
            <div class="ai-ratio-row">
                <span style="color:var(--text-secondary); font-weight:600;">${r.label}</span>
                <div class="ai-ratio-track"><div class="ai-ratio-fill" style="width:${r.pct}%;"></div></div>
                <strong style="text-align:right; color:var(--text-primary);">${r.val}</strong>
            </div>
        `).join('');
    }

    // PD & Fit
    document.getElementById('res-pd-total').innerText = `${metrics.pd.total.toFixed(1)} mm`;
    document.getElementById('res-pd-right').innerText = `${metrics.pd.right.toFixed(1)} mm`;
    document.getElementById('res-pd-left').innerText = `${metrics.pd.left.toFixed(1)} mm`;
    document.getElementById('res-face-width-mm').innerText = `~${metrics.faceWidthMm} mm`;
    const fitLabels = { Narrow: 'Fit แนะนำ: Narrow (หน้าแคบ)', Medium: 'Fit แนะนำ: Medium (หน้ามาตรฐาน)', Wide: 'Fit แนะนำ: Wide (หน้ากว้าง)' };
    document.getElementById('res-fit-pill').innerText = fitLabels[metrics.fitTier] || 'Fit: Medium';

    // Automatically store PD in localStorage right away (plus explicit Save button feedback)
    try {
        localStorage.setItem('baan_waenta_measured_pd', metrics.pd.total.toFixed(1));
    } catch (_) {}

    // Score & rank real catalog eyewear
    document.getElementById('res-rec-subtitle').innerText = `${metrics.profile.tip} (คัดเลือกจากสินค้าพร้อมส่งในร้าน)`;
    const ranked = allCatalogProducts
        .map(p => scoreProductForFace(p, metrics))
        .sort((a, b) => b.matchPct - a.matchPct)
        .slice(0, 4);

    const grid = document.getElementById('ai-rec-grid');
    if (!ranked.length) {
        grid.innerHTML = `<div style="grid-column:1/-1; text-align:center; padding:2rem; color:var(--text-secondary);">ไม่พบข้อมูลสินค้าในคลัง</div>`;
    } else {
        grid.innerHTML = ranked.map(({ product, matchPct }) => `
            <div class="ai-rec-card">
                <span class="ai-match-badge">✨ ${matchPct}% Match</span>
                <div class="ai-rec-img-wrap">
                    <img src="${escapeHtml(product.image_url)}" alt="${escapeHtml(product.name)}" onerror="this.onerror=null; this.src='/assets/round.svg';">
                </div>
                <div style="font-size:0.98rem; font-weight:700; color:var(--text-primary); margin:0.15rem 0 0.85rem; flex:1;">${escapeHtml(product.name)}</div>
                <a href="/product.html?id=${product.id}" class="btn btn-primary" style="width:100%; border-radius:10px; justify-content:center; text-decoration:none; padding:0.62rem;">
                    <ion-icon name="eye-outline"></ion-icon> ดูรายละเอียด
                </a>
            </div>
        `).join('');
    }

    const section = document.getElementById('ai-results-section');
    section.classList.add('show');
    setTimeout(() => {
        section.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 120);
}

function saveAnalyzedPD() {
    if (!latestAnalysisResult) return;
    const pdStr = latestAnalysisResult.pd.total.toFixed(1);
    try {
        localStorage.setItem('baan_waenta_measured_pd', pdStr);
    } catch (_) {}
    if (typeof showToast === 'function') {
        showToast(`บันทึกค่า PD ${pdStr} mm แล้ว! เมื่อกดเข้าไปสั่งตัดแว่นระบบจะเติมค่าให้อัตโนมัติ`, 'success');
    } else {
        alert(`บันทึกค่า PD ${pdStr} mm เรียบร้อยแล้ว`);
    }
}
window.saveAnalyzedPD = saveAnalyzedPD;
