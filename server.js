// Load local configuration before reading any process.env values below.
// Deployment platforms can still provide environment variables normally;
// dotenv does not overwrite values that are already set by the host.
require('dotenv').config();

const express = require('express');
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const helmet = require('helmet');
const nodemailer = require('nodemailer');
const crypto = require('crypto');
const {
    SESSION_COOKIE,
    SESSION_MAX_AGE_MS,
    randomToken,
    hashToken,
    parseCookies,
    serializeSessionCookie,
    clearSessionCookie,
    cleanText,
    isEmail,
    isStrongPassword,
    numberInRange,
    integerInRange,
    decodeImageDataUrl,
    createRateLimiter
} = require('./lib/security');

const app = express();
const PORT = process.env.PORT || 3000;
const IS_PRODUCTION = process.env.NODE_ENV === 'production';
app.set('trust proxy', 1);
const STORAGE_DIR = path.resolve(process.env.STORAGE_DIR || path.join(__dirname, 'storage'));
const SLIP_STORAGE_DIR = path.join(STORAGE_DIR, 'slips');
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '105484503874-92cu9940o9od95nb2pna8pr0kkf7pngi.apps.googleusercontent.com';
const ALLOWED_ORIGINS = [
    'https://baan-waenta.onrender.com',
    'https://baan-waenta.vercel.app',
    ...(process.env.ALLOWED_ORIGINS || '').split(',').map(origin => origin.trim()).filter(Boolean)
];

function logServerError(label, error) {
    console.error(label, error);
    try {
        fs.mkdirSync(STORAGE_DIR, { recursive: true });
        fs.appendFileSync(path.join(STORAGE_DIR, 'error.log'), `[${new Date().toISOString()}] ${label}: ${error?.stack || error}\n`);
    } catch (_) {}
}

// Global process error logging
process.on('uncaughtException', (err) => {
    logServerError('Uncaught Exception', err);
});

process.on('unhandledRejection', (reason, promise) => {
    logServerError('Unhandled Rejection', reason);
});

// Enable Helmet for security headers (matching Vercel's unblocked frontend environment)
app.use(helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
    crossOriginOpenerPolicy: { policy: "same-origin-allow-popups" }
}));

// Enable CORS only for explicitly trusted cross-origin clients. Same-origin requests are always allowed.
app.use(cors((req, callback) => {
    const origin = req.get('Origin');
    const forwardedProto = req.get('X-Forwarded-Proto')?.split(',')[0] || req.protocol;
    const sameOrigin = origin === `${forwardedProto}://${req.get('Host')}`;
    callback(null, {
        credentials: true,
        origin: !origin || sameOrigin || ALLOWED_ORIGINS.includes(origin)
    });
}));
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

// Payment slips are private even when legacy deployments stored them below public/uploads.
app.use('/uploads/slips', (_req, res) => res.status(404).end());

// Case-insensitive fallback for model 5 file name
app.get(['/assets/models/Glasses%20Model%205.glb', '/assets/models/Glasses Model 5.glb'], (_req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'assets', 'models', 'glasses model 5.glb'));
});

const LENS_INDEX_OPTIONS = Object.freeze({
    '1.56': { code: '1.56', label: 'Index 1.56 (มาตรฐาน)', thickness: 'Standard', addon: 0 },
    '1.60': { code: '1.60', label: 'Index 1.60 (ย่อบาง 20%)', thickness: 'Thin', addon: 800 },
    '1.67': { code: '1.67', label: 'Index 1.67 (บางพิเศษ 35%)', thickness: 'Ultra-Thin', addon: 1500 },
    '1.74': { code: '1.74', label: 'Index 1.74 (บางเฉียบ 50%)', thickness: 'Aspheric Ultra-Thin', addon: 2500 }
});

// Render & uptime health check endpoint
app.get('/healthz', (_req, res) => {
    res.json({ ok: true, uptime: Math.round(process.uptime()), dbInitialized: isDbInitialized });
});

// Serve static frontend files from 'public' folder with smart production caching
app.use('/assets', express.static(path.join(__dirname, 'public', 'assets'), {
    maxAge: IS_PRODUCTION ? '7d' : 0
}));
app.use(express.static(path.join(__dirname, 'public'), {
    maxAge: IS_PRODUCTION ? '5m' : 0,
    setHeaders: (res, filePath) => {
        if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-cache');
        }
    }
}));

// Database connection configuration (Tuned for Clever Cloud MySQL max_user_connections=5 during zero-downtime Render deploys)
const DB_CONFIG = {
    host: process.env.DB_HOST || 'localhost',
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'baan_waenta',
    port: Number(process.env.DB_PORT) || 3306,
    waitForConnections: true,
    connectionLimit: Number(process.env.DB_POOL_LIMIT) || 2,
    maxIdle: 1,
    idleTimeout: 10000,
    queueLimit: 0,
    connectTimeout: 15000,
    enableKeepAlive: true,
    keepAliveInitialDelay: 10000,
    ssl: (process.env.DB_SSL === 'true' || process.env.DB_SSL === '1' || (process.env.DB_HOST && process.env.DB_HOST !== 'localhost' && process.env.DB_HOST !== '127.0.0.1')) ? { rejectUnauthorized: false } : undefined
};

const dbPool = mysql.createPool(DB_CONFIG);

// In-memory TTL cache for high-traffic public catalog endpoints & active sessions (disabled inside node --test runner)
const IS_TEST_RUNNER = Boolean(process.env.NODE_TEST_CONTEXT);
const storeCache = new Map();
const sessionCache = new Map();

function getCachedValue(key) {
    if (IS_TEST_RUNNER) return undefined;
    const entry = storeCache.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
        storeCache.delete(key);
        return undefined;
    }
    return entry.value;
}

function setCachedValue(key, value, ttlMs = 60000) {
    if (IS_TEST_RUNNER) return value;
    storeCache.set(key, { value, expiresAt: Date.now() + ttlMs });
    return value;
}

function invalidateStoreCache(...domains) {
    if (!domains.length || domains.includes('all')) {
        storeCache.clear();
        return;
    }
    for (const key of [...storeCache.keys()]) {
        if (domains.some(domain => key === domain || key.startsWith(`${domain}:`))) {
            storeCache.delete(key);
        }
    }
}

function invalidateSessionCache(userId = null) {
    if (userId === null) {
        sessionCache.clear();
        return;
    }
    for (const [tokenHash, entry] of sessionCache.entries()) {
        if (entry.data?.id === userId) {
            sessionCache.delete(tokenHash);
        }
    }
}

const DB_CHUNK_SIZE = 4 * 1024 * 1024; // 4 MB per chunk to ensure queries never exceed MySQL max_allowed_packet

async function saveFileToDb(filePath, mimeType, buffer, executor = dbPool) {
    const db = executor || dbPool;
    if (!db) return;
    try {
        await db.query('DELETE FROM uploaded_files WHERE file_path = ?', [filePath]);
        const totalSize = buffer.length;
        const totalChunks = Math.ceil(totalSize / DB_CHUNK_SIZE) || 1;
        for (let i = 0; i < totalChunks; i++) {
            const start = i * DB_CHUNK_SIZE;
            const end = Math.min(start + DB_CHUNK_SIZE, totalSize);
            const chunk = buffer.subarray(start, end);
            await db.query(
                'INSERT INTO uploaded_files (file_path, mime_type, file_size, chunk_index, chunk_data) VALUES (?, ?, ?, ?, ?)',
                [filePath, mimeType, totalSize, i, chunk]
            );
        }
    } catch (err) {
        logServerError(`Save file to DB failed for ${filePath}`, err);
    }
}

async function getFileFromDb(filePath) {
    if (!dbPool) return null;
    try {
        const [rows] = await dbPool.query(
            'SELECT mime_type, chunk_data FROM uploaded_files WHERE file_path = ? ORDER BY chunk_index ASC',
            [filePath]
        );
        if (!rows || !rows.length) return null;
        const mimeType = rows[0].mime_type;
        const chunks = rows.map(r => r.chunk_data);
        return { mimeType, buffer: Buffer.concat(chunks) };
    } catch (err) {
        logServerError(`Get file from DB failed for ${filePath}`, err);
        return null;
    }
}

async function deleteFileFromDb(filePath) {
    if (!dbPool) return;
    try {
        await dbPool.query('DELETE FROM uploaded_files WHERE file_path = ?', [filePath]);
    } catch (err) {
        logServerError(`Delete file from DB failed for ${filePath}`, err);
    }
}

// Persistent storage fallback for uploaded assets (images, 3D models) from MySQL
app.get(['/uploads/*', '/assets/products/*'], async (req, res, next) => {
    if (req.path.startsWith('/uploads/slips')) {
        return res.status(404).end();
    }
    try {
        const reqPath = decodeURIComponent(req.path);
        const file = await getFileFromDb(reqPath);
        if (file) {
            // Write to disk cache if possible
            try {
                const diskPath = path.join(__dirname, 'public', reqPath);
                fs.mkdirSync(path.dirname(diskPath), { recursive: true });
                fs.writeFileSync(diskPath, file.buffer);
            } catch (_) {}

            res.setHeader('Content-Type', file.mimeType);
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
            return res.send(file.buffer);
        }
    } catch (err) {
        logServerError('Error serving upload from DB fallback', err);
    }
    next();
});

let isDbInitialized = false;
const CURRENT_SCHEMA_VERSION = 3;

