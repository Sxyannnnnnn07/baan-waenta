-- Create Database for Baan Waenta
CREATE DATABASE IF NOT EXISTS baan_waenta CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE baan_waenta;

-- 1. Users Table (Customer & Admin)
CREATE TABLE IF NOT EXISTS users (
    id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    username VARCHAR(255) NULL UNIQUE,
    email VARCHAR(255) NOT NULL UNIQUE,
    password_hash VARCHAR(255) NOT NULL,
    avatar_url LONGTEXT NULL,
    google_sub VARCHAR(255) NULL UNIQUE,
    role VARCHAR(50) DEFAULT 'customer',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

-- 2. Products Table (Glasses frames + 3D AR calibration + Optical dimensions)
CREATE TABLE IF NOT EXISTS products (
    id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    brand VARCHAR(255) NOT NULL,
    category VARCHAR(100) NOT NULL, -- 'Optical' or 'Sunglasses'
    frame_shape VARCHAR(100) NOT NULL, -- 'Round', 'Square', 'Aviator', 'Oval', 'CatEye'
    image_url LONGTEXT NOT NULL,
    tryon_image_url LONGTEXT NOT NULL,
    model_3d_url VARCHAR(255) NULL,
    scale_x DECIMAL(10,4) DEFAULT 1.0000,
    scale_y DECIMAL(10,4) DEFAULT 1.0000,
    scale_z DECIMAL(10,4) DEFAULT 1.0000,
    offset_y DECIMAL(10,4) DEFAULT 0.0000,
    lens_width_mm INT NOT NULL DEFAULT 50,
    bridge_mm INT NOT NULL DEFAULT 20,
    temple_mm INT NOT NULL DEFAULT 145,
    weight_g DECIMAL(5,1) NOT NULL DEFAULT 22.0,
    material VARCHAR(100) NOT NULL DEFAULT 'Acetate / Metal',
    fit_size VARCHAR(30) NOT NULL DEFAULT 'Medium',
    price DECIMAL(10,2) NOT NULL,
    stock INT NOT NULL,
    is_active TINYINT NOT NULL DEFAULT 1,
    gallery_images LONGTEXT NULL
) ENGINE=InnoDB;

-- 3. Prescriptions Table (User lens details)
CREATE TABLE IF NOT EXISTS prescriptions (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    sphere_left DECIMAL(5,2) DEFAULT 0.00,
    sphere_right DECIMAL(5,2) DEFAULT 0.00,
    cylinder_left DECIMAL(5,2) DEFAULT 0.00,
    cylinder_right DECIMAL(5,2) DEFAULT 0.00,
    axis_left INT DEFAULT 0,
    axis_right INT DEFAULT 0,
    pd DECIMAL(5,2) DEFAULT 60.00, -- Pupillary Distance in mm
    recorded_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_prescriptions_user_recorded (user_id, recorded_at),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- 4. Lenses Table (Lens upgrades)
CREATE TABLE IF NOT EXISTS lenses (
    id INT AUTO_INCREMENT PRIMARY KEY,
    lens_type VARCHAR(100) NOT NULL,
    price_addon DECIMAL(10,2) NOT NULL
) ENGINE=InnoDB;

-- 5. Coupons Table (Promo Codes)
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
) ENGINE=InnoDB;

-- 6. Orders Table
CREATE TABLE IF NOT EXISTS orders (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    total_amount DECIMAL(10,2) NOT NULL,
    coupon_code VARCHAR(50) NULL,
    discount_amount DECIMAL(10,2) NOT NULL DEFAULT 0.00,
    status VARCHAR(50) DEFAULT 'pending', -- pending, payment_review, paid, shipped, completed, cancelled
    shipping_name VARCHAR(255) NULL,
    shipping_phone VARCHAR(50) NULL,
    shipping_address TEXT NULL,
    payment_method VARCHAR(100) DEFAULT 'COD',
    slip_image VARCHAR(255) NULL,
    tracking_number VARCHAR(100) NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_orders_user_created (user_id, created_at),
    INDEX idx_orders_status (status),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- 7. Order Items Table (supports lens index & per-item prescription snapshot)
CREATE TABLE IF NOT EXISTS order_items (
    id INT AUTO_INCREMENT PRIMARY KEY,
    order_id INT NOT NULL,
    product_id INT NOT NULL,
    quantity INT NOT NULL,
    unit_price DECIMAL(10,2) NOT NULL,
    lens_id INT NOT NULL,
    lens_index VARCHAR(10) NOT NULL DEFAULT '1.56',
    lens_index_addon DECIMAL(10,2) NOT NULL DEFAULT 0.00,
    prescription_json LONGTEXT NULL,
    FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
    FOREIGN KEY (lens_id) REFERENCES lenses(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- 8. Reviews Table
CREATE TABLE IF NOT EXISTS reviews (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NULL,
    product_id INT NULL,
    user_name VARCHAR(255) NOT NULL,
    rating INT NOT NULL,
    comment TEXT NOT NULL,
    product_name VARCHAR(255) DEFAULT 'แว่นตาทั่วไป',
    avatar_url LONGTEXT NULL,
    verified_purchase TINYINT NOT NULL DEFAULT 0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_reviews_product_created (product_id, created_at),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- 9. Server-side Browser Sessions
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
) ENGINE=InnoDB;

-- 10. Persistent Uploaded Files (Images, 3D Models, Slips)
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
) ENGINE=InnoDB;

-- 11. Password Resets Table (Email OTP)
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
) ENGINE=InnoDB;

-- 12. Virtual Try-On Analytics Events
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
) ENGINE=InnoDB;

-- ==========================================
-- Insert Seed Data
-- ==========================================
INSERT INTO lenses (id, lens_type, price_addon) VALUES
(1, 'เลนส์ธรรมดา (Normal Lens)', 0.00),
(2, 'เลนส์กรองแสงสีฟ้า (Blue Block)', 500.00),
(3, 'เลนส์ปรับแสงออโต้ตามแดด (Photochromic)', 1000.00)
ON DUPLICATE KEY UPDATE lens_type=VALUES(lens_type), price_addon=VALUES(price_addon);

INSERT INTO coupons (code, discount_type, discount_value, min_order_amount, max_uses, is_active) VALUES
('WELCOME10', 'percent', 10.00, 500.00, 500, 1),
('WAENTA200', 'fixed', 200.00, 1500.00, 200, 1)
ON DUPLICATE KEY UPDATE discount_value=VALUES(discount_value);