// Connect to MySQL and initialize tables/data with auto-retry & 1-query fast-boot schema verification
async function initDB(retries = 5) {
    if (isDbInitialized) return;

    for (let attempt = 1; attempt <= retries; attempt++) {
        try {
            const t0 = Date.now();
            const isLocal = DB_CONFIG.host === 'localhost' || DB_CONFIG.host === '127.0.0.1';
            
            if (isLocal) {
                // First connect without specifying DB to ensure it exists (local development only)
                const initConnection = await mysql.createConnection({
                    host: DB_CONFIG.host,
                    user: DB_CONFIG.user,
                    password: DB_CONFIG.password,
                    port: DB_CONFIG.port
                });
                
                await initConnection.query(`CREATE DATABASE IF NOT EXISTS \`${DB_CONFIG.database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
                await initConnection.end();
            }

            // Fast-boot check: skip ~55 sequential DDL/seed round-trips when schema version already matches
            let schemaUpToDate = false;
            if (process.env.FORCE_DB_MIGRATE !== '1') {
                try {
                    const [metaRows] = await dbPool.query('SELECT version FROM schema_meta WHERE id = 1 LIMIT 1');
                    if (metaRows && metaRows.length > 0 && Number(metaRows[0].version) === CURRENT_SCHEMA_VERSION) {
                        schemaUpToDate = true;
                    }
                } catch (_) {
                    // schema_meta table does not exist yet on first run
                }
            }

            if (!schemaUpToDate) {
                await setupTables();
                await seedData();
                await dbPool.query(`
                    CREATE TABLE IF NOT EXISTS schema_meta (
                        id INT PRIMARY KEY,
                        version INT NOT NULL,
                        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
                    ) ENGINE=InnoDB
                `);
                await dbPool.query(
                    'INSERT INTO schema_meta (id, version) VALUES (1, ?) ON DUPLICATE KEY UPDATE version = VALUES(version)',
                    [CURRENT_SCHEMA_VERSION]
                );
                console.log(`Connected & migrated MySQL schema v${CURRENT_SCHEMA_VERSION} (${DB_CONFIG.database}) in ${Date.now() - t0}ms`);
            } else {
                console.log(`Connected to MySQL (${DB_CONFIG.database}) via fast-boot v${CURRENT_SCHEMA_VERSION} in ${Date.now() - t0}ms`);
            }

            isDbInitialized = true;
            return;

        } catch (error) {
            console.error(`DATABASE CONNECTION ATTEMPT ${attempt}/${retries} FAILED:`, error.message);
            if (attempt < retries) {
                const waitSec = attempt * 2;
                console.log(`Retrying DB connection in ${waitSec}s (waiting for existing connections to release)...`);
                await new Promise(resolve => setTimeout(resolve, waitSec * 1000));
            } else {
                console.error('========================================================');
                console.error('DATABASE CONNECTION ERROR:');
                console.error(error.message);
                console.error('========================================================');
            }
        }
    }
}

async function setupTables() {
    // 1. Users Table
    await dbPool.query(`
        CREATE TABLE IF NOT EXISTS users (
            id INT AUTO_INCREMENT PRIMARY KEY,
            name VARCHAR(255) NOT NULL,
            email VARCHAR(255) NOT NULL UNIQUE,
            password_hash VARCHAR(255) NOT NULL,
            role VARCHAR(50) DEFAULT 'customer',
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        ) ENGINE=InnoDB
    `);

    // 2. Products Table
    await dbPool.query(`
        CREATE TABLE IF NOT EXISTS products (
            id INT AUTO_INCREMENT PRIMARY KEY,
            name VARCHAR(255) NOT NULL,
            brand VARCHAR(255) NOT NULL,
            category VARCHAR(100) NOT NULL,
            frame_shape VARCHAR(100) NOT NULL,
            image_url VARCHAR(255) NOT NULL,
            tryon_image_url VARCHAR(255) NOT NULL,
            model_3d_url VARCHAR(255) DEFAULT NULL,
            scale_x DECIMAL(10,4) DEFAULT 1.0000,
            scale_y DECIMAL(10,4) DEFAULT 1.0000,
            scale_z DECIMAL(10,4) DEFAULT 1.0000,
            offset_y DECIMAL(10,4) DEFAULT 0.0000,
            price DECIMAL(10,2) NOT NULL,
            stock INT NOT NULL,
            gallery_images LONGTEXT NULL
        ) ENGINE=InnoDB
    `);

    // 3. Prescriptions Table
    await dbPool.query(`
        CREATE TABLE IF NOT EXISTS prescriptions (
            id INT AUTO_INCREMENT PRIMARY KEY,
            user_id INT NOT NULL,
            sphere_left DECIMAL(5,2) DEFAULT 0.00,
            sphere_right DECIMAL(5,2) DEFAULT 0.00,
            cylinder_left DECIMAL(5,2) DEFAULT 0.00,
            cylinder_right DECIMAL(5,2) DEFAULT 0.00,
            axis_left INT DEFAULT 0,
            axis_right INT DEFAULT 0,
            pd DECIMAL(5,2) DEFAULT 60.00,
            recorded_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        ) ENGINE=InnoDB
    `);

    // 4. Lenses Table
    await dbPool.query(`
        CREATE TABLE IF NOT EXISTS lenses (
            id INT AUTO_INCREMENT PRIMARY KEY,
            lens_type VARCHAR(100) NOT NULL,
            price_addon DECIMAL(10,2) NOT NULL
        ) ENGINE=InnoDB
    `);

    // 5. Orders Table
    await dbPool.query(`
        CREATE TABLE IF NOT EXISTS orders (
            id INT AUTO_INCREMENT PRIMARY KEY,
            user_id INT NOT NULL,
            total_amount DECIMAL(10,2) NOT NULL,
            status VARCHAR(50) DEFAULT 'pending',
            shipping_name VARCHAR(255) NULL,
            shipping_phone VARCHAR(50) NULL,
            shipping_address TEXT NULL,
            payment_method VARCHAR(100) DEFAULT 'COD',
            slip_image VARCHAR(255) NULL,
            tracking_number VARCHAR(100) NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        ) ENGINE=InnoDB
    `);

    // Self-healing: Add columns if table already exists
    try {
        await dbPool.query("ALTER TABLE products ADD COLUMN IF NOT EXISTS gallery_images LONGTEXT NULL");
        await dbPool.query("ALTER TABLE orders ADD COLUMN IF NOT EXISTS shipping_name VARCHAR(255) NULL");
        await dbPool.query("ALTER TABLE orders ADD COLUMN IF NOT EXISTS shipping_phone VARCHAR(50) NULL");
        await dbPool.query("ALTER TABLE orders ADD COLUMN IF NOT EXISTS shipping_address TEXT NULL");
        await dbPool.query("ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_method VARCHAR(100) DEFAULT 'COD'");
        await dbPool.query("ALTER TABLE orders ADD COLUMN IF NOT EXISTS slip_image VARCHAR(255) NULL");
        await dbPool.query("ALTER TABLE orders ADD COLUMN IF NOT EXISTS tracking_number VARCHAR(100) NULL");
    } catch (err) {
        // Column already exists or ALTER IF NOT EXISTS not supported, safe to skip
    }

    // 6. Order Items Table
    await dbPool.query(`
        CREATE TABLE IF NOT EXISTS order_items (
            id INT AUTO_INCREMENT PRIMARY KEY,
            order_id INT NOT NULL,
            product_id INT NOT NULL,
            quantity INT NOT NULL,
            unit_price DECIMAL(10,2) NOT NULL,
            lens_id INT NOT NULL,
            FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
            FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
            FOREIGN KEY (lens_id) REFERENCES lenses(id) ON DELETE CASCADE
        ) ENGINE=InnoDB
    `);

    // 6. Reviews Table
    await dbPool.query(`
        CREATE TABLE IF NOT EXISTS reviews (
            id INT AUTO_INCREMENT PRIMARY KEY,
            user_name VARCHAR(255) NOT NULL,
            rating INT NOT NULL,
            comment TEXT NOT NULL,
            product_name VARCHAR(255) DEFAULT 'แว่นตาทั่วไป',
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        ) ENGINE=InnoDB
    `);

    // Safe column addition migration
    try {
        await dbPool.query("ALTER TABLE reviews ADD COLUMN product_name VARCHAR(255) DEFAULT 'แว่นตาทั่วไป'");
    } catch (err) {
        // column already exists, safe to ignore
    }
    try {
        await dbPool.query("ALTER TABLE reviews ADD COLUMN avatar_url LONGTEXT DEFAULT NULL");
    } catch (err) {}
    try {
        await dbPool.query("ALTER TABLE reviews MODIFY COLUMN avatar_url LONGTEXT DEFAULT NULL");
    } catch (err) {}
    try {
        await dbPool.query("ALTER TABLE users ADD COLUMN avatar_url LONGTEXT DEFAULT NULL");
    } catch (err) {}
    try {
        await dbPool.query("ALTER TABLE users MODIFY COLUMN avatar_url LONGTEXT DEFAULT NULL");
    } catch (err) {}
    try {
        await dbPool.query("ALTER TABLE products MODIFY COLUMN image_url LONGTEXT NOT NULL");
    } catch (err) {}
    try {
        await dbPool.query("ALTER TABLE products MODIFY COLUMN tryon_image_url LONGTEXT NOT NULL");
    } catch (err) {}
    try {
        await dbPool.query("ALTER TABLE users ADD COLUMN username VARCHAR(255) DEFAULT NULL");
    } catch (err) {}
    try {
        await dbPool.query("UPDATE users SET username = name WHERE username IS NULL OR username = ''");
    } catch (err) {}
    try {
        await dbPool.query("CREATE UNIQUE INDEX users_username_unique ON users (username)");
    } catch (err) {}
    try {
        await dbPool.query("ALTER TABLE users ADD COLUMN google_sub VARCHAR(255) DEFAULT NULL");
    } catch (err) {}
    try {
        await dbPool.query("CREATE UNIQUE INDEX users_google_sub_unique ON users (google_sub)");
    } catch (err) {}
    try {
        await dbPool.query("ALTER TABLE reviews ADD COLUMN user_id INT DEFAULT NULL");
    } catch (err) {}
    try {
        await dbPool.query("ALTER TABLE reviews ADD CONSTRAINT reviews_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL");
    } catch (err) {}

    // Server-side sessions. Only a SHA-256 hash of the browser token is stored.
    await dbPool.query(`
        CREATE TABLE IF NOT EXISTS sessions (
            id BIGINT AUTO_INCREMENT PRIMARY KEY,
            user_id INT NOT NULL,
            token_hash CHAR(64) NOT NULL UNIQUE,
            csrf_token VARCHAR(128) NOT NULL,
            expires_at DATETIME NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            INDEX sessions_user_id_idx (user_id),
            INDEX sessions_expires_at_idx (expires_at),
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        ) ENGINE=InnoDB
    `);

    // Persistent Uploaded Files Table (Images, 3D Models, Slips)
    await dbPool.query(`
        CREATE TABLE IF NOT EXISTS uploaded_files (
            id INT AUTO_INCREMENT PRIMARY KEY,
            file_path VARCHAR(255) NOT NULL,
            mime_type VARCHAR(100) NOT NULL,
            file_size INT NOT NULL,
            chunk_index INT NOT NULL DEFAULT 0,
            chunk_data MEDIUMBLOB NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            INDEX idx_file_path (file_path),
            INDEX idx_path_chunk (file_path, chunk_index)
        ) ENGINE=InnoDB
    `);

    // 7. Password Resets Table (Email OTP)
    await dbPool.query(`
        CREATE TABLE IF NOT EXISTS password_resets (
            id INT AUTO_INCREMENT PRIMARY KEY,
            user_id INT NOT NULL,
            email VARCHAR(255) NOT NULL,
            otp_hash CHAR(64) NOT NULL,
            expires_at DATETIME NOT NULL,
            attempts INT NOT NULL DEFAULT 0,
            used TINYINT NOT NULL DEFAULT 0,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            INDEX idx_email (email),
            INDEX idx_expires (expires_at),
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        ) ENGINE=InnoDB
    `);

    // 8. Coupons Table (Promo Codes)
    await dbPool.query(`
        CREATE TABLE IF NOT EXISTS coupons (
            id INT AUTO_INCREMENT PRIMARY KEY,
            code VARCHAR(50) NOT NULL UNIQUE,
            discount_type VARCHAR(20) NOT NULL DEFAULT 'percent',
            discount_value DECIMAL(10,2) NOT NULL,
            min_order_amount DECIMAL(10,2) NOT NULL DEFAULT 0.00,
            max_uses INT NULL,
            used_count INT NOT NULL DEFAULT 0,
            expires_at DATETIME NULL,
            is_active TINYINT NOT NULL DEFAULT 1,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            INDEX idx_coupon_code (code)
        ) ENGINE=InnoDB
    `);

    // 9. Virtual Try-On Analytics Events Table
    await dbPool.query(`
        CREATE TABLE IF NOT EXISTS vto_events (
            id BIGINT AUTO_INCREMENT PRIMARY KEY,
            product_id INT NULL,
            frame_shape VARCHAR(100) NULL,
            mode VARCHAR(50) NOT NULL DEFAULT '3d',
            face_shape VARCHAR(50) NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            INDEX idx_vto_created (created_at),
            INDEX idx_vto_shape (frame_shape),
            INDEX idx_vto_product (product_id)
        ) ENGINE=InnoDB
    `);

    // Idempotent column & index migrations (compatible with MySQL 5.7/8.0 and MariaDB)
    const safeMigrations = [
        "ALTER TABLE products ADD COLUMN is_active TINYINT NOT NULL DEFAULT 1",
        "ALTER TABLE products ADD COLUMN lens_width_mm INT NOT NULL DEFAULT 50",
        "ALTER TABLE products ADD COLUMN bridge_mm INT NOT NULL DEFAULT 20",
        "ALTER TABLE products ADD COLUMN temple_mm INT NOT NULL DEFAULT 145",
        "ALTER TABLE products ADD COLUMN weight_g DECIMAL(5,1) NOT NULL DEFAULT 22.0",
        "ALTER TABLE products ADD COLUMN material VARCHAR(100) NOT NULL DEFAULT 'Acetate / Metal'",
        "ALTER TABLE products ADD COLUMN fit_size VARCHAR(30) NOT NULL DEFAULT 'Medium'",
        "ALTER TABLE order_items ADD COLUMN lens_index VARCHAR(10) NOT NULL DEFAULT '1.56'",
        "ALTER TABLE order_items ADD COLUMN lens_index_addon DECIMAL(10,2) NOT NULL DEFAULT 0.00",
        "ALTER TABLE order_items ADD COLUMN prescription_json LONGTEXT NULL",
        "ALTER TABLE orders ADD COLUMN coupon_code VARCHAR(50) NULL",
        "ALTER TABLE orders ADD COLUMN discount_amount DECIMAL(10,2) NOT NULL DEFAULT 0.00",
        "ALTER TABLE reviews ADD COLUMN product_id INT NULL",
        "ALTER TABLE reviews ADD COLUMN verified_purchase TINYINT NOT NULL DEFAULT 0",
        "CREATE INDEX idx_orders_user_created ON orders (user_id, created_at)",
        "CREATE INDEX idx_orders_status ON orders (status)",
        "CREATE INDEX idx_prescriptions_user_recorded ON prescriptions (user_id, recorded_at)",
        "CREATE INDEX idx_reviews_product_created ON reviews (product_id, created_at)"
    ];
    for (let i = 0; i < safeMigrations.length; i += 2) {
        const batch = safeMigrations.slice(i, i + 2);
        await Promise.all(batch.map(sql => dbPool.query(sql).catch(() => {})));
    }
}

async function seedData() {
    // Seed Lenses
    await dbPool.query(`
        INSERT INTO lenses (id, lens_type, price_addon) VALUES
        (1, 'เลนส์ธรรมดา (Normal Lens)', 0.00),
        (2, 'เลนส์กรองแสงสีฟ้า (Blue Block)', 500.00),
        (3, 'เลนส์ปรับแสงออโต้ตามแดด (Photochromic)', 1000.00)
        ON DUPLICATE KEY UPDATE lens_type=VALUES(lens_type), price_addon=VALUES(price_addon)
    `);

    // Seed Reviews if empty
    const [existingReviews] = await dbPool.query('SELECT * FROM reviews LIMIT 1');
    if (existingReviews.length === 0) {
        console.log('Seeding initial reviews...');
        await dbPool.query(`
            INSERT INTO reviews (user_name, rating, comment, product_name) VALUES
            ('คุณ ศิริพร พ.', 5, 'ทดลองลองแว่นตาออนไลน์สะดวกมากค่ะ ระบบ VTO วางแว่นตาได้เข้ากับโครงหน้าอย่างน่าประหลาด สั่งตัดเลนส์กรองแสงไป ไม่ถึง 3 วันของส่งถึงหน้าบ้าน รวดเร็วประทับใจค่ะ', 'แว่นตาทรงกลมสีกระปัดเงา (Round Tortoise)'),
            ('คุณ เอกชัย ช.', 5, 'แว่นตาทรง Modern Square Clear ตรงปกมากครับ คุณภาพดีแข็งแรง น้ำหนักเบาใส่สบาย มีบริการให้คำแนะนำการใส่ค่าสายตาตอนตัดเลนส์ด้วย แอดมินบริการดีมาก', 'แว่นตาเหลี่ยมสีกระสว่าง (Modern Square Clear)'),
            ('คุณ ซาฮีรัม จ.', 5, 'ระบบมีแอปดีไซน์ขาวเทามินิมอลหรูหรามากครับ หน้า VTO แบบใหม่ช่วยให้เทียบขนาดแว่นได้ง่ายสุดๆ ไม่ต้องเดาสุ่มขนาด สั่งซื้อมาแล้วสวมใส่ได้พอดีหน้า แนะนำร้านนี้เลย!', 'แว่นตาโลหะโรสโกลด์ (Rose Gold CatEye)')
        `);
    } else {
        // Backfill existing seed data with product names
        await dbPool.query("UPDATE reviews SET product_name = 'แว่นตาทรงกลมสีกระปัดเงา (Round Tortoise)' WHERE id = 1 AND (product_name = 'แว่นตาทั่วไป' OR product_name IS NULL)");
        await dbPool.query("UPDATE reviews SET product_name = 'แว่นตาเหลี่ยมสีกระสว่าง (Modern Square Clear)' WHERE id = 2 AND (product_name = 'แว่นตาทั่วไป' OR product_name IS NULL)");
        await dbPool.query("UPDATE reviews SET product_name = 'แว่นตาโลหะโรสโกลด์ (Rose Gold CatEye)' WHERE id = 3 AND (product_name = 'แว่นตาทั่วไป' OR product_name IS NULL)");
    }

    // Optional first-run admin bootstrap. Existing users are never overwritten.
    const [existingUsers] = await dbPool.query('SELECT * FROM users LIMIT 1');
    if (existingUsers.length === 0 && process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
        if (!isEmail(process.env.ADMIN_EMAIL) || !isStrongPassword(process.env.ADMIN_PASSWORD)) {
            throw new Error('ADMIN_EMAIL or ADMIN_PASSWORD does not meet validation requirements');
        }
        const adminName = cleanText(process.env.ADMIN_NAME || 'admin', 255);
        const adminPasswordHash = await bcrypt.hash(process.env.ADMIN_PASSWORD, 12);
        await dbPool.query(
            'INSERT INTO users (name, username, email, password_hash, role) VALUES (?, ?, ?, ?, ?)',
            [adminName, adminName, process.env.ADMIN_EMAIL.toLowerCase(), adminPasswordHash, 'admin']
        );
        console.log('Initial admin created from environment configuration.');
    }

    // Add 3D columns migration
    try {
        await dbPool.query("ALTER TABLE products ADD COLUMN IF NOT EXISTS model_3d_url VARCHAR(255) DEFAULT NULL");
        await dbPool.query("ALTER TABLE products ADD COLUMN IF NOT EXISTS scale_x DECIMAL(10,4) DEFAULT 1.0000");
        await dbPool.query("ALTER TABLE products ADD COLUMN IF NOT EXISTS scale_y DECIMAL(10,4) DEFAULT 1.0000");
        await dbPool.query("ALTER TABLE products ADD COLUMN IF NOT EXISTS scale_z DECIMAL(10,4) DEFAULT 1.0000");
        await dbPool.query("ALTER TABLE products ADD COLUMN IF NOT EXISTS offset_y DECIMAL(10,4) DEFAULT 0.0000");
    } catch (err) {}

    // Seed Products
    console.log('Verifying and seeding products database...');
    const defaultProducts = [
        {
            name: "Prada Vintage Star (3D AR Edition)",
            brand: "Prada",
            category: "Sunglasses",
            frame_shape: "Square",
            image_url: "/assets/prada_front.jpg",
            tryon_image_url: "/assets/prada_front.jpg",
            model_3d_url: "/assets/models/prada_vintage.glb",
            scale_x: 1.0,
            scale_y: 1.0,
            scale_z: 1.0,
            offset_y: 0.0,
            price: 15900.00,
            stock: 5
        },
        {
            name: "Modern Half-Rim Square (3D AR Edition)",
            brand: "Baan Waenta",
            category: "Optical",
            frame_shape: "Square",
            image_url: "/assets/1.png",
            tryon_image_url: "/assets/1.png",
            model_3d_url: "/assets/models/glasses 2.glb",
            scale_x: 1.0,
            scale_y: 1.0,
            scale_z: 1.0,
            offset_y: 0.0,
            price: 1290.00,
            stock: 15
        },
        {
            name: "Crystal Pantos Vintage (3D AR Edition)",
            brand: "Baan Waenta",
            category: "Optical",
            frame_shape: "Round",
            image_url: "/assets/3.1.png",
            tryon_image_url: "/assets/3.1.png",
            model_3d_url: "/assets/models/glasses 3.glb",
            scale_x: 1.0,
            scale_y: 1.0,
            scale_z: 1.0,
            offset_y: 0.0,
            price: 1490.00,
            stock: 15
        },
        {
            name: "Classic Retro Round Gold (3D AR Edition)",
            brand: "Baan Waenta",
            category: "Optical",
            frame_shape: "Round",
            image_url: "/assets/4.1.png",
            tryon_image_url: "/assets/4.1.png",
            model_3d_url: "/assets/models/glasses model4.glb",
            scale_x: 1.0,
            scale_y: 1.0,
            scale_z: 1.0,
            offset_y: 0.0,
            price: 1390.00,
            stock: 15
        },
        {
            name: "Viper Sport Shield Rainbow (3D AR Edition)",
            brand: "Baan Waenta",
            category: "Sunglasses",
            frame_shape: "Square",
            image_url: "/assets/5.1.png",
            tryon_image_url: "/assets/5.1.png",
            model_3d_url: "/assets/models/glasses model 5.glb",
            scale_x: 1.0,
            scale_y: 1.0,
            scale_z: 1.0,
            offset_y: 0.0,
            price: 1290.00,
            stock: 15
        }
    ];

    // Seed Products (only if products table is empty)
    const [existingProducts] = await dbPool.query('SELECT id FROM products LIMIT 1');
    if (existingProducts.length === 0) {
        console.log('Seeding initial products database...');
        for (const prod of defaultProducts) {
            await dbPool.query(
                `INSERT INTO products (name, brand, category, frame_shape, image_url, tryon_image_url, model_3d_url, scale_x, scale_y, scale_z, offset_y, price, stock) 
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                 [prod.name, prod.brand, prod.category, prod.frame_shape, prod.image_url, prod.tryon_image_url, prod.model_3d_url, prod.scale_x, prod.scale_y, prod.scale_z, prod.offset_y, prod.price, prod.stock]
            );
        }
    }

    // Clean up any accidental duplicates created by legacy seeding
    try {
        await dbPool.query("DELETE FROM products WHERE id >= 37 AND name LIKE '%(3D AR Edition)%'");
    } catch (_) {}

    // Seed starter frame specs for default catalog items (only if still default 50/20/145)
    try {
        await dbPool.query(`
            UPDATE products
            SET lens_width_mm = CASE
                    WHEN LOWER(name) LIKE '%prada%' THEN 53
                    WHEN LOWER(name) LIKE '%viper%' THEN 60
                    WHEN LOWER(frame_shape) = 'round' THEN 49
                    ELSE 51
                END,
                bridge_mm = CASE
                    WHEN LOWER(name) LIKE '%viper%' THEN 16
                    WHEN LOWER(frame_shape) = 'round' THEN 21
                    ELSE 19
                END,
                temple_mm = CASE
                    WHEN LOWER(name) LIKE '%prada%' THEN 145
                    WHEN LOWER(name) LIKE '%viper%' THEN 138
                    ELSE 142
                END,
                weight_g = CASE
                    WHEN LOWER(name) LIKE '%prada%' THEN 32.0
                    WHEN LOWER(name) LIKE '%viper%' THEN 26.5
                    WHEN LOWER(name) LIKE '%gold%' THEN 18.5
                    ELSE 21.0
                END,
                material = CASE
                    WHEN LOWER(name) LIKE '%prada%' THEN 'Italian Acetate'
                    WHEN LOWER(name) LIKE '%gold%' THEN 'Stainless Steel & Titanium'
                    WHEN LOWER(name) LIKE '%viper%' THEN 'TR90 Sport Polymer'
                    ELSE 'Bio-Acetate / Alloy'
                END,
                fit_size = CASE
                    WHEN LOWER(name) LIKE '%prada%' OR LOWER(name) LIKE '%viper%' THEN 'Wide'
                    WHEN LOWER(frame_shape) = 'round' THEN 'Medium'
                    ELSE 'Medium'
                END
            WHERE lens_width_mm = 50 AND bridge_mm = 20 AND temple_mm = 145
        `);
    } catch (_) {}

    // Seed default promo coupons if empty
    try {
        const [existingCoupons] = await dbPool.query('SELECT id FROM coupons LIMIT 1');
        if (existingCoupons.length === 0) {
            await dbPool.query(`
                INSERT INTO coupons (code, discount_type, discount_value, min_order_amount, max_uses, is_active) VALUES
                ('WELCOME10', 'percent', 10.00, 500.00, 500, 1),
                ('WAENTA200', 'fixed', 200.00, 1500.00, 200, 1)
            `);
        }
    } catch (_) {}
}

function formatAvatarUrl(avatarUrl, userId) {
    if (!avatarUrl) return null;
    if (typeof avatarUrl === 'string' && avatarUrl.startsWith('data:') && userId) {
        return `/api/users/${userId}/avatar?v=${avatarUrl.length}`;
    }
    return avatarUrl;
}

function publicUser(user) {
    return {
        id: user.id,
        name: user.name,
        username: user.username || user.name,
        email: user.email,
        avatar_url: formatAvatarUrl(user.avatar_url, user.id),
        role: user.role
    };
}

async function startSession(userId, req, res) {
    const token = randomToken();
    const csrfToken = randomToken(24);
    const expiresAt = new Date(Date.now() + SESSION_MAX_AGE_MS);
    if (IS_TEST_RUNNER) {
        await dbPool.query('DELETE FROM sessions WHERE expires_at <= NOW()');
    } else {
        dbPool.query('DELETE FROM sessions WHERE expires_at <= NOW()').catch(() => {});
    }
    await dbPool.query(
        'INSERT INTO sessions (user_id, token_hash, csrf_token, expires_at) VALUES (?, ?, ?, ?)',
        [userId, hashToken(token), csrfToken, expiresAt]
    );
    const secure = IS_PRODUCTION || req.get('X-Forwarded-Proto') === 'https';
    res.setHeader('Set-Cookie', serializeSessionCookie(token, { secure }));
    return csrfToken;
}

function isPublicStatelessRead(req) {
    if (req.method !== 'GET') return false;
    const p = req.path;
    if (p === '/config' || p === '/lenses' || p === '/coupons' || p === '/reviews') return true;
    if (p === '/products' && req.query.include_inactive !== '1') return true;
    if (/^\/products\/\d+$/.test(p)) return true;
    if (/^\/users\/\d+\/avatar$/.test(p) || /^\/reviews\/\d+\/avatar$/.test(p)) return true;
    return false;
}

async function loadSession(req, _res, next) {
    if (isPublicStatelessRead(req)) return next();
    const token = parseCookies(req.headers.cookie || '')[SESSION_COOKIE];
    if (!token) return next();
    const tokenHash = hashToken(token);
    if (!IS_TEST_RUNNER) {
        const cached = sessionCache.get(tokenHash);
        if (cached && Date.now() <= cached.expiresAt) {
            req.session = cached.data;
            req.user = cached.data;
            return next();
        }
    }
    try {
        const [rows] = await dbPool.query(
            `SELECT s.id AS session_id, s.csrf_token, s.expires_at,
                    u.id, u.name, u.username, u.email, u.role,
                    CASE
                        WHEN u.avatar_url IS NULL OR u.avatar_url = '' THEN NULL
                        WHEN u.avatar_url LIKE 'data:%' THEN CONCAT('/api/users/', u.id, '/avatar?v=', LENGTH(u.avatar_url))
                        ELSE u.avatar_url
                    END AS avatar_url
             FROM sessions s
             JOIN users u ON u.id = s.user_id
             WHERE s.token_hash = ? AND s.expires_at > NOW()
             LIMIT 1`,
            [tokenHash]
        );
        if (rows.length) {
            req.session = rows[0];
            req.user = rows[0];
            if (!IS_TEST_RUNNER) {
                sessionCache.set(tokenHash, { data: rows[0], expiresAt: Date.now() + 15000 });
            }
        }
        next();
    } catch (error) {
        next(error);
    }
}

function requireAuth(req, res, next) {
    if (!req.user) return res.status(401).json({ success: false, message: 'กรุณาเข้าสู่ระบบ' });
    next();
}

function requireAdmin(req, res, next) {
    if (!req.user) return res.status(401).json({ success: false, message: 'กรุณาเข้าสู่ระบบ' });
    if (req.user.role !== 'admin') return res.status(403).json({ success: false, message: 'ไม่มีสิทธิ์ดำเนินการ' });
    next();
}

function requireTrustedOrigin(req, res, next) {
    const origin = req.get('Origin');
    if (!origin) return next();
    const forwardedProto = req.get('X-Forwarded-Proto')?.split(',')[0] || req.protocol;
    const sameOrigin = origin === `${forwardedProto}://${req.get('Host')}`;
    if (!sameOrigin && !ALLOWED_ORIGINS.includes(origin)) {
        return res.status(403).json({ success: false, message: 'Origin ไม่ได้รับอนุญาต' });
    }
    next();
}

function requireCsrf(req, res, next) {
    const token = req.get('X-CSRF-Token');
    const expected = req.session?.csrf_token;
    if (!token || !expected || token.length !== expected.length) {
        return res.status(403).json({ success: false, message: 'คำขอไม่ผ่านการตรวจสอบความปลอดภัย' });
    }
    const tokenBuffer = Buffer.from(token);
    const expectedBuffer = Buffer.from(expected);
    if (!require('crypto').timingSafeEqual(tokenBuffer, expectedBuffer)) {
        return res.status(403).json({ success: false, message: 'คำขอไม่ผ่านการตรวจสอบความปลอดภัย' });
    }

    requireTrustedOrigin(req, res, next);
}

function sendServerError(res, error, label) {
    logServerError(label, error);
    return res.status(500).json({ success: false, message: 'เกิดข้อผิดพลาดภายในระบบ' });
}

async function savePublicImageData(dataUrl, prefix, maxBytes = 5 * 1024 * 1024, executor = dbPool) {
    const { buffer, extension } = decodeImageDataUrl(dataUrl, maxBytes);
    const fileName = `${prefix}_${randomToken(12)}.${extension}`;
    const webPath = `/uploads/products/${fileName}`;
    const mimeType = extension === 'png' ? 'image/png' : (extension === 'jpg' || extension === 'jpeg' ? 'image/jpeg' : 'image/webp');

    try {
        const dirPath = path.join(__dirname, 'public', 'uploads', 'products');
        fs.mkdirSync(dirPath, { recursive: true });
        fs.writeFileSync(path.join(dirPath, fileName), buffer, { flag: 'wx' });
    } catch (fsErr) {
        console.warn('Could not write image to local disk cache:', fsErr.message);
    }

    await saveFileToDb(webPath, mimeType, buffer, executor);
    return webPath;
}

function decodeModelDataUrl(dataUrl, maxBytes = 50 * 1024 * 1024) {
    if (typeof dataUrl !== 'string') throw new Error('Invalid model data');
    const match = /^data:(?:application\/octet-stream|model\/gltf-binary|application\/x-gltf-binary);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
    const base64Data = match ? match[1] : dataUrl.split(',')[1] || dataUrl;
    const buffer = Buffer.from(base64Data, 'base64');
    if (buffer.length < 4 || buffer.length > maxBytes) throw new Error('Model is empty or too large');
    
    // Check GLB magic number 0x46546C67 (little-endian for 'glTF') or 0x676C5446 (big-endian)
    const magic = buffer.readUInt32BE(0);
    if (magic !== 0x676c5446 && magic !== 0x67546c46 && magic !== 0x46546c67) {
        throw new Error('Invalid GLB model file');
    }
    return { buffer, extension: 'glb' };
}

async function savePublicModelData(dataUrl, prefix, executor = dbPool) {
    const { buffer, extension } = decodeModelDataUrl(dataUrl);
    const fileName = `${prefix}_${randomToken(12)}.${extension}`;
    const webPath = `/uploads/models/${fileName}`;
    const mimeType = 'model/gltf-binary';

    try {
        const dirPath = path.join(__dirname, 'public', 'uploads', 'models');
        fs.mkdirSync(dirPath, { recursive: true });
        fs.writeFileSync(path.join(dirPath, fileName), buffer, { flag: 'wx' });
    } catch (fsErr) {
        console.warn('Could not write model to local disk cache:', fsErr.message);
    }

    await saveFileToDb(webPath, mimeType, buffer, executor);
    return webPath;
}

function parseFromAddress() {
    const rawFrom = (process.env.MAIL_FROM_EMAIL || process.env.SMTP_FROM || process.env.SMTP_USER || '').trim();
    const angleMatch = /^(.*?)<([^>]+)>$/.exec(rawFrom);
    if (angleMatch) {
        return {
            name: angleMatch[1].replace(/^["']|["']$/g, '').trim() || 'บ้านแว่นตา (Baan Waenta)',
            email: angleMatch[2].trim()
        };
    }
    return {
        name: process.env.MAIL_FROM_NAME || 'บ้านแว่นตา (Baan Waenta)',
        email: rawFrom
    };
}

function isRealEmailDisabled() {
    return process.env.DISABLE_REAL_EMAIL === '1' || process.env.NODE_ENV === 'test';
}

function getEmailTransporter(overridePort = null) {
    if (isRealEmailDisabled()) return null;
    const user = process.env.SMTP_USER ? process.env.SMTP_USER.trim() : '';
    const pass = process.env.SMTP_PASS ? process.env.SMTP_PASS.replace(/\s+/g, '') : '';

    if (!user || !pass || pass === 'your_gmail_app_password_here') {
        return null;
    }

    const host = process.env.SMTP_HOST || 'smtp.gmail.com';
    // Port 587 (STARTTLS) is preferred; overridePort allows automatic 465/587 fallback
    const port = overridePort || parseInt(process.env.SMTP_PORT || '587', 10);
    const secure = overridePort ? port === 465 : (process.env.SMTP_SECURE === 'true' || port === 465);

    return nodemailer.createTransport({
        host,
        port,
        secure,
        auth: { user, pass },
        connectionTimeout: 8000,
        greetingTimeout: 8000,
        socketTimeout: 12000
    });
}

async function sendResetOtpEmail(toEmail, otp) {
    const subject = `[บ้านแว่นตา] รหัสยืนยันการตั้งรหัสผ่านใหม่: ${otp}`;
    const textContent = `สวัสดีครับ/ค่ะ,\n\nรหัส OTP สำหรับตั้งรหัสผ่านใหม่ของคุณคือ: ${otp}\nรหัสนี้จะหมดอายุภายใน 15 นาที\n\nหากคุณไม่ได้ร้องขอ โปรดเพิกเฉยต่ออีเมลนี้`;
    const htmlContent = `
        <div style="font-family: 'Prompt', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 500px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px; background: #ffffff;">
            <div style="text-align: center; margin-bottom: 24px;">
                <h2 style="color: #0f172a; margin: 0; font-size: 24px;">บ้านแว่นตา<span style="color: #2563eb;">.store</span></h2>
                <p style="color: #64748b; font-size: 14px; margin-top: 4px;">ระบบตั้งรหัสผ่านใหม่</p>
            </div>
            <p style="color: #334155; font-size: 15px; line-height: 1.6;">
                สวัสดีครับ/ค่ะ,<br>
                เราได้รับคำขอรีเซ็ตรหัสผ่านสำหรับบัญชีที่ผูกกับอีเมลนี้ กรุณาใช้รหัส OTP 6 หลักด้านล่างนี้เพื่อตั้งรหัสผ่านใหม่:
            </p>
            <div style="text-align: center; margin: 30px 0;">
                <span style="display: inline-block; font-size: 32px; font-weight: 700; letter-spacing: 6px; color: #1e40af; background: #eff6ff; padding: 14px 28px; border-radius: 10px; border: 1px dashed #3b82f6;">
                    ${otp}
                </span>
            </div>
            <p style="color: #64748b; font-size: 13px; line-height: 1.5;">
                ⏱️ รหัส OTP นี้จะหมดอายุภายใน <strong>15 นาที</strong><br>
                🔒 หากท่านไม่ได้ทำการขอรีเซ็ตรหัสผ่าน โปรดเพิกเฉยต่ออีเมลฉบับนี้ บัญชีของท่านยังคงปลอดภัย
            </p>
            <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 24px 0;">
            <p style="color: #94a3b8; font-size: 12px; text-align: center; margin: 0;">
                ทีมงาน บ้านแว่นตา (Baan Waenta Store)<br>
                อีเมลนี้เป็นการแจ้งเตือนอัตโนมัติ กรุณาอย่าตอบกลับ
            </p>
        </div>
    `;

    const sender = parseFromAddress();
    const webhookUrl = !isRealEmailDisabled() ? (process.env.MAIL_WEBHOOK_URL || '').trim() : '';
    const webhookSecret = (process.env.MAIL_WEBHOOK_SECRET || '').trim();
    const brevoKey = !isRealEmailDisabled() ? (process.env.BREVO_API_KEY || '').trim() : '';
    const resendKey = !isRealEmailDisabled() ? (process.env.RESEND_API_KEY || '').trim() : '';

    // 0. Google Apps Script / Custom HTTPS Mail Webhook (Port 443 — Free Gmail, zero SMS verification, 100% Render-safe)
    if (webhookUrl) {
        const res = await fetch(webhookUrl, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            redirect: 'follow',
            body: JSON.stringify({
                secret: webhookSecret,
                to: toEmail,
                subject,
                text: textContent,
                html: htmlContent,
                fromName: sender.name || 'บ้านแว่นตา (Baan Waenta)'
            }),
            signal: AbortSignal.timeout(15000)
        });
        const rawText = await res.text().catch(() => '');
        let parsed = null;
        try { parsed = JSON.parse(rawText); } catch (_) {}
        if (!res.ok || (parsed && parsed.ok === false)) {
            throw new Error(`Mail Webhook error (${res.status}): ${(parsed?.error || rawText).slice(0, 200)}`);
        }
        return { delivered: true, provider: 'webhook', devFallback: false };
    }

    // 1. Brevo Transactional Email HTTPS API (Port 443 — 100% reliable on Render Free Tier)
    if (brevoKey && sender.email) {
        const res = await fetch('https://api.brevo.com/v3/smtp/email', {
            method: 'POST',
            headers: {
                'accept': 'application/json',
                'content-type': 'application/json',
                'api-key': brevoKey
            },
            body: JSON.stringify({
                sender: { name: sender.name, email: sender.email },
                to: [{ email: toEmail }],
                subject,
                htmlContent,
                textContent
            }),
            signal: AbortSignal.timeout(12000)
        });
        if (!res.ok) {
            const errBody = await res.text().catch(() => '');
            throw new Error(`Brevo API error (${res.status}): ${errBody.slice(0, 200)}`);
        }
        return { delivered: true, provider: 'brevo', devFallback: false };
    }

    // 2. Resend HTTPS API (Port 443 — 100% reliable on Render)
    if (resendKey && sender.email) {
        const res = await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                'authorization': `Bearer ${resendKey}`
            },
            body: JSON.stringify({
                from: `${sender.name} <${sender.email}>`,
                to: [toEmail],
                subject,
                html: htmlContent,
                text: textContent
            }),
            signal: AbortSignal.timeout(12000)
        });
        if (!res.ok) {
            const errBody = await res.text().catch(() => '');
            throw new Error(`Resend API error (${res.status}): ${errBody.slice(0, 200)}`);
        }
        return { delivered: true, provider: 'resend', devFallback: false };
    }

    // 3. SMTP via Nodemailer (Localhost or hosts with open SMTP ports)
    const transporter = getEmailTransporter();
    if (!transporter) {
        if (IS_PRODUCTION && !isRealEmailDisabled()) {
            throw new Error('ระบบยังไม่ได้ตั้งค่าผู้ให้บริการส่งอีเมล (BREVO_API_KEY, RESEND_API_KEY หรือ SMTP)');
        }
        console.log('========================================================');
        console.log('[DEV FALLBACK] FORGOT PASSWORD OTP:');
        console.log(`To: ${toEmail}`);
        console.log(`OTP: ${otp} (Valid for 15 minutes)`);
        console.log('Configure BREVO_API_KEY, RESEND_API_KEY, or SMTP_USER/SMTP_PASS to deliver real emails.');
        console.log('========================================================');
        return { delivered: false, provider: 'dev', devFallback: true };
    }

    const fromAddress = sender.email ? `"${sender.name}" <${sender.email}>` : `"บ้านแว่นตา (Baan Waenta)" <${process.env.SMTP_USER.trim()}>`;
    const mailOptions = {
        from: fromAddress,
        to: toEmail,
        subject,
        text: textContent,
        html: htmlContent
    };

    try {
        await transporter.sendMail(mailOptions);
        return { delivered: true, provider: 'smtp', devFallback: false };
    } catch (primaryErr) {
        logServerError('Primary SMTP port delivery failed, attempting fallback port', primaryErr);
        const altPort = (transporter.options && transporter.options.port === 587) ? 465 : 587;
        const fallbackTransporter = getEmailTransporter(altPort);
        if (fallbackTransporter) {
            try {
                await fallbackTransporter.sendMail(mailOptions);
                return { delivered: true, provider: 'smtp-fallback', devFallback: false };
            } catch (fallbackErr) {
                logServerError('Fallback SMTP delivery also failed', fallbackErr);
            }
        }
        throw new Error(`ไม่สามารถส่งอีเมล OTP ได้ (${primaryErr.message}) กรุณาตั้งค่า BREVO_API_KEY บน Render หรือตรวจสอบ SMTP`);
    }
}

const authRateLimit = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 20 });
const forgotPasswordRateLimit = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 15 });
const vtoRateLimit = createRateLimiter({ windowMs: 5 * 60 * 1000, max: 120 });
app.use('/api', async (req, _res, next) => {
    if (!isDbInitialized && process.env.SKIP_DB_INIT !== '1' && req.path !== '/config') {
        try {
            await initialization;
        } catch (_) {}
    }
    next();
});
app.use('/api', loadSession);

// ==========================================
// REST API ENDPOINTS
// ==========================================

app.get('/api/config', (_req, res) => {
    res.json({ success: true, googleClientId: GOOGLE_CLIENT_ID });
});

// 1. Authentication: Login
app.post('/api/auth/login', requireTrustedOrigin, authRateLimit, async (req, res) => {
    const username = cleanText(req.body.username, 255);
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    if (!username || !password || password.length > 128) {
        return res.status(400).json({ success: false, message: 'ข้อมูลเข้าสู่ระบบไม่ถูกต้อง' });
    }
    try {
        const [users] = await dbPool.query('SELECT * FROM users WHERE name = ? OR username = ?', [username, username]);
        if (users.length === 0) {
            return res.status(401).json({ success: false, message: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' });
        }
        const user = users[0];
        const isPasswordValid = await bcrypt.compare(password, user.password_hash);
        if (!isPasswordValid) {
            return res.status(401).json({ success: false, message: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' });
        }
        const csrfToken = await startSession(user.id, req, res);
        res.json({
            success: true,
            user: publicUser(user),
            csrfToken
        });
    } catch (error) {
        sendServerError(res, error, 'Login failed');
    }
});

// 2. Authentication: Register
app.post('/api/auth/register', requireTrustedOrigin, authRateLimit, async (req, res) => {
    const username = cleanText(req.body.username, 80);
    const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = req.body.password;
    if (!username || !isEmail(email) || !isStrongPassword(password)) {
        return res.status(400).json({ success: false, message: 'ชื่อผู้ใช้ อีเมล หรือรหัสผ่านไม่ถูกต้อง' });
    }
    try {
        const [existing] = await dbPool.query('SELECT * FROM users WHERE name = ? OR username = ? OR email = ?', [username, username, email]);
        if (existing.length > 0) {
            return res.status(400).json({ success: false, message: 'ชื่อผู้ใช้งานหรืออีเมลนี้ถูกใช้ไปแล้ว' });
        }
        const passwordHash = await bcrypt.hash(password, 12);
        const [result] = await dbPool.query(
            'INSERT INTO users (name, email, password_hash, username, role) VALUES (?, ?, ?, ?, "customer")',
            [username, email, passwordHash, username]
        );

        res.json({
            success: true,
            userId: result.insertId,
            message: 'สมัครสมาชิกสำเร็จ'
        });
    } catch (error) {
        sendServerError(res, error, 'Registration failed');
    }
});

// 2.5 Authentication: Google Sign-in/Sign-up
app.post('/api/auth/google', requireTrustedOrigin, authRateLimit, async (req, res) => {
    const accessToken = typeof req.body.access_token === 'string' ? req.body.access_token : '';
    if (!accessToken || accessToken.length > 4096) {
        return res.status(400).json({ success: false, message: 'Google token ไม่ถูกต้อง' });
    }
    try {
        const tokenInfoResponse = await fetch(`https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(accessToken)}`, {
            signal: AbortSignal.timeout(10000)
        });
        if (!tokenInfoResponse.ok) return res.status(401).json({ success: false, message: 'Google token ไม่ถูกต้องหรือหมดอายุ' });
        const tokenInfo = await tokenInfoResponse.json();
        const tokenClientId = tokenInfo.aud || tokenInfo.audience || tokenInfo.azp || tokenInfo.issued_to;
        if (tokenInfo.expires_in && Number(tokenInfo.expires_in) <= 0) {
            return res.status(401).json({ success: false, message: 'Google token หมดอายุแล้ว' });
        }
        if (!tokenClientId || tokenClientId !== GOOGLE_CLIENT_ID) {
            console.error('Google token client mismatch:', { tokenClientId, expected: GOOGLE_CLIENT_ID });
            return res.status(401).json({ success: false, message: 'Google token ไม่ได้ออกให้แอปนี้' });
        }

        const profileResponse = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
            headers: { Authorization: `Bearer ${accessToken}` },
            signal: AbortSignal.timeout(10000)
        });
        if (!profileResponse.ok) return res.status(401).json({ success: false, message: 'ไม่สามารถยืนยันบัญชี Google ได้' });
        const profile = await profileResponse.json();
        if (profile.email_verified !== true) {
            return res.status(401).json({ success: false, message: 'บัญชี Google นี้ยังไม่ได้ยืนยันอีเมล' });
        }
        const email = typeof profile.email === 'string' ? profile.email.trim().toLowerCase() : '';
        const name = cleanText(profile.name, 255) || (email ? email.split('@')[0] : 'Google User');
        const googleSub = cleanText(profile.sub, 255) || cleanText(tokenInfo.user_id, 255);
        const avatar = typeof profile.picture === 'string' && profile.picture.length <= 2048 ? profile.picture : null;
        if (!isEmail(email) || !name || !googleSub) {
            return res.status(401).json({ success: false, message: 'ไม่สามารถดึงข้อมูลอีเมลจากบัญชี Google ได้' });
        }

        const [users] = await dbPool.query('SELECT * FROM users WHERE google_sub = ? OR email = ? LIMIT 1', [googleSub, email]);
        let user = users[0];
        let generatedUsername = `${email.split('@')[0]}_${googleSub.slice(-8)}_google`;
        if (generatedUsername.length > 80) generatedUsername = generatedUsername.slice(0, 80);

        if (user) {
            await dbPool.query(
                'UPDATE users SET google_sub = ?, name = COALESCE(name, ?), avatar_url = COALESCE(avatar_url, ?) WHERE id = ?',
                [googleSub, name, avatar, user.id]
            );
            const [updatedUsers] = await dbPool.query('SELECT * FROM users WHERE id = ?', [user.id]);
            user = updatedUsers[0];
        } else {
            const dummyPassword = await bcrypt.hash(randomToken(), 12);
            let uniqueUsername = generatedUsername;
            const [existing] = await dbPool.query('SELECT id FROM users WHERE username = ? LIMIT 1', [uniqueUsername]);
            if (existing.length > 0) {
                uniqueUsername = `${email.split('@')[0]}_${randomToken(6)}`;
            }
            const [result] = await dbPool.query(
                'INSERT INTO users (name, email, password_hash, avatar_url, username, google_sub, role) VALUES (?, ?, ?, ?, ?, ?, "customer")',
                [name, email, dummyPassword, avatar, uniqueUsername, googleSub]
            );
            const [newUsers] = await dbPool.query('SELECT * FROM users WHERE id = ?', [result.insertId]);
            user = newUsers[0];
        }

        const csrfToken = await startSession(user.id, req, res);
        res.json({ success: true, user: publicUser(user), csrfToken });
    } catch (error) {
        sendServerError(res, error, 'Google authentication failed');
    }
});

function timingSafeEqualHex(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
    return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

const MAX_OTP_ATTEMPTS = 5;

// 2.51 Authentication: Request Password Reset OTP (Real Email Delivery + Anti-Enumeration)
app.post('/api/auth/forgot-password', requireTrustedOrigin, forgotPasswordRateLimit, async (req, res) => {
    const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';

    if (!isEmail(email)) {
        return res.status(400).json({ success: false, message: 'กรุณากรอกรูปแบบอีเมลให้ถูกต้อง' });
    }

    try {
        const [users] = await dbPool.query('SELECT id, email, name FROM users WHERE email = ? LIMIT 1', [email]);

        if (users.length === 0) {
            // Anti-enumeration: respond identically with 200 without revealing whether account exists
            await new Promise(resolve => setTimeout(resolve, 400));
            return res.json({
                success: true,
                message: 'หากอีเมลนี้ลงทะเบียนอยู่ในระบบ เราได้ส่งรหัส OTP 6 หลักไปยังกล่องจดหมายของคุณแล้ว'
            });
        }

        const user = users[0];
        const otp = String(crypto.randomInt(100000, 1000000));
        const otpHash = hashToken(otp);
        const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

        await dbPool.query('UPDATE password_resets SET used = 1 WHERE email = ? AND used = 0', [email]);
        await dbPool.query(
            'INSERT INTO password_resets (user_id, email, otp_hash, expires_at, attempts, used) VALUES (?, ?, ?, ?, 0, 0)',
            [user.id, email, otpHash, expiresAt]
        );

        const delivery = await sendResetOtpEmail(email, otp);

        const payload = {
            success: true,
            delivered: delivery.delivered === true,
            message: delivery.delivered
                ? 'ส่งรหัส OTP 6 หลักไปยังอีเมลของคุณเรียบร้อยแล้ว (ตรวจสอบในกล่องจดหมายหรือ Spam)'
                : 'สร้างรหัส OTP แล้ว (โหมดทดสอบยังไม่ได้ตั้งค่าผู้ให้บริการส่งอีเมล)'
        };
        // Security: NEVER expose devOtp in production
        if (delivery.devFallback && !IS_PRODUCTION) {
            payload.devOtp = otp;
        }
        res.json(payload);
    } catch (error) {
        logServerError('Forgot password request failed', error);
        if (/Brevo|Resend|SMTP|ส่งอีเมล|ผู้ให้บริการส่งอีเมล/i.test(error.message || '')) {
            return res.status(503).json({ success: false, message: error.message });
        }
        sendServerError(res, error, 'Forgot password request failed');
    }
});

// 2.52 Authentication: Verify 6-digit Password Reset OTP
app.post('/api/auth/verify-reset-otp', requireTrustedOrigin, forgotPasswordRateLimit, async (req, res) => {
    const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const otp = typeof req.body.otp === 'string' ? req.body.otp.trim() : '';

    if (!isEmail(email) || !/^\d{6}$/.test(otp)) {
        return res.status(400).json({ success: false, message: 'กรุณากรอกอีเมลและรหัส OTP 6 หลักให้ถูกต้อง' });
    }

    try {
        const [records] = await dbPool.query(
            'SELECT * FROM password_resets WHERE email = ? AND used = 0 ORDER BY id DESC LIMIT 1',
            [email]
        );
        if (records.length === 0) {
            return res.status(400).json({ success: false, message: 'ไม่พบรหัส OTP หรือรหัสถูกใช้งานไปแล้ว กรุณาขอรหัสใหม่' });
        }

        const record = records[0];
        if (new Date(record.expires_at) < new Date()) {
            await dbPool.query('UPDATE password_resets SET used = 1 WHERE id = ?', [record.id]);
            return res.status(400).json({ success: false, message: 'รหัส OTP หมดอายุแล้ว กรุณากดขอรหัสใหม่' });
        }
        if (record.attempts >= MAX_OTP_ATTEMPTS) {
            await dbPool.query('UPDATE password_resets SET used = 1 WHERE id = ?', [record.id]);
            return res.status(429).json({ success: false, message: 'กรอกรหัส OTP ผิดเกินจำนวนครั้งที่กำหนด กรุณาขอรหัสใหม่' });
        }

        if (!timingSafeEqualHex(hashToken(otp), record.otp_hash)) {
            const nextAttempts = record.attempts + 1;
            await dbPool.query('UPDATE password_resets SET attempts = ? WHERE id = ?', [nextAttempts, record.id]);
            const remaining = Math.max(0, MAX_OTP_ATTEMPTS - nextAttempts);
            return res.status(400).json({
                success: false,
                message: remaining > 0
                    ? `รหัส OTP ไม่ถูกต้อง (ลองได้อีก ${remaining} ครั้ง)`
                    : 'กรอกรหัส OTP ผิดครบจำนวนครั้งที่กำหนด กรุณาขอรหัสใหม่'
            });
        }

        res.json({ success: true, message: 'ยืนยันรหัส OTP สำเร็จ กรุณาตั้งรหัสผ่านใหม่' });
    } catch (error) {
        sendServerError(res, error, 'Verify reset OTP failed');
    }
});

// 2.53 Authentication: Reset Password with Verified OTP
app.post('/api/auth/reset-password', requireTrustedOrigin, forgotPasswordRateLimit, async (req, res) => {
    const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const otp = typeof req.body.otp === 'string' ? req.body.otp.trim() : '';
    const newPassword = typeof req.body.newPassword === 'string' ? req.body.newPassword : '';

    if (!isEmail(email) || !/^\d{6}$/.test(otp)) {
        return res.status(400).json({ success: false, message: 'กรุณาระบุอีเมลและรหัส OTP 6 หลักให้ครบถ้วน' });
    }

    if (!isStrongPassword(newPassword)) {
        return res.status(400).json({
            success: false,
            message: 'รหัสผ่านใหม่ต้องมีความยาวอย่างน้อย 8 ตัวอักษร และมีทั้งตัวอักษรและตัวเลขหรือสัญลักษณ์พิเศษ'
        });
    }

    try {
        const [records] = await dbPool.query(
            'SELECT * FROM password_resets WHERE email = ? AND used = 0 ORDER BY id DESC LIMIT 1',
            [email]
        );

        if (records.length === 0) {
            return res.status(400).json({ success: false, message: 'ไม่พบคำขอรีเซ็ตรหัสผ่าน หรือรหัส OTP ถูกใช้งานไปแล้ว' });
        }

        const record = records[0];
        if (new Date(record.expires_at) < new Date()) {
            await dbPool.query('UPDATE password_resets SET used = 1 WHERE id = ?', [record.id]);
            return res.status(400).json({ success: false, message: 'รหัส OTP หมดอายุแล้ว กรุณาขอรหัสใหม่' });
        }
        if (record.attempts >= MAX_OTP_ATTEMPTS) {
            await dbPool.query('UPDATE password_resets SET used = 1 WHERE id = ?', [record.id]);
            return res.status(429).json({ success: false, message: 'กรอกรหัส OTP ผิดเกินจำนวนครั้งที่กำหนด กรุณาขอรหัสใหม่' });
        }

        if (!timingSafeEqualHex(hashToken(otp), record.otp_hash)) {
            await dbPool.query('UPDATE password_resets SET attempts = attempts + 1 WHERE id = ?', [record.id]);
            return res.status(400).json({ success: false, message: 'รหัส OTP ไม่ถูกต้อง' });
        }

        const passwordHash = await bcrypt.hash(newPassword, 12);
        await dbPool.query('UPDATE users SET password_hash = ? WHERE id = ?', [passwordHash, record.user_id]);
        await dbPool.query('UPDATE password_resets SET used = 1 WHERE id = ?', [record.id]);
        await dbPool.query('DELETE FROM sessions WHERE user_id = ?', [record.user_id]);
        invalidateSessionCache(record.user_id);

        res.json({
            success: true,
            message: 'ตั้งรหัสผ่านใหม่สำเร็จแล้ว กรุณาเข้าสู่ระบบด้วยรหัสผ่านใหม่'
        });
    } catch (error) {
        sendServerError(res, error, 'Reset password failed');
    }
});

app.get('/api/auth/me', requireAuth, (req, res) => {
    res.json({ success: true, user: publicUser(req.user), csrfToken: req.session.csrf_token });
});

app.post('/api/auth/logout', requireAuth, requireCsrf, async (req, res) => {
    try {
        await dbPool.query('DELETE FROM sessions WHERE id = ?', [req.session.session_id]);
        invalidateSessionCache(req.user.id);
        const secure = IS_PRODUCTION || req.get('X-Forwarded-Proto') === 'https';
        res.setHeader('Set-Cookie', clearSessionCookie(secure));
        res.json({ success: true });
    } catch (error) {
        sendServerError(res, error, 'Logout failed');
    }
});

// 2.6 Update User Profile Details
app.post('/api/auth/update-profile', requireAuth, requireCsrf, async (req, res) => {
    const name = cleanText(req.body.name, 255);
    const username = cleanText(req.body.username, 80);
    try {
        if (!name || !username) {
            return res.status(400).json({ success: false, message: 'ชื่อหรือชื่อผู้ใช้ไม่ถูกต้อง' });
        }
        const [existing] = await dbPool.query('SELECT id FROM users WHERE username = ? AND id != ?', [username, req.user.id]);
        if (existing.length > 0) {
            return res.status(400).json({ success: false, message: 'ชื่อผู้ใช้งานนี้ถูกใช้ไปแล้ว' });
        }
        await dbPool.query('UPDATE users SET name = ?, username = ? WHERE id = ?', [name, username, req.user.id]);
        await dbPool.query('UPDATE reviews SET user_name = ? WHERE user_id = ?', [`คุณ ${name}`, req.user.id]);
        invalidateSessionCache(req.user.id);
        invalidateStoreCache('reviews');
        const [rows] = await dbPool.query('SELECT * FROM users WHERE id = ?', [req.user.id]);
        res.json({ success: true, user: publicUser(rows[0]), message: 'อัปเดตข้อมูลสำเร็จ' });
    } catch (error) {
        sendServerError(res, error, 'Update profile failed');
    }
});

// 2.7 Update User Avatar (Profile Picture)
app.post('/api/auth/update-avatar', requireAuth, requireCsrf, async (req, res) => {
    const { avatar_data } = req.body;
    try {
        if (!avatar_data) {
            return res.status(400).json({ success: false, message: 'ข้อมูลไม่ครบถ้วน' });
        }
        decodeImageDataUrl(avatar_data, 2 * 1024 * 1024);
        const fastAvatarUrl = `/api/users/${req.user.id}/avatar?v=${avatar_data.length}&t=${Date.now()}`;
        await dbPool.query('UPDATE users SET avatar_url = ? WHERE id = ?', [avatar_data, req.user.id]);
        await dbPool.query('UPDATE reviews SET avatar_url = ? WHERE user_id = ?', [fastAvatarUrl, req.user.id]);
        invalidateSessionCache(req.user.id);
        invalidateStoreCache('avatars', 'reviews');
        res.json({ success: true, avatar_url: fastAvatarUrl, message: 'อัปเดตรูปโปรไฟล์สำเร็จ' });
    } catch (error) {
        if (/image|format|large|WebP/i.test(error.message)) {
            return res.status(400).json({ success: false, message: 'รูปภาพไม่ถูกต้องหรือมีขนาดเกิน 2 MB' });
        }
        sendServerError(res, error, 'Update avatar failed');
    }
});

function sendDecodedAvatarResponse(res, rawAvatar, cacheKey) {
    if (!rawAvatar) return res.status(404).end();
    if (!rawAvatar.startsWith('data:')) {
        return res.redirect(302, rawAvatar);
    }
    const match = rawAvatar.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
    if (!match) return res.status(404).end();
    const payload = { mimeType: match[1], buffer: Buffer.from(match[2], 'base64') };
    setCachedValue(cacheKey, payload, 600000);
    res.setHeader('Content-Type', payload.mimeType);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    return res.send(payload.buffer);
}

app.get('/api/users/:id/avatar', async (req, res) => {
    const userId = integerInRange(req.params.id, 1, Number.MAX_SAFE_INTEGER);
    if (!userId) return res.status(400).end();
    const cacheKey = `avatars:user:${userId}`;
    const cached = getCachedValue(cacheKey);
    if (cached) {
        res.setHeader('Content-Type', cached.mimeType);
        res.setHeader('Cache-Control', 'public, max-age=86400');
        return res.send(cached.buffer);
    }
    try {
        const [rows] = await dbPool.query('SELECT avatar_url FROM users WHERE id = ? LIMIT 1', [userId]);
        if (!rows.length || !rows[0].avatar_url) return res.status(404).end();
        return sendDecodedAvatarResponse(res, rows[0].avatar_url, cacheKey);
    } catch (error) {
        sendServerError(res, error, 'Serve user avatar failed');
    }
});

app.get('/api/reviews/:id/avatar', async (req, res) => {
    const reviewId = integerInRange(req.params.id, 1, Number.MAX_SAFE_INTEGER);
    if (!reviewId) return res.status(400).end();
    const cacheKey = `avatars:review:${reviewId}`;
    const cached = getCachedValue(cacheKey);
    if (cached) {
        res.setHeader('Content-Type', cached.mimeType);
        res.setHeader('Cache-Control', 'public, max-age=86400');
        return res.send(cached.buffer);
    }
    try {
        const [rows] = await dbPool.query('SELECT avatar_url FROM reviews WHERE id = ? LIMIT 1', [reviewId]);
        if (!rows.length || !rows[0].avatar_url) return res.status(404).end();
        return sendDecodedAvatarResponse(res, rows[0].avatar_url, cacheKey);
    } catch (error) {
        sendServerError(res, error, 'Serve review avatar failed');
    }
});

async function queryProductsCatalog(includeInactive = false) {
    const cacheKey = includeInactive ? 'products:admin' : 'products:public';
    if (!includeInactive) {
        const cached = getCachedValue(cacheKey);
        if (cached) return cached;
    }

    const whereClause = includeInactive ? '' : 'WHERE p.is_active = 1';
    const [rawProducts] = await dbPool.query(`
        SELECT p.*,
               CASE
                   WHEN (COALESCE(rid.cnt, 0) + COALESCE(rname.cnt, 0)) > 0
                   THEN ROUND((COALESCE(rid.rating_sum, 0) + COALESCE(rname.rating_sum, 0)) / (COALESCE(rid.cnt, 0) + COALESCE(rname.cnt, 0)), 1)
                   ELSE 0
               END AS avg_rating,
               (COALESCE(rid.cnt, 0) + COALESCE(rname.cnt, 0)) AS review_count,
               COALESCE(sales.total_sold, 0) AS total_sold
        FROM products p
        LEFT JOIN (
            SELECT product_id, COUNT(*) AS cnt, SUM(rating) AS rating_sum
            FROM reviews
            WHERE product_id IS NOT NULL
            GROUP BY product_id
        ) rid ON rid.product_id = p.id
        LEFT JOIN (
            SELECT product_name, COUNT(*) AS cnt, SUM(rating) AS rating_sum
            FROM reviews
            WHERE product_id IS NULL
            GROUP BY product_name
        ) rname ON rname.product_name = p.name
        LEFT JOIN (
            SELECT oi.product_id, SUM(oi.quantity) AS total_sold
            FROM order_items oi
            JOIN orders o ON o.id = oi.order_id
            WHERE o.status != 'cancelled'
            GROUP BY oi.product_id
        ) sales ON sales.product_id = p.id
        ${whereClause}
        ORDER BY p.id ASC
    `);

    const totalCount = rawProducts.length;
    const hotQuota = totalCount >= 4 ? Math.min(2, Math.floor(totalCount * 0.3)) : (totalCount >= 2 ? 1 : 0);
    const newQuota = totalCount >= 4 ? Math.min(2, Math.floor(totalCount * 0.3)) : (totalCount >= 3 ? 1 : 0);

    const hotIds = new Set();
    const newIds = new Set();

    const soldSorted = [...rawProducts]
        .filter(p => Number(p.total_sold) > 0)
        .sort((a, b) => Number(b.total_sold) - Number(a.total_sold) || Number(b.avg_rating) - Number(a.avg_rating) || Number(a.id) - Number(b.id));
    for (const p of soldSorted) {
        if (hotIds.size >= hotQuota) break;
        hotIds.add(p.id);
    }

    const newestSorted = [...rawProducts].sort((a, b) => Number(b.id) - Number(a.id));
    for (const p of newestSorted) {
        if (newIds.size >= newQuota) break;
        if (!hotIds.has(p.id)) newIds.add(p.id);
    }

    if (hotIds.size < hotQuota) {
        const fallbackHot = [...rawProducts]
            .filter(p => !hotIds.has(p.id) && !newIds.has(p.id))
            .sort((a, b) => Number(b.avg_rating) - Number(a.avg_rating) || Number(a.stock) - Number(b.stock) || Number(a.id) - Number(b.id));
        for (const p of fallbackHot) {
            if (hotIds.size >= hotQuota) break;
            hotIds.add(p.id);
        }
    }

    const products = rawProducts.map(p => ({
        ...p,
        total_sold: Number(p.total_sold || 0),
        badge: hotIds.has(p.id) ? 'HOT' : (newIds.has(p.id) ? 'NEW' : null)
    }));

    if (!includeInactive) {
        setCachedValue(cacheKey, products, 60000);
    }
    return products;
}

// 3. Products: List all active (with average rating, review count, real sales & auto HOT/NEW badges)
app.get('/api/products', async (req, res) => {
    try {
        const includeInactive = req.user?.role === 'admin' && req.query.include_inactive === '1';
        const products = await queryProductsCatalog(includeInactive);
        res.json({ success: true, products });
    } catch (error) {
        sendServerError(res, error, 'List products failed');
    }
});

// 3.1 Products: Get single product by ID
app.get('/api/products/:id', async (req, res) => {
    const productId = integerInRange(req.params.id, 1, Number.MAX_SAFE_INTEGER);
    if (!productId) return res.status(400).json({ success: false, message: 'หมายเลขสินค้าไม่ถูกต้อง' });
    try {
        const cachedList = getCachedValue('products:public');
        if (cachedList) {
            const found = cachedList.find(p => p.id === productId);
            if (found) return res.json({ success: true, product: found });
        }
        const singleCacheKey = `products:item:${productId}`;
        const cachedItem = getCachedValue(singleCacheKey);
        if (cachedItem) return res.json({ success: true, product: cachedItem });

        const [rows] = await dbPool.query(`
            SELECT p.*,
                   CASE
                       WHEN (COALESCE(rid.cnt, 0) + COALESCE(rname.cnt, 0)) > 0
                       THEN ROUND((COALESCE(rid.rating_sum, 0) + COALESCE(rname.rating_sum, 0)) / (COALESCE(rid.cnt, 0) + COALESCE(rname.cnt, 0)), 1)
                       ELSE 0
                   END AS avg_rating,
                   (COALESCE(rid.cnt, 0) + COALESCE(rname.cnt, 0)) AS review_count
            FROM products p
            LEFT JOIN (
                SELECT product_id, COUNT(*) AS cnt, SUM(rating) AS rating_sum
                FROM reviews
                WHERE product_id = ?
                GROUP BY product_id
            ) rid ON rid.product_id = p.id
            LEFT JOIN (
                SELECT product_name, COUNT(*) AS cnt, SUM(rating) AS rating_sum
                FROM reviews
                WHERE product_id IS NULL
                GROUP BY product_name
            ) rname ON rname.product_name = p.name
            WHERE p.id = ? AND p.is_active = 1
            LIMIT 1
        `, [productId, productId]);
        if (!rows.length) return res.status(404).json({ success: false, message: 'ไม่พบสินค้านี้ในระบบ' });
        setCachedValue(singleCacheKey, rows[0], 60000);
        res.json({ success: true, product: rows[0] });
    } catch (error) {
        sendServerError(res, error, 'Get product failed');
    }
});

// 3.2 Lenses & Lens Index Catalog
app.get('/api/lenses', async (_req, res) => {
    try {
        let lenses = getCachedValue('lenses:all');
        if (!lenses) {
            const [rows] = await dbPool.query('SELECT * FROM lenses ORDER BY id ASC');
            lenses = setCachedValue('lenses:all', rows, 300000);
        }
        res.json({
            success: true,
            lenses,
            lensIndexes: Object.values(LENS_INDEX_OPTIONS)
        });
    } catch (error) {
        sendServerError(res, error, 'List lenses failed');
    }
});

// 4. Products: Add (Admin Only)
app.post('/api/products', requireAdmin, requireCsrf, async (req, res) => {
    const name = cleanText(req.body.name, 255);
    const brand = cleanText(req.body.brand, 255);
    const category = ['Optical', 'Sunglasses'].includes(req.body.category) ? req.body.category : null;
    const frameShape = ['Round', 'Square', 'Aviator', 'Oval', 'CatEye'].includes(req.body.frame_shape) ? req.body.frame_shape : null;
    const price = numberInRange(req.body.price, 0, 1000000);
    const stock = integerInRange(req.body.stock, 0, 1000000);
    const scale = req.body.scale_x !== undefined && req.body.scale_x !== '' ? numberInRange(req.body.scale_x, 0.1, 5.0) : 1.0;
    const offsetY = req.body.offset_y !== undefined && req.body.offset_y !== '' ? numberInRange(req.body.offset_y, -2.0, 2.0) : 0.0;
    const lensWidth = req.body.lens_width_mm !== undefined && req.body.lens_width_mm !== '' ? integerInRange(req.body.lens_width_mm, 35, 75) : 50;
    const bridgeMm = req.body.bridge_mm !== undefined && req.body.bridge_mm !== '' ? integerInRange(req.body.bridge_mm, 12, 30) : 20;
    const templeMm = req.body.temple_mm !== undefined && req.body.temple_mm !== '' ? integerInRange(req.body.temple_mm, 120, 165) : 145;
    const weightG = req.body.weight_g !== undefined && req.body.weight_g !== '' ? numberInRange(req.body.weight_g, 5, 100) : 22.0;
    const material = req.body.material ? cleanText(req.body.material, 100) : 'Acetate / Metal';
    const fitSize = ['Narrow', 'Medium', 'Wide'].includes(req.body.fit_size) ? req.body.fit_size : 'Medium';
    const imageUrl = req.body.image_url;
    const model3d = req.body.model_3d; // optional 3D model base64

    if (!name || !brand || !category || !frameShape || price === null || stock === null || scale === null || offsetY === null || lensWidth === null || bridgeMm === null || templeMm === null || weightG === null || !material) {
        return res.status(400).json({ success: false, message: 'ข้อมูลสินค้าไม่ถูกต้อง' });
    }
    try {
        const conn = await dbPool.getConnection();
        await conn.beginTransaction();

        try {
            // Insert product with temporary empty image values to get insertId
            const [result] = await conn.query(
                `INSERT INTO products (name, brand, category, frame_shape, image_url, tryon_image_url, model_3d_url, price, stock, scale_x, scale_y, scale_z, offset_y, lens_width_mm, bridge_mm, temple_mm, weight_g, material, fit_size, is_active) 
                 VALUES (?, ?, ?, ?, '', '', NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
                [name, brand, category, frameShape, price, stock, scale, scale, scale, offsetY, lensWidth, bridgeMm, templeMm, weightG, material, fitSize]
            );
            const productId = result.insertId;

            let finalImageUrl = '/assets/round.svg';
            let finalTryonUrl = '/assets/round.svg';
            let finalModelUrl = null;

            // Save 3D Model to disk and DB if provided (.glb only)
            if (model3d) {
                try {
                    finalModelUrl = await savePublicModelData(model3d, `model_${productId}`, conn);
                } catch (modelErr) {
                    throw new Error(`Invalid 3D model: ${modelErr.message}`);
                }
            }

            // Process gallery images (1 to 5 images, PNG format only) in parallel
            let rawGallery = [];
            if (Array.isArray(req.body.gallery_images) && req.body.gallery_images.length > 0) {
                rawGallery = req.body.gallery_images.filter(img => typeof img === 'string' && img.trim().length > 0);
            } else if (imageUrl) {
                rawGallery = [imageUrl];
            }

            if (rawGallery.length === 0) {
                throw new Error('Missing product image');
            }

            for (let i = 0; i < rawGallery.length; i++) {
                const imgData = rawGallery[i];
                if (imgData.startsWith('data:image/') && !imgData.startsWith('data:image/png')) {
                    throw new Error('รูปภาพต้องเป็นไฟล์ PNG เท่านั้น');
                }
            }

            const imagePromises = rawGallery.map((imgData, i) => {
                if (imgData.startsWith('data:image/')) {
                    return savePublicImageData(imgData, `product_${productId}_img${i + 1}`, 5 * 1024 * 1024, conn);
                } else if (typeof imgData === 'string' && (imgData.startsWith('/assets/') || imgData.startsWith('/uploads/'))) {
                    return Promise.resolve(imgData);
                }
                throw new Error('Missing product image');
            });

            const savedGalleryUrls = await Promise.all(imagePromises);

            if (savedGalleryUrls.length === 0) {
                throw new Error('Missing product image');
            }

            finalImageUrl = savedGalleryUrls[0];
            finalTryonUrl = savedGalleryUrls[0];
            const finalGalleryJson = JSON.stringify(savedGalleryUrls);

            // Update database with the finalized upload file paths
            await conn.query(
                'UPDATE products SET image_url = ?, tryon_image_url = ?, model_3d_url = ?, gallery_images = ? WHERE id = ?',
                [finalImageUrl, finalTryonUrl, finalModelUrl, finalGalleryJson, productId]
            );

            await conn.commit();
            conn.release();
            invalidateStoreCache('products');
            res.json({ success: true, productId, message: 'เพิ่มสินค้าสำเร็จ' });
        } catch (dbErr) {
            await conn.rollback();
            conn.release();
            throw dbErr;
        }
    } catch (error) {
        if (/รูปภาพต้องเป็นไฟล์ PNG เท่านั้น/.test(error.message)) {
            return res.status(400).json({ success: false, message: 'กรุณาอัปโหลดรูปภาพเฉพาะไฟล์นามสกุล .png เท่านั้น' });
        }
        if (/Missing product image/.test(error.message)) {
            return res.status(400).json({ success: false, message: 'กรุณาอัปโหลดรูปภาพปกแว่นตา (ช่องที่ 1)' });
        }
        if (/Invalid|Unsupported|Image is empty|Image content|WebP/i.test(error.message) && !/3D model/i.test(error.message)) {
            return res.status(400).json({ success: false, message: 'รูปสินค้าไม่ถูกต้องหรือมีขนาดเกิน 5 MB' });
        }
        if (/Invalid 3D model/.test(error.message)) {
            return res.status(400).json({ success: false, message: 'โมเดล 3D ไม่ถูกต้องหรือมีขนาดเกิน 50 MB' });
        }
        sendServerError(res, error, 'Add product failed');
    }
});

// 5. Products: Delete (Admin Only — Soft-deletes when referenced by order_items to protect order history)
app.delete('/api/products/:id', requireAdmin, requireCsrf, async (req, res) => {
    const productId = integerInRange(req.params.id, 1, Number.MAX_SAFE_INTEGER);
    if (!productId) return res.status(400).json({ success: false, message: 'หมายเลขสินค้าไม่ถูกต้อง' });
    try {
        const [orderRefs] = await dbPool.query('SELECT id FROM order_items WHERE product_id = ? LIMIT 1', [productId]);
        if (orderRefs.length > 0) {
            await dbPool.query('UPDATE products SET is_active = 0, stock = 0 WHERE id = ?', [productId]);
            invalidateStoreCache('products');
            return res.json({ success: true, softDeleted: true, message: 'ซ่อนสินค้าออกจากหน้าร้านเรียบร้อยแล้ว (เก็บประวัติคำสั่งซื้อเดิมไว้)' });
        }

        const [rows] = await dbPool.query('SELECT image_url, model_3d_url, gallery_images FROM products WHERE id = ?', [productId]);
        if (rows.length > 0) {
            const p = rows[0];
            const toDelete = new Set();
            if (p.image_url && p.image_url.startsWith('/uploads/')) toDelete.add(p.image_url);
            if (p.model_3d_url && p.model_3d_url.startsWith('/uploads/')) toDelete.add(p.model_3d_url);
            if (p.gallery_images) {
                try {
                    const gal = JSON.parse(p.gallery_images);
                    if (Array.isArray(gal)) {
                        gal.forEach(img => {
                            if (typeof img === 'string' && img.startsWith('/uploads/')) toDelete.add(img);
                        });
                    }
                } catch (_) {}
            }
            for (const f of toDelete) {
                await deleteFileFromDb(f);
                try {
                    const localPath = path.join(__dirname, 'public', f);
                    if (fs.existsSync(localPath)) fs.unlinkSync(localPath);
                } catch (_) {}
            }
        }
        await dbPool.query('DELETE FROM products WHERE id = ?', [productId]);
        invalidateStoreCache('products');
        res.json({ success: true, softDeleted: false, message: 'ลบสินค้าสำเร็จ' });
    } catch (error) {
        sendServerError(res, error, 'Delete product failed');
    }
});

// 5.1 Products: Update / Edit Product (Admin Only — Safe connection release & full field support)
app.put('/api/products/:id', requireAdmin, requireCsrf, async (req, res) => {
    const productId = integerInRange(req.params.id, 1, Number.MAX_SAFE_INTEGER);
    if (!productId) return res.status(400).json({ success: false, message: 'หมายเลขสินค้าไม่ถูกต้อง' });

    const name = req.body.name !== undefined ? cleanText(req.body.name, 255) : undefined;
    const brand = req.body.brand !== undefined ? cleanText(req.body.brand, 255) : undefined;
    const category = req.body.category !== undefined ? (['Optical', 'Sunglasses'].includes(req.body.category) ? req.body.category : null) : undefined;
    const frameShape = req.body.frame_shape !== undefined ? (['Round', 'Square', 'Aviator', 'Oval', 'CatEye'].includes(req.body.frame_shape) ? req.body.frame_shape : null) : undefined;
    const stock = req.body.stock !== undefined ? integerInRange(req.body.stock, 0, 1000000) : undefined;
    const price = req.body.price !== undefined ? numberInRange(req.body.price, 0, 1000000) : undefined;
    const scale = req.body.scale_x !== undefined && req.body.scale_x !== '' ? numberInRange(req.body.scale_x, 0.1, 5.0) : undefined;
    const offsetY = req.body.offset_y !== undefined && req.body.offset_y !== '' ? numberInRange(req.body.offset_y, -2.0, 2.0) : undefined;
    const lensWidth = req.body.lens_width_mm !== undefined && req.body.lens_width_mm !== '' ? integerInRange(req.body.lens_width_mm, 35, 75) : undefined;
    const bridgeMm = req.body.bridge_mm !== undefined && req.body.bridge_mm !== '' ? integerInRange(req.body.bridge_mm, 12, 30) : undefined;
    const templeMm = req.body.temple_mm !== undefined && req.body.temple_mm !== '' ? integerInRange(req.body.temple_mm, 120, 165) : undefined;
    const weightG = req.body.weight_g !== undefined && req.body.weight_g !== '' ? numberInRange(req.body.weight_g, 5, 100) : undefined;
    const material = req.body.material !== undefined ? cleanText(req.body.material, 100) : undefined;
    const fitSize = req.body.fit_size !== undefined ? (['Narrow', 'Medium', 'Wide'].includes(req.body.fit_size) ? req.body.fit_size : null) : undefined;
    const model3d = req.body.model_3d;

    const providedValues = [name, brand, category, frameShape, stock, price, scale, offsetY, lensWidth, bridgeMm, templeMm, weightG, material, fitSize];
    if (providedValues.every(v => v === undefined) && !model3d) {
        return res.status(400).json({ success: false, message: 'กรุณาระบุข้อมูลที่ต้องการแก้ไข' });
    }
    if (providedValues.some(v => v === null)) {
        return res.status(400).json({ success: false, message: 'ข้อมูลสินค้าที่แก้ไขไม่อยู่ในช่วงที่ถูกต้อง' });
    }

    let conn = null;
    let oldModelToDelete = null;
    try {
        conn = await dbPool.getConnection();
        await conn.beginTransaction();
        const [existing] = await conn.query('SELECT id, model_3d_url FROM products WHERE id = ? FOR UPDATE', [productId]);
        if (!existing.length) {
            await conn.rollback();
            return res.status(404).json({ success: false, message: 'ไม่พบสินค้าในระบบ' });
        }

        const updates = [];
        const values = [];

        if (name !== undefined) { updates.push('name = ?'); values.push(name); }
        if (brand !== undefined) { updates.push('brand = ?'); values.push(brand); }
        if (category !== undefined) { updates.push('category = ?'); values.push(category); }
        if (frameShape !== undefined) { updates.push('frame_shape = ?'); values.push(frameShape); }
        if (stock !== undefined) { updates.push('stock = ?'); values.push(stock); }
        if (price !== undefined) { updates.push('price = ?'); values.push(price); }
        if (scale !== undefined) { updates.push('scale_x = ?', 'scale_y = ?', 'scale_z = ?'); values.push(scale, scale, scale); }
        if (offsetY !== undefined) { updates.push('offset_y = ?'); values.push(offsetY); }
        if (lensWidth !== undefined) { updates.push('lens_width_mm = ?'); values.push(lensWidth); }
        if (bridgeMm !== undefined) { updates.push('bridge_mm = ?'); values.push(bridgeMm); }
        if (templeMm !== undefined) { updates.push('temple_mm = ?'); values.push(templeMm); }
        if (weightG !== undefined) { updates.push('weight_g = ?'); values.push(weightG); }
        if (material !== undefined) { updates.push('material = ?'); values.push(material); }
        if (fitSize !== undefined) { updates.push('fit_size = ?'); values.push(fitSize); }

        if (model3d) {
            try {
                const finalModelUrl = await savePublicModelData(model3d, `model_${productId}`, conn);
                updates.push('model_3d_url = ?');
                values.push(finalModelUrl);
                if (existing[0].model_3d_url && existing[0].model_3d_url.startsWith('/uploads/')) {
                    oldModelToDelete = existing[0].model_3d_url;
                }
            } catch (modelErr) {
                await conn.rollback();
                return res.status(400).json({ success: false, message: `Invalid 3D model: ${modelErr.message}` });
            }
        }

        if (updates.length > 0) {
            values.push(productId);
            await conn.query(`UPDATE products SET ${updates.join(', ')} WHERE id = ?`, values);
        }

        await conn.commit();
        invalidateStoreCache('products');
        if (oldModelToDelete) {
            deleteFileFromDb(oldModelToDelete).catch(() => {});
            try {
                const localPath = path.join(__dirname, 'public', oldModelToDelete);
                if (fs.existsSync(localPath)) fs.unlinkSync(localPath);
            } catch (_) {}
        }
        res.json({ success: true, message: 'อัปเดตข้อมูลสินค้าสำเร็จ' });
    } catch (error) {
        if (conn) {
            try { await conn.rollback(); } catch (_) {}
        }
        sendServerError(res, error, 'Update product failed');
    } finally {
        if (conn) conn.release();
    }
});

// 6. Prescriptions: Get latest for a user
app.get('/api/prescriptions/:userId', requireAuth, async (req, res) => {
    const requestedUserId = integerInRange(req.params.userId, 1, Number.MAX_SAFE_INTEGER);
    if (!requestedUserId || (req.user.role !== 'admin' && requestedUserId !== req.user.id)) {
        return res.status(403).json({ success: false, message: 'ไม่มีสิทธิ์ดูข้อมูลนี้' });
    }
    try {
        const [rows] = await dbPool.query(
            'SELECT * FROM prescriptions WHERE user_id = ? ORDER BY recorded_at DESC LIMIT 1',
            [requestedUserId]
        );
        if (rows.length === 0) {
            return res.json({ success: true, prescription: null });
        }
        res.json({ success: true, prescription: rows[0] });
    } catch (error) {
        sendServerError(res, error, 'Read prescription failed');
    }
});

// 7. Prescriptions: Save
app.post('/api/prescriptions', requireAuth, requireCsrf, async (req, res) => {
    const values = {
        sphere_left: numberInRange(req.body.sphere_left, -30, 30),
        sphere_right: numberInRange(req.body.sphere_right, -30, 30),
        cylinder_left: numberInRange(req.body.cylinder_left, -10, 10),
        cylinder_right: numberInRange(req.body.cylinder_right, -10, 10),
        axis_left: integerInRange(req.body.axis_left, 0, 180),
        axis_right: integerInRange(req.body.axis_right, 0, 180),
        pd: numberInRange(req.body.pd, 40, 90)
    };
    if (Object.values(values).some(value => value === null)) {
        return res.status(400).json({ success: false, message: 'ค่าสายตาไม่ถูกต้อง' });
    }
    try {
        await dbPool.query(
            `INSERT INTO prescriptions (user_id, sphere_left, sphere_right, cylinder_left, cylinder_right, axis_left, axis_right, pd)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [req.user.id, values.sphere_left, values.sphere_right, values.cylinder_left, values.cylinder_right, values.axis_left, values.axis_right, values.pd]
        );
        res.json({ success: true, message: 'บันทึกค่าสายตาสำเร็จ' });
    } catch (error) {
        sendServerError(res, error, 'Save prescription failed');
    }
});

function parsePrescriptionPayload(raw) {
    if (!raw || typeof raw !== 'object' || Object.keys(raw).length === 0) return null;
    const parsed = {
        sphere_left: numberInRange(raw.sphere_left ?? 0, -30, 30),
        sphere_right: numberInRange(raw.sphere_right ?? 0, -30, 30),
        cylinder_left: numberInRange(raw.cylinder_left ?? 0, -10, 10),
        cylinder_right: numberInRange(raw.cylinder_right ?? 0, -10, 10),
        axis_left: integerInRange(raw.axis_left ?? 0, 0, 180),
        axis_right: integerInRange(raw.axis_right ?? 0, 0, 180),
        pd: numberInRange(raw.pd ?? 60, 40, 90)
    };
    if (Object.values(parsed).some(v => v === null)) return false;
    return parsed;
}

function computeCouponDiscount(coupon, subtotal) {
    if (!coupon || !coupon.is_active) return { valid: false, message: 'โค้ดส่วนลดนี้ไม่สามารถใช้งานได้' };
    if (coupon.expires_at && new Date(coupon.expires_at) < new Date()) {
        return { valid: false, message: 'โค้ดส่วนลดนี้หมดอายุแล้ว' };
    }
    if (coupon.max_uses !== null && Number(coupon.used_count) >= Number(coupon.max_uses)) {
        return { valid: false, message: 'โค้ดส่วนลดนี้ถูกใช้ครบสิทธิ์แล้ว' };
    }
    const minOrder = Number(coupon.min_order_amount) || 0;
    if (subtotal < minOrder) {
        return { valid: false, message: `ยอดสั่งซื้อขั้นต่ำสำหรับโค้ดนี้คือ ฿${minOrder.toLocaleString()}` };
    }
    let discount = 0;
    if (coupon.discount_type === 'percent') {
        discount = subtotal * (Number(coupon.discount_value) / 100);
    } else {
        discount = Number(coupon.discount_value);
    }
    discount = Number(Math.min(subtotal, Math.max(0, discount)).toFixed(2));
    return { valid: true, discount };
}

// 7.4 Coupons: Public list of active claimable promo codes
app.get('/api/coupons', async (_req, res) => {
    try {
        let coupons = getCachedValue('coupons:public');
        if (!coupons) {
            const [rows] = await dbPool.query(`
                SELECT id, code, discount_type, discount_value, min_order_amount, max_uses, used_count, expires_at
                FROM coupons
                WHERE is_active = 1
                  AND (expires_at IS NULL OR expires_at > NOW())
                  AND (max_uses IS NULL OR used_count < max_uses)
                ORDER BY discount_value DESC, id ASC
            `);
            coupons = setCachedValue('coupons:public', rows, 60000);
        }
        res.json({ success: true, coupons });
    } catch (error) {
        sendServerError(res, error, 'List public coupons failed');
    }
});

// 7.5 Coupons: Validate promo code
app.post('/api/coupons/validate', requireTrustedOrigin, async (req, res) => {
    const code = cleanText(req.body.code, 50)?.toUpperCase();
    const subtotal = numberInRange(req.body.subtotal, 0, 10000000);
    if (!code || subtotal === null) {
        return res.status(400).json({ success: false, message: 'กรุณากรอกโค้ดส่วนลดและยอดสินค้าให้ถูกต้อง' });
    }
    try {
        const [rows] = await dbPool.query('SELECT * FROM coupons WHERE UPPER(code) = ? LIMIT 1', [code]);
        if (!rows.length) {
            return res.status(404).json({ success: false, message: 'ไม่พบโค้ดส่วนลดนี้ในระบบ' });
        }
        const coupon = rows[0];
        const check = computeCouponDiscount(coupon, subtotal);
        if (!check.valid) {
            return res.status(400).json({ success: false, message: check.message });
        }
        res.json({
            success: true,
            coupon: {
                code: coupon.code,
                discount_type: coupon.discount_type,
                discount_value: Number(coupon.discount_value),
                min_order_amount: Number(coupon.min_order_amount)
            },
            discount_amount: check.discount,
            final_total: Number((subtotal - check.discount).toFixed(2)),
            message: `ใช้โค้ด ${coupon.code} ลด ฿${check.discount.toLocaleString()} สำเร็จ`
        });
    } catch (error) {
        sendServerError(res, error, 'Validate coupon failed');
    }
});

// 7.6 Admin Coupons CRUD
app.get('/api/admin/coupons', requireAdmin, async (_req, res) => {
    try {
        const [coupons] = await dbPool.query('SELECT * FROM coupons ORDER BY created_at DESC');
        res.json({ success: true, coupons });
    } catch (error) {
        sendServerError(res, error, 'List coupons failed');
    }
});

app.post('/api/admin/coupons', requireAdmin, requireCsrf, async (req, res) => {
    const code = cleanText(req.body.code, 50)?.toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    const discountType = ['percent', 'fixed'].includes(req.body.discount_type) ? req.body.discount_type : null;
    const discountValue = numberInRange(req.body.discount_value, 1, discountType === 'percent' ? 95 : 100000);
    const minOrder = numberInRange(req.body.min_order_amount ?? 0, 0, 1000000);
    const maxUses = req.body.max_uses === '' || req.body.max_uses == null ? null : integerInRange(req.body.max_uses, 1, 1000000);
    const expiresAt = req.body.expires_at ? new Date(req.body.expires_at) : null;
    if (!code || code.length < 3 || !discountType || discountValue === null || minOrder === null || (req.body.max_uses !== '' && req.body.max_uses != null && maxUses === null) || (expiresAt && Number.isNaN(expiresAt.getTime()))) {
        return res.status(400).json({ success: false, message: 'ข้อมูลคูปองไม่ถูกต้อง' });
    }
    try {
        await dbPool.query(
            'INSERT INTO coupons (code, discount_type, discount_value, min_order_amount, max_uses, expires_at, is_active) VALUES (?, ?, ?, ?, ?, ?, 1)',
            [code, discountType, discountValue, minOrder, maxUses, expiresAt]
        );
        invalidateStoreCache('coupons');
        res.json({ success: true, message: `สร้างโค้ดส่วนลด ${code} สำเร็จ` });
    } catch (error) {
        if (error.code === 'ER_DUP_ENTRY') {
            return res.status(409).json({ success: false, message: 'โค้ดส่วนลดนี้มีอยู่ในระบบแล้ว' });
        }
        sendServerError(res, error, 'Create coupon failed');
    }
});

app.put('/api/admin/coupons/:id', requireAdmin, requireCsrf, async (req, res) => {
    const couponId = integerInRange(req.params.id, 1, Number.MAX_SAFE_INTEGER);
    if (!couponId) return res.status(400).json({ success: false, message: 'รหัสคูปองไม่ถูกต้อง' });
    const isActive = req.body.is_active ? 1 : 0;
    try {
        await dbPool.query('UPDATE coupons SET is_active = ? WHERE id = ?', [isActive, couponId]);
        invalidateStoreCache('coupons');
        res.json({ success: true, message: isActive ? 'เปิดใช้งานคูปองแล้ว' : 'ปิดใช้งานคูปองแล้ว' });
    } catch (error) {
        sendServerError(res, error, 'Toggle coupon failed');
    }
});

app.delete('/api/admin/coupons/:id', requireAdmin, requireCsrf, async (req, res) => {
    const couponId = integerInRange(req.params.id, 1, Number.MAX_SAFE_INTEGER);
    if (!couponId) return res.status(400).json({ success: false, message: 'รหัสคูปองไม่ถูกต้อง' });
    try {
        await dbPool.query('DELETE FROM coupons WHERE id = ?', [couponId]);
        invalidateStoreCache('coupons');
        res.json({ success: true, message: 'ลบคูปองสำเร็จ' });
    } catch (error) {
        sendServerError(res, error, 'Delete coupon failed');
    }
});

// 8. Orders: Place a new order (supports per-item lens_index, per-item prescription, promo coupons, deadlock-safe stock checks)
app.post('/api/orders', requireAuth, requireCsrf, async (req, res) => {
    const rawItems = Array.isArray(req.body.items) ? req.body.items : [];
    const shippingName = cleanText(req.body.shipping_name, 255);
    const shippingPhone = cleanText(req.body.shipping_phone, 30);
    const shippingAddress = cleanText(req.body.shipping_address, 2000);
    const paymentMethod = ['COD', 'BankTransfer', 'QRCode', 'CreditCard'].includes(req.body.payment_method)
        ? req.body.payment_method
        : null;
    const rawCouponCode = req.body.coupon_code ? cleanText(String(req.body.coupon_code), 50)?.toUpperCase() : null;
    if (!shippingName || !shippingPhone || !shippingAddress || !paymentMethod || rawItems.length < 1 || rawItems.length > 20) {
        return res.status(400).json({ success: false, message: 'ข้อมูลคำสั่งซื้อไม่ถูกต้อง' });
    }

    const orderLevelPrescription = parsePrescriptionPayload(req.body.prescription);
    if (orderLevelPrescription === false) {
        return res.status(400).json({ success: false, message: 'ค่าสายตาไม่ถูกต้อง' });
    }

    const items = [];
    for (const item of rawItems) {
        const productId = integerInRange(item.product_id, 1, Number.MAX_SAFE_INTEGER);
        const lensId = integerInRange(item.lens_id, 1, Number.MAX_SAFE_INTEGER);
        const quantity = integerInRange(item.quantity, 1, 20);
        const lensIndexCode = item.lens_index && LENS_INDEX_OPTIONS[String(item.lens_index)] ? String(item.lens_index) : '1.56';
        const itemPrescription = parsePrescriptionPayload(item.prescription);
        if (!productId || !lensId || !quantity || itemPrescription === false) {
            return res.status(400).json({ success: false, message: 'รายการสินค้าหรือค่าสายตาไม่ถูกต้อง' });
        }
        items.push({
            productId,
            lensId,
            quantity,
            lensIndex: lensIndexCode,
            prescription: itemPrescription || orderLevelPrescription || null
        });
    }

    const groupedItems = new Map();
    for (const item of items) {
        const rxKey = item.prescription ? JSON.stringify(item.prescription) : '';
        const key = `${item.productId}:${item.lensId}:${item.lensIndex}:${rxKey}`;
        const existing = groupedItems.get(key);
        if (existing) {
            existing.quantity += item.quantity;
            if (existing.quantity > 20) return res.status(400).json({ success: false, message: 'จำนวนสินค้าต่อรายการมากเกินไป' });
        } else {
            groupedItems.set(key, { ...item });
        }
    }

    const requiresSlip = paymentMethod === 'BankTransfer' || paymentMethod === 'QRCode';
    let slipImage = null;
    if (requiresSlip) {
        try {
            slipImage = decodeImageDataUrl(req.body.slip_image_base64, 5 * 1024 * 1024);
        } catch (_) {
            return res.status(400).json({ success: false, message: 'กรุณาแนบสลิป PNG, JPEG หรือ WebP ขนาดไม่เกิน 5 MB' });
        }
    }

    let conn = null;
    let slipDiskPath = null;
    try {
        conn = await dbPool.getConnection();
        await conn.beginTransaction();

        // Lock products in ascending productId order to prevent deadlocks and validate aggregated quantity per product
        const qtyByProduct = new Map();
        for (const item of groupedItems.values()) {
            qtyByProduct.set(item.productId, (qtyByProduct.get(item.productId) || 0) + item.quantity);
        }
        const sortedProductIds = [...qtyByProduct.keys()].sort((a, b) => a - b);
        const productMap = new Map();
        for (const pid of sortedProductIds) {
            const [productRows] = await conn.query('SELECT id, price, stock, category, is_active FROM products WHERE id = ? FOR UPDATE', [pid]);
            if (!productRows.length || productRows[0].is_active === 0) {
                throw Object.assign(new Error('ไม่พบสินค้าบางรายการหรือสินค้าถูกปิดการขายแล้ว'), { status: 400 });
            }
            if (productRows[0].stock < qtyByProduct.get(pid)) {
                throw Object.assign(new Error('สินค้าในสต็อกไม่เพียงพอ'), { status: 409 });
            }
            productMap.set(pid, productRows[0]);
        }

        const pricedItems = [];
        let subtotalAmount = 0;
        let latestPrescriptionToSave = orderLevelPrescription || null;

        for (const item of groupedItems.values()) {
            const productRow = productMap.get(item.productId);
            const [lensRows] = await conn.query('SELECT id, price_addon FROM lenses WHERE id = ?', [item.lensId]);
            if (!lensRows.length) throw Object.assign(new Error('ไม่พบชนิดเลนส์ที่เลือก'), { status: 400 });
            const indexInfo = productRow.category === 'Sunglasses'
                ? LENS_INDEX_OPTIONS['1.56']
                : (LENS_INDEX_OPTIONS[item.lensIndex] || LENS_INDEX_OPTIONS['1.56']);
            const unitPrice = Number(productRow.price) + Number(lensRows[0].price_addon) + Number(indexInfo.addon);
            subtotalAmount += unitPrice * item.quantity;
            if (!latestPrescriptionToSave && item.prescription) {
                latestPrescriptionToSave = item.prescription;
            }
            pricedItems.push({
                ...item,
                lensIndex: indexInfo.code,
                lensIndexAddon: indexInfo.addon,
                unitPrice
            });
        }
        subtotalAmount = Number(subtotalAmount.toFixed(2));

        // Optional promo coupon (validated & consumed atomically inside transaction)
        let appliedCouponCode = null;
        let discountAmount = 0;
        if (rawCouponCode) {
            const [couponRows] = await conn.query('SELECT * FROM coupons WHERE UPPER(code) = ? FOR UPDATE', [rawCouponCode]);
            if (!couponRows.length) {
                throw Object.assign(new Error('ไม่พบโค้ดส่วนลดนี้ในระบบ'), { status: 400 });
            }
            const coupon = couponRows[0];
            const check = computeCouponDiscount(coupon, subtotalAmount);
            if (!check.valid) {
                throw Object.assign(new Error(check.message), { status: 400 });
            }
            appliedCouponCode = coupon.code;
            discountAmount = check.discount;
            await conn.query('UPDATE coupons SET used_count = used_count + 1 WHERE id = ?', [coupon.id]);
        }

        const totalAmount = Number(Math.max(0, subtotalAmount - discountAmount).toFixed(2));

        if (latestPrescriptionToSave) {
            await conn.query(
                `INSERT INTO prescriptions (user_id, sphere_left, sphere_right, cylinder_left, cylinder_right, axis_left, axis_right, pd)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                [req.user.id, latestPrescriptionToSave.sphere_left, latestPrescriptionToSave.sphere_right, latestPrescriptionToSave.cylinder_left, latestPrescriptionToSave.cylinder_right, latestPrescriptionToSave.axis_left, latestPrescriptionToSave.axis_right, latestPrescriptionToSave.pd]
            );
        }

        const initialStatus = paymentMethod === 'COD' ? 'pending' : 'payment_review';
        const [orderResult] = await conn.query(
            `INSERT INTO orders (user_id, total_amount, coupon_code, discount_amount, status, shipping_name, shipping_phone, shipping_address, payment_method)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [req.user.id, totalAmount, appliedCouponCode, discountAmount, initialStatus, shippingName, shippingPhone, shippingAddress, paymentMethod]
        );
        const orderId = orderResult.insertId;

        if (slipImage) {
            const slipFileName = `slip_${orderId}_${randomToken(16)}.${slipImage.extension}`;
            try {
                fs.mkdirSync(SLIP_STORAGE_DIR, { recursive: true });
                slipDiskPath = path.join(SLIP_STORAGE_DIR, slipFileName);
                fs.writeFileSync(slipDiskPath, slipImage.buffer, { flag: 'wx' });
            } catch (_) {
                slipDiskPath = null;
            }
            const slipMime = slipImage.extension === 'png' ? 'image/png' : (slipImage.extension === 'jpg' || slipImage.extension === 'jpeg' ? 'image/jpeg' : 'image/webp');
            await saveFileToDb(`/slips/${slipFileName}`, slipMime, slipImage.buffer, conn);
            await conn.query('UPDATE orders SET slip_image = ? WHERE id = ?', [slipFileName, orderId]);
        }

        for (const item of pricedItems) {
            await conn.query(
                'INSERT INTO order_items (order_id, product_id, quantity, unit_price, lens_id, lens_index, lens_index_addon, prescription_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
                [orderId, item.productId, item.quantity, item.unitPrice, item.lensId, item.lensIndex, item.lensIndexAddon, item.prescription ? JSON.stringify(item.prescription) : null]
            );
            const [stockResult] = await conn.query(
                'UPDATE products SET stock = stock - ? WHERE id = ? AND stock >= ?',
                [item.quantity, item.productId, item.quantity]
            );
            if (stockResult.affectedRows !== 1) throw Object.assign(new Error('สินค้าในสต็อกไม่เพียงพอ'), { status: 409 });
        }

        await conn.commit();
        invalidateStoreCache('products', 'coupons');
        res.json({
            success: true,
            orderId,
            subtotal_amount: subtotalAmount,
            discount_amount: discountAmount,
            coupon_code: appliedCouponCode,
            total_amount: totalAmount,
            status: initialStatus,
            message: 'สั่งซื้อสินค้าสำเร็จ'
        });
    } catch (error) {
        if (conn) await conn.rollback();
        if (slipDiskPath) fs.promises.unlink(slipDiskPath).catch(() => {});
        if (error.status) return res.status(error.status).json({ success: false, message: error.message });
        return sendServerError(res, error, 'Create order failed');
    } finally {
        if (conn) conn.release();
    }
});

// 8.1 Orders: Customer self-cancel for pending orders (restores stock transactionally)
app.post('/api/orders/:id/cancel', requireAuth, requireCsrf, async (req, res) => {
    const orderId = integerInRange(req.params.id, 1, Number.MAX_SAFE_INTEGER);
    if (!orderId) return res.status(400).json({ success: false, message: 'รหัสคำสั่งซื้อไม่ถูกต้อง' });
    let conn = null;
    try {
        conn = await dbPool.getConnection();
        await conn.beginTransaction();
        const [orders] = await conn.query('SELECT user_id, status FROM orders WHERE id = ? FOR UPDATE', [orderId]);
        if (!orders.length) {
            await conn.rollback();
            return res.status(404).json({ success: false, message: 'ไม่พบคำสั่งซื้อ' });
        }
        if (orders[0].user_id !== req.user.id && req.user.role !== 'admin') {
            await conn.rollback();
            return res.status(403).json({ success: false, message: 'ไม่มีสิทธิ์ยกเลิกคำสั่งซื้อนี้' });
        }
        if (orders[0].status !== 'pending') {
            await conn.rollback();
            return res.status(409).json({ success: false, message: 'สามารถยกเลิกเองได้เฉพาะคำสั่งซื้อที่อยู่ในสถานะรอดำเนินการ (pending) เท่านั้น' });
        }
        const [items] = await conn.query('SELECT product_id, quantity FROM order_items WHERE order_id = ?', [orderId]);
        for (const item of items) {
            await conn.query('UPDATE products SET stock = stock + ? WHERE id = ?', [item.quantity, item.product_id]);
        }
        await conn.query("UPDATE orders SET status = 'cancelled' WHERE id = ?", [orderId]);
        await conn.commit();
        invalidateStoreCache('products');
        res.json({ success: true, message: 'ยกเลิกคำสั่งซื้อและคืนสต็อกเรียบร้อยแล้ว' });
    } catch (error) {
        if (conn) await conn.rollback();
        sendServerError(res, error, 'Customer cancel order failed');
    } finally {
        if (conn) conn.release();
    }
});

// 9. Admin: Get all orders (includes prescription & frame dimensions for Optical Lab Job Ticket)
app.get('/api/admin/orders', requireAdmin, async (req, res) => {
    try {
        const query = `
            SELECT o.id as order_id, o.user_id, o.total_amount, o.coupon_code, o.discount_amount, o.status, o.created_at, u.name as customer_name, u.email as customer_email,
                   oi.id as order_item_id, oi.quantity, oi.unit_price, oi.lens_index, oi.lens_index_addon, oi.prescription_json,
                   p.name as product_name, p.brand as product_brand, p.image_url as product_image, p.lens_width_mm, p.bridge_mm, p.temple_mm,
                   l.lens_type,
                   o.shipping_name, o.shipping_phone, o.shipping_address, o.payment_method, o.slip_image, o.tracking_number,
                   (SELECT CONCAT(
                       '{"sphere_left":', pr.sphere_left, ',"sphere_right":', pr.sphere_right,
                       ',"cylinder_left":', pr.cylinder_left, ',"cylinder_right":', pr.cylinder_right,
                       ',"axis_left":', pr.axis_left, ',"axis_right":', pr.axis_right,
                       ',"pd":', pr.pd, '}'
                   ) FROM prescriptions pr WHERE pr.user_id = o.user_id ORDER BY pr.recorded_at DESC LIMIT 1) AS fallback_prescription_json
            FROM orders o
            JOIN users u ON o.user_id = u.id
            JOIN order_items oi ON o.id = oi.order_id
            JOIN products p ON oi.product_id = p.id
            JOIN lenses l ON oi.lens_id = l.id
            ORDER BY o.created_at DESC
        `;
        const [orders] = await dbPool.query(query);
        res.json({
            success: true,
            orders: orders.map(order => {
                let rx = null;
                try {
                    const raw = order.prescription_json || order.fallback_prescription_json;
                    if (raw) rx = JSON.parse(raw);
                } catch (_) {}
                return {
                    ...order,
                    prescription: rx,
                    slip_image: order.slip_image ? `/api/orders/${order.order_id}/slip` : null
                };
            })
        });
    } catch (error) {
        sendServerError(res, error, 'List admin orders failed');
    }
});

// 10. Admin: Update order status
app.put('/api/admin/orders/:id', requireAdmin, requireCsrf, async (req, res) => {
    const orderId = integerInRange(req.params.id, 1, Number.MAX_SAFE_INTEGER);
    const status = ['pending', 'payment_review', 'paid', 'shipped', 'completed', 'cancelled'].includes(req.body.status)
        ? req.body.status
        : null;
    const trackingNumber = req.body.tracking_number == null ? null : cleanText(req.body.tracking_number, 100);
    if (!orderId || !status || (status === 'shipped' && !trackingNumber)) {
        return res.status(400).json({ success: false, message: 'สถานะหรือเลขพัสดุไม่ถูกต้อง' });
    }
    const transitions = {
        pending: ['paid', 'cancelled'],
        payment_review: ['paid', 'cancelled'],
        paid: ['shipped', 'cancelled'],
        shipped: ['completed'],
        completed: [],
        cancelled: []
    };
    let conn = null;
    try {
        conn = await dbPool.getConnection();
        await conn.beginTransaction();
        const [orders] = await conn.query('SELECT status FROM orders WHERE id = ? FOR UPDATE', [orderId]);
        if (!orders.length) {
            await conn.rollback();
            return res.status(404).json({ success: false, message: 'ไม่พบคำสั่งซื้อ' });
        }
        const currentStatus = orders[0].status;
        if (!transitions[currentStatus]?.includes(status)) {
            await conn.rollback();
            return res.status(409).json({ success: false, message: `ไม่สามารถเปลี่ยนสถานะจาก ${currentStatus} เป็น ${status}` });
        }
        if (status === 'cancelled') {
            const [items] = await conn.query('SELECT product_id, quantity FROM order_items WHERE order_id = ?', [orderId]);
            for (const item of items) {
                await conn.query('UPDATE products SET stock = stock + ? WHERE id = ?', [item.quantity, item.product_id]);
            }
        }
        await conn.query(
            'UPDATE orders SET status = ?, tracking_number = COALESCE(?, tracking_number) WHERE id = ?',
            [status, trackingNumber, orderId]
        );
        await conn.commit();
        invalidateStoreCache('products');
        res.json({ success: true, message: 'อัปเดตสถานะออเดอร์สำเร็จ' });
    } catch (error) {
        if (conn) await conn.rollback();
        sendServerError(res, error, 'Update order status failed');
    } finally {
        if (conn) conn.release();
    }
});

// 10.1 Admin: Delete order
app.delete('/api/admin/orders/:id', requireAdmin, requireCsrf, async (req, res) => {
    const orderId = integerInRange(req.params.id, 1, Number.MAX_SAFE_INTEGER);
    if (!orderId) {
        return res.status(400).json({ success: false, message: 'รหัสคำสั่งซื้อไม่ถูกต้อง' });
    }
    let conn = null;
    try {
        conn = await dbPool.getConnection();
        await conn.beginTransaction();

        const [orders] = await conn.query('SELECT status, slip_image FROM orders WHERE id = ? FOR UPDATE', [orderId]);
        if (!orders.length) {
            await conn.rollback();
            return res.status(404).json({ success: false, message: 'ไม่พบคำสั่งซื้อ' });
        }

        const currentStatus = orders[0].status;
        const slipImage = orders[0].slip_image;

        // Restore reserved stock ONLY for unshipped active orders (not shipped/completed/cancelled)
        if (['pending', 'payment_review', 'paid'].includes(currentStatus)) {
            const [items] = await conn.query('SELECT product_id, quantity FROM order_items WHERE order_id = ?', [orderId]);
            for (const item of items) {
                await conn.query('UPDATE products SET stock = stock + ? WHERE id = ?', [item.quantity, item.product_id]);
            }
        }

        // Delete order items first (resilient cascade) and then the order
        await conn.query('DELETE FROM order_items WHERE order_id = ?', [orderId]);
        await conn.query('DELETE FROM orders WHERE id = ?', [orderId]);

        await conn.commit();
        invalidateStoreCache('products');

        if (slipImage) {
            const safeName = path.basename(slipImage);
            const slipPath = path.join(SLIP_STORAGE_DIR, safeName);
            fs.promises.unlink(slipPath).catch(() => {});
            await deleteFileFromDb(`/slips/${safeName}`);
            await deleteFileFromDb(`/uploads/slips/${safeName}`);
        }

        res.json({ success: true, message: 'ลบรายการสั่งซื้อเรียบร้อยแล้ว' });
    } catch (error) {
        if (conn) await conn.rollback();
        sendServerError(res, error, 'Delete order failed');
    } finally {
        if (conn) conn.release();
    }
});

// 10.5 Analytics: Track real Virtual Try-On events
app.post('/api/analytics/vto-event', vtoRateLimit, async (req, res) => {
    const productId = req.body.product_id ? integerInRange(req.body.product_id, 1, Number.MAX_SAFE_INTEGER) : null;
    const frameShape = req.body.frame_shape ? cleanText(String(req.body.frame_shape), 100) : null;
    const mode = ['3d', '2d', 'photo', 'face_ai', 'pd_measure'].includes(req.body.mode) ? req.body.mode : '3d';
    const faceShape = req.body.face_shape ? cleanText(String(req.body.face_shape), 50) : null;
    try {
        await dbPool.query(
            'INSERT INTO vto_events (product_id, frame_shape, mode, face_shape) VALUES (?, ?, ?, ?)',
            [productId, frameShape, mode, faceShape]
        );
        res.json({ success: true });
    } catch (error) {
        sendServerError(res, error, 'Track VTO event failed');
    }
});

// 11. Admin: Analytics (Real sales trend, real VTO stats, fixed cancelled filter, low stock alerts)
app.get('/api/admin/analytics', requireAdmin, async (req, res) => {
    try {
        const [userCount] = await dbPool.query('SELECT COUNT(*) as count FROM users WHERE role = "customer"');
        const [productStats] = await dbPool.query(`
            SELECT COUNT(*) as total_models,
                   COALESCE(SUM(stock), 0) as total_stock
            FROM products
            WHERE is_active = 1
        `);
        const [lowStockProducts] = await dbPool.query(`
            SELECT id, name, brand, stock
            FROM products
            WHERE is_active = 1 AND stock <= 5
            ORDER BY stock ASC, id ASC
            LIMIT 10
        `);
        const [orderStats] = await dbPool.query(`
            SELECT COUNT(*) as total_orders,
                   COALESCE(SUM(CASE WHEN status IN ('paid', 'shipped', 'completed') THEN 1 ELSE 0 END), 0) as completed_orders,
                   COALESCE(SUM(CASE WHEN status IN ('pending', 'payment_review') THEN 1 ELSE 0 END), 0) as pending_orders,
                   COALESCE(SUM(CASE WHEN status IN ('paid', 'shipped', 'completed') THEN total_amount ELSE 0 END), 0) as sales
            FROM orders
        `);

        // 1. Top 5 Best-Selling Products (excluding cancelled orders properly)
        const [topProducts] = await dbPool.query(`
            SELECT p.id, p.name, p.brand,
                   CAST(COALESCE(SUM(CASE WHEN o.status IS NOT NULL AND o.status != 'cancelled' THEN oi.quantity ELSE 0 END), 0) AS UNSIGNED) AS total_sold
            FROM products p
            LEFT JOIN order_items oi ON p.id = oi.product_id
            LEFT JOIN orders o ON oi.order_id = o.id
            WHERE p.is_active = 1
            GROUP BY p.id, p.name, p.brand
            ORDER BY total_sold DESC, p.id ASC
            LIMIT 5
        `);

        // 2. Popular Lens Types (excluding cancelled orders properly)
        const [popularLenses] = await dbPool.query(`
            SELECT l.id, l.lens_type,
                   CAST(COALESCE(SUM(CASE WHEN o.status IS NOT NULL AND o.status != 'cancelled' THEN oi.quantity ELSE 0 END), 0) AS UNSIGNED) AS count
            FROM lenses l
            LEFT JOIN order_items oi ON l.id = oi.lens_id
            LEFT JOIN orders o ON oi.order_id = o.id
            GROUP BY l.id, l.lens_type
            ORDER BY count DESC, l.id ASC
        `);

        // 3. Real 7-day Revenue Trend
        const [dailySalesRows] = await dbPool.query(`
            SELECT DATE(created_at) AS sale_date,
                   COALESCE(SUM(total_amount), 0) AS sales,
                   COUNT(*) AS orders_count
            FROM orders
            WHERE status IN ('paid', 'shipped', 'completed')
              AND created_at >= DATE_SUB(CURDATE(), INTERVAL 6 DAY)
            GROUP BY DATE(created_at)
            ORDER BY sale_date ASC
        `);
        const salesByDate = new Map();
        for (const r of dailySalesRows) {
            const key = r.sale_date instanceof Date ? r.sale_date.toISOString().slice(0, 10) : String(r.sale_date).slice(0, 10);
            salesByDate.set(key, Number(r.sales || 0));
        }
        const salesTrend = [];
        const dayNames = ['อา.', 'จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.'];
        for (let offset = 6; offset >= 0; offset--) {
            const d = new Date();
            d.setHours(0, 0, 0, 0);
            d.setDate(d.getDate() - offset);
            const iso = d.toISOString().slice(0, 10);
            const label = `${dayNames[d.getDay()]} ${d.getDate()}/${d.getMonth() + 1}`;
            salesTrend.push({
                date: label,
                isoDate: iso,
                sales: Number((salesByDate.get(iso) || 0).toFixed(2))
            });
        }

        // 4. Real Virtual Try-On Stats from vto_events
        const [vtoRows] = await dbPool.query(`
            SELECT COALESCE(frame_shape, 'อื่นๆ') AS shape, COUNT(*) AS count
            FROM vto_events
            WHERE frame_shape IS NOT NULL AND frame_shape != ''
            GROUP BY frame_shape
            ORDER BY count DESC
            LIMIT 6
        `);
        const [vtoTotalRow] = await dbPool.query('SELECT COUNT(*) AS total FROM vto_events');

        const totalOrders = Number(orderStats[0].total_orders) || 0;
        const completedOrders = Number(orderStats[0].completed_orders) || 0;
        const totalStock = Number(productStats[0].total_stock) || 0;
        const totalModels = Number(productStats[0].total_models) || 0;

        res.json({
            success: true,
            metrics: {
                totalCustomers: Number(userCount[0].count) || 0,
                totalProducts: totalModels,
                totalStock: totalStock,
                totalOrders: totalOrders,
                completedOrders: completedOrders,
                pendingOrders: Number(orderStats[0].pending_orders) || 0,
                totalSales: parseFloat(orderStats[0].sales || 0),
                conversionRate: totalOrders > 0 ? ((completedOrders / totalOrders) * 100).toFixed(1) : '0.0',
                totalVtoSessions: Number(vtoTotalRow[0]?.total || 0),
                lowStockProducts: lowStockProducts || [],
                salesTrend,
                topProducts: topProducts || [],
                popularLenses: popularLenses || [],
                popularTryOn: vtoRows.map(r => ({ shape: r.shape, count: Number(r.count) }))
            }
        });
    } catch (error) {
        sendServerError(res, error, 'Read analytics failed');
    }
});

function escapeSqlValue(val) {
    if (val === null || val === undefined) return 'NULL';
    if (val instanceof Date) return `'${val.toISOString().slice(0, 19).replace('T', ' ')}'`;
    if (Buffer.isBuffer(val)) return `X'${val.toString('hex')}'`;
    if (typeof val === 'number' || typeof val === 'boolean') return String(val);
    const escaped = String(val)
        .replace(/\\/g, '\\\\')
        .replace(/'/g, "\\'")
        .replace(/\r/g, '\\r')
        .replace(/\n/g, '\\n')
        .replace(/\0/g, '\\0');
    return `'${escaped}'`;
}

// 12. Admin: DB Backup endpoint (Safe escaping & excludes password_hash)
app.get('/api/admin/backup', requireAdmin, async (req, res) => {
    try {
        let sqlDump = `-- Backup generated for Baan Waenta on ${new Date().toISOString()}\n`;
        sqlDump += `SET FOREIGN_KEY_CHECKS=0;\n`;
        sqlDump += `CREATE DATABASE IF NOT EXISTS \`${DB_CONFIG.database}\`;\nUSE \`${DB_CONFIG.database}\`;\n\n`;

        const tables = ['users', 'products', 'prescriptions', 'lenses', 'coupons', 'orders', 'order_items', 'reviews', 'vto_events'];

        for (const table of tables) {
            const [struct] = await dbPool.query(`SHOW CREATE TABLE \`${table}\``);
            sqlDump += `DROP TABLE IF EXISTS \`${table}\`;\n`;
            sqlDump += struct[0]['Create Table'] + ';\n\n';

            const selectSql = table === 'users'
                ? 'SELECT id, name, username, email, role, created_at FROM `users`'
                : `SELECT * FROM \`${table}\``;
            const [rows] = await dbPool.query(selectSql);
            if (rows.length > 0) {
                const columns = Object.keys(rows[0]).map(c => `\`${c}\``).join(', ');
                sqlDump += `INSERT INTO \`${table}\` (${columns}) VALUES \n`;
                const insertVals = rows.map(row => `(${Object.values(row).map(escapeSqlValue).join(', ')})`);
                sqlDump += insertVals.join(',\n') + ';\n\n';
            }
        }
        sqlDump += `SET FOREIGN_KEY_CHECKS=1;\n`;

        res.setHeader('Content-disposition', 'attachment; filename=backup_baan_waenta.sql');
        res.setHeader('Content-type', 'text/plain; charset=utf-8');
        res.end(sqlDump);
    } catch (error) {
        sendServerError(res, error, 'Create database backup failed');
    }
});

// 13. Orders: Get orders for a specific user (Customer History)
app.get('/api/orders/user/:userId', requireAuth, async (req, res) => {
    const userId = integerInRange(req.params.userId, 1, Number.MAX_SAFE_INTEGER);
    if (!userId || (req.user.role !== 'admin' && userId !== req.user.id)) {
        return res.status(403).json({ success: false, message: 'ไม่มีสิทธิ์ดูข้อมูลนี้' });
    }
    try {
        const query = `
            SELECT o.id as order_id, o.total_amount, o.coupon_code, o.discount_amount, o.status, o.created_at,
                   oi.quantity, oi.unit_price, oi.lens_index, oi.lens_index_addon, oi.prescription_json,
                   p.id as product_id, p.name as product_name, p.image_url as product_image, l.lens_type,
                   o.shipping_name, o.shipping_phone, o.shipping_address, o.payment_method, o.slip_image, o.tracking_number
            FROM orders o
            JOIN order_items oi ON o.id = oi.order_id
            JOIN products p ON oi.product_id = p.id
            JOIN lenses l ON oi.lens_id = l.id
            WHERE o.user_id = ?
            ORDER BY o.created_at DESC
        `;
        const [orders] = await dbPool.query(query, [userId]);
        res.json({
            success: true,
            orders: orders.map(order => {
                let rx = null;
                try { if (order.prescription_json) rx = JSON.parse(order.prescription_json); } catch (_) {}
                return {
                    ...order,
                    prescription: rx,
                    slip_image: order.slip_image ? `/api/orders/${order.order_id}/slip` : null
                };
            })
        });
    } catch (error) {
        sendServerError(res, error, 'List customer orders failed');
    }
});

app.get('/api/orders/:id/slip', requireAuth, async (req, res) => {
    const orderId = integerInRange(req.params.id, 1, Number.MAX_SAFE_INTEGER);
    if (!orderId) return res.status(400).json({ success: false, message: 'หมายเลขคำสั่งซื้อไม่ถูกต้อง' });
    try {
        const [orders] = await dbPool.query('SELECT user_id, slip_image FROM orders WHERE id = ?', [orderId]);
        if (!orders.length || !orders[0].slip_image) return res.status(404).end();
        if (req.user.role !== 'admin' && orders[0].user_id !== req.user.id) return res.status(403).end();

        const storedName = orders[0].slip_image;
        const legacy = storedName.startsWith('/uploads/slips/');
        const safeName = path.basename(storedName);
        const filePath = legacy
            ? path.join(__dirname, 'public', 'uploads', 'slips', safeName)
            : path.join(SLIP_STORAGE_DIR, safeName);

        let dbFile = null;
        if (!fs.existsSync(filePath)) {
            dbFile = await getFileFromDb(`/slips/${safeName}`) || await getFileFromDb(`/uploads/slips/${safeName}`);
            if (!dbFile) return res.status(404).end();
            try {
                fs.mkdirSync(path.dirname(filePath), { recursive: true });
                fs.writeFileSync(filePath, dbFile.buffer);
            } catch (_) {}
        }
        res.setHeader('Cache-Control', 'private, no-store');

        // If accessed directly from browser navigation (text/html) and not raw image request, render with close button
        if (req.headers.accept && req.headers.accept.includes('text/html') && req.query.raw !== '1') {
            return res.send(`<!DOCTYPE html>
<html lang="th">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>สลิปหลักฐานการโอนเงิน #${orderId}</title>
    <style>
        * { box-sizing: border-box; }
        body { margin: 0; padding: 0; background: #0f172a; color: #f8fafc; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; min-height: 100vh; display: flex; flex-direction: column; }
        .topbar { background: #1e293b; border-bottom: 1px solid #334155; padding: 12px 20px; display: flex; justify-content: space-between; align-items: center; position: sticky; top: 0; z-index: 100; box-shadow: 0 2px 8px rgba(0,0,0,0.3); }
        .topbar-title { font-size: 1rem; font-weight: 700; color: #f1f5f9; display: flex; align-items: center; gap: 8px; }
        .close-btn { background: #e53e3e; color: #fff; border: none; padding: 8px 18px; border-radius: 20px; font-size: 0.9rem; font-weight: 700; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; box-shadow: 0 2px 6px rgba(229,62,62,0.4); }
        .close-btn:hover { background: #c53030; }
        .container { flex: 1; display: flex; align-items: center; justify-content: center; padding: 20px; }
        .slip-img { max-width: 100%; max-height: 82vh; border-radius: 12px; box-shadow: 0 8px 30px rgba(0,0,0,0.6); object-fit: contain; }
    </style>
</head>
<body>
    <div class="topbar">
        <span class="topbar-title">📄 สลิปหลักฐานการโอนเงิน (คำสั่งซื้อ #${orderId})</span>
        <button type="button" class="close-btn" onclick="if (window.opener) { window.close(); } else if (history.length > 1) { history.back(); } else { window.location.href='/'; }">✕ ปิดหน้านี้</button>
    </div>
    <div class="container">
        <img class="slip-img" src="/api/orders/${orderId}/slip?raw=1" alt="สลิปหลักฐานการโอนเงิน">
    </div>
</body>
</html>`);
        }

        // Stream directly from DB buffer when disk cache is unavailable (e.g. Render restarts)
        if (dbFile) {
            res.setHeader('Content-Type', dbFile.mimeType || 'image/png');
            return res.send(dbFile.buffer);
        }
        res.sendFile(filePath);
    } catch (error) {
        sendServerError(res, error, 'Read payment slip failed');
    }
});

// 14. Admin: Save client-side generated product image
app.post('/api/admin/save-generated-image', requireAdmin, requireCsrf, async (req, res) => {
    const { filename, image_base64 } = req.body;
    try {
        const safeBaseName = cleanText(filename, 100);
        if (!safeBaseName || path.basename(safeBaseName) !== safeBaseName || !image_base64) {
            return res.status(400).json({ success: false, message: 'ชื่อไฟล์หรือข้อมูลรูปไม่ถูกต้อง' });
        }
        const image = decodeImageDataUrl(image_base64, 5 * 1024 * 1024);
        const outputName = `${path.parse(safeBaseName).name}.${image.extension}`;
        try {
            const dirPath = path.join(__dirname, 'public', 'assets', 'products');
            fs.mkdirSync(dirPath, { recursive: true });
            fs.writeFileSync(path.join(dirPath, outputName), image.buffer);
        } catch (_) {}
        const mimeType = image.extension === 'png' ? 'image/png' : (image.extension === 'jpg' ? 'image/jpeg' : 'image/webp');
        await saveFileToDb(`/assets/products/${outputName}`, mimeType, image.buffer);
        res.json({ success: true, filename: outputName, message: `Successfully saved ${outputName}` });
    } catch (error) {
        if (/image|format|large|WebP/i.test(error.message)) {
            return res.status(400).json({ success: false, message: 'รูปภาพไม่ถูกต้องหรือมีขนาดเกิน 5 MB' });
        }
        sendServerError(res, error, 'Save generated product image failed');
    }
});

const LIGHTWEIGHT_REVIEWS_SELECT = `
    SELECT id, user_id, product_id, user_name, rating, comment, product_name, verified_purchase, created_at,
           CASE
               WHEN avatar_url IS NULL OR avatar_url = '' THEN NULL
               WHEN avatar_url LIKE 'data:%' AND user_id IS NOT NULL THEN CONCAT('/api/users/', user_id, '/avatar?v=', LENGTH(avatar_url))
               WHEN avatar_url LIKE 'data:%' THEN CONCAT('/api/reviews/', id, '/avatar?v=', LENGTH(avatar_url))
               ELSE avatar_url
           END AS avatar_url
    FROM reviews
`;

// 15. Reviews API: Get reviews (all or filtered by product_id / product_name)
app.get('/api/reviews', async (req, res) => {
    try {
        const productId = req.query.product_id ? integerInRange(req.query.product_id, 1, Number.MAX_SAFE_INTEGER) : null;
        const cacheKey = productId ? `reviews:product:${productId}` : 'reviews:all';
        const cached = getCachedValue(cacheKey);
        if (cached) return res.json({ success: true, reviews: cached });

        if (productId) {
            const [prodRows] = await dbPool.query('SELECT name FROM products WHERE id = ? LIMIT 1', [productId]);
            const prodName = prodRows.length ? prodRows[0].name : '';
            const [reviews] = await dbPool.query(
                `${LIGHTWEIGHT_REVIEWS_SELECT} WHERE product_id = ? OR (product_id IS NULL AND product_name = ?) ORDER BY created_at DESC`,
                [productId, prodName]
            );
            setCachedValue(cacheKey, reviews, 60000);
            return res.json({ success: true, reviews });
        }
        const [reviews] = await dbPool.query(`${LIGHTWEIGHT_REVIEWS_SELECT} ORDER BY created_at DESC LIMIT 100`);
        setCachedValue(cacheKey, reviews, 60000);
        res.json({ success: true, reviews });
    } catch (error) {
        sendServerError(res, error, 'List reviews failed');
    }
});

// 16. Reviews API: Post a new review (auto-verifies Verified Purchase badge)
app.post('/api/reviews', requireAuth, requireCsrf, async (req, res) => {
    const rating = integerInRange(req.body.rating, 1, 5);
    const comment = cleanText(req.body.comment, 2000);
    let productId = req.body.product_id ? integerInRange(req.body.product_id, 1, Number.MAX_SAFE_INTEGER) : null;
    let productName = cleanText(req.body.product_name || 'แว่นตาทั่วไป', 255);
    try {
        if (!rating || !comment || !productName) {
            return res.status(400).json({ success: false, message: 'ข้อมูลรีวิวไม่ถูกต้อง' });
        }
        if (!productId && productName !== 'แว่นตาทั่วไป') {
            const [pMatch] = await dbPool.query('SELECT id FROM products WHERE name = ? LIMIT 1', [productName]);
            if (pMatch.length) productId = pMatch[0].id;
        } else if (productId) {
            const [pMatch] = await dbPool.query('SELECT name FROM products WHERE id = ? LIMIT 1', [productId]);
            if (pMatch.length) productName = pMatch[0].name;
        }
        let verifiedPurchase = 0;
        if (productId) {
            const [bought] = await dbPool.query(
                `SELECT oi.id FROM order_items oi
                 JOIN orders o ON o.id = oi.order_id
                 WHERE o.user_id = ? AND oi.product_id = ? AND o.status != 'cancelled'
                 LIMIT 1`,
                [req.user.id, productId]
            );
            if (bought.length > 0) verifiedPurchase = 1;
        }
        await dbPool.query(
            'INSERT INTO reviews (user_id, product_id, user_name, rating, comment, product_name, avatar_url, verified_purchase) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
            [req.user.id, productId, `คุณ ${req.user.name}`, rating, comment, productName, req.user.avatar_url || null, verifiedPurchase]
        );
        invalidateStoreCache('reviews', 'products');
        res.json({ success: true, verified_purchase: verifiedPurchase === 1, message: 'บันทึกรีวิวสำเร็จ' });
    } catch (error) {
        sendServerError(res, error, 'Create review failed');
    }
});

// 17. Reviews API: Delete a review (Admin action)
app.delete('/api/reviews/:id', requireAdmin, requireCsrf, async (req, res) => {
    const reviewId = integerInRange(req.params.id, 1, Number.MAX_SAFE_INTEGER);
    if (!reviewId) return res.status(400).json({ success: false, message: 'หมายเลขรีวิวไม่ถูกต้อง' });
    try {
        await dbPool.query('DELETE FROM reviews WHERE id = ?', [reviewId]);
        invalidateStoreCache('reviews', 'products', 'avatars');
        res.json({ success: true, message: 'ลบรีวิวสำเร็จ' });
    } catch (error) {
        sendServerError(res, error, 'Delete review failed');
    }
});

app.use('/api', (_req, res) => {
    res.status(404).json({ success: false, message: 'ไม่พบ API ที่เรียก' });
});

app.use((error, _req, res, _next) => {
    sendServerError(res, error, 'Unhandled request error');
});

async function prewarmStoreCache() {
    if (IS_TEST_RUNNER || !isDbInitialized) return;
    const t0 = Date.now();
    // Warm up public catalog sequentially in pairs matching connectionLimit=2 so the first visitor gets <5ms RAM responses
    await Promise.all([
        queryProductsCatalog(false),
        dbPool.query('SELECT * FROM lenses ORDER BY id ASC').then(([rows]) => setCachedValue('lenses:all', rows, 300000))
    ]);
    await Promise.all([
        dbPool.query(`
            SELECT id, code, discount_type, discount_value, min_order_amount, max_uses, used_count, expires_at
            FROM coupons
            WHERE is_active = 1
              AND (expires_at IS NULL OR expires_at > NOW())
              AND (max_uses IS NULL OR used_count < max_uses)
            ORDER BY discount_value DESC, id ASC
        `).then(([rows]) => setCachedValue('coupons:public', rows, 60000)),
        dbPool.query(`${LIGHTWEIGHT_REVIEWS_SELECT} ORDER BY created_at DESC LIMIT 100`).then(([rows]) => setCachedValue('reviews:all', rows, 60000))
    ]);
    console.log(`Storefront RAM cache pre-warmed in ${Date.now() - t0}ms`);
}

// Start HTTP server immediately (non-blocking port bind for instant Render readiness & static HTML serving)
// while database connection & fast-boot schema verification run in parallel.
const initialization = process.env.SKIP_DB_INIT === '1' ? Promise.resolve() : initDB();
if (require.main === module) {
    app.listen(PORT, () => {
        console.log(`Server is listening immediately at http://localhost:${PORT}`);
    });
    initialization.then(() => {
        if (isDbInitialized) {
            prewarmStoreCache().catch(err => console.warn('Cache pre-warm warning:', err.message));
        }
    });
}

module.exports = app;
module.exports.initialization = initialization;
module.exports._test = { requireAuth, requireAdmin, requireCsrf, requireTrustedOrigin, publicUser, dbPool, sendResetOtpEmail, getEmailTransporter, invalidateStoreCache };

// Graceful shutdown for Serverless environments (e.g. Vercel)
// This ensures that when Vercel tears down the instance (especially on new deployments),
// the database connections are properly closed and not left sleeping,
// preventing "User has exceeded max_user_connections" errors.
function gracefulShutdown(signal) {
    console.log(`Received ${signal}, closing database connections...`);
    if (dbPool) {
        dbPool.end().then(() => {
            console.log('Database pool closed gracefully.');
            process.exit(0);
        }).catch(err => {
            console.error('Error closing database pool:', err);
            process.exit(1);
        });
    } else {
        process.exit(0);
    }
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
