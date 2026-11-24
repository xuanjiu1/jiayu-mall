/**
 * MySQL 8.0+ 建表语句
 *
 * 与 SQLite 版本的方言差异（换库时要重点看这几处）：
 *   1. INTEGER PRIMARY KEY AUTOINCREMENT → INT PRIMARY KEY AUTO_INCREMENT
 *   2. REAL（金额）→ DECIMAL(10,2)      —— 金额不要用 FLOAT/DOUBLE，会有累加误差
 *   3. TEXT 时间戳 → VARCHAR(32)        —— 仍存 ISO 8601 字符串，保证与前端零改动
 *   4. 部分索引（WHERE ... IS NOT NULL）→ 普通唯一索引
 *      MySQL 不支持部分索引，但唯一索引允许多个 NULL，效果等价
 *   5. TEXT 存 JSON → LONGTEXT          —— 便于后续建 JSON 列与函数索引
 *
 * 注意：MySQL 的 MAX/MIN 是聚合函数，标量比较要用 GREATEST/LEAST。
 *      这一点在 repo 的 SQL 里已经改过（原 SQLite 版本的 MAX(0, x)）。
 */

const TABLES = [
  `CREATE TABLE IF NOT EXISTS users (
    id INT PRIMARY KEY AUTO_INCREMENT,
    phone VARCHAR(20) NOT NULL,
    password VARCHAR(128) NOT NULL,
    nickname VARCHAR(64) NOT NULL,
    /* 内置 emoji（🙂🐱…）或上传后的头像路径（/uploads/avatars/user-xxx.jpg），故留 255 */
    avatar VARCHAR(255) DEFAULT NULL,
    role VARCHAR(16) NOT NULL DEFAULT 'consumer',
    /* active / banned：平台端封禁后无法登录，已登录的 token 也会被拒 */
    status VARCHAR(16) NOT NULL DEFAULT 'active',
    created_at VARCHAR(32) NOT NULL,
    UNIQUE KEY uk_users_phone (phone)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,

  `CREATE TABLE IF NOT EXISTS merchants (
    id INT PRIMARY KEY AUTO_INCREMENT,
    user_id INT NOT NULL,
    name VARCHAR(64) NOT NULL,
    intro VARCHAR(255) DEFAULT NULL,
    /* 存 emoji（1~4 字符）或上传后的图片路径（/uploads/shops/xxx.jpg），故留 255 */
    logo VARCHAR(255) DEFAULT NULL,
    contact VARCHAR(64) DEFAULT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'pending',
    reject_reason VARCHAR(255) DEFAULT NULL,
    created_at VARCHAR(32) NOT NULL,
    reviewed_at VARCHAR(32) DEFAULT NULL,
    UNIQUE KEY uk_merchants_user (user_id),
    KEY idx_merchants_status (status)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,

  `CREATE TABLE IF NOT EXISTS addresses (
    id INT PRIMARY KEY AUTO_INCREMENT,
    user_id INT NOT NULL,
    name VARCHAR(64) NOT NULL,
    phone VARCHAR(20) NOT NULL,
    region VARCHAR(128) NOT NULL,
    detail VARCHAR(255) NOT NULL,
    is_default TINYINT NOT NULL DEFAULT 0,
    KEY idx_addresses_user (user_id),
    CONSTRAINT fk_addresses_user FOREIGN KEY (user_id) REFERENCES users(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,

  `CREATE TABLE IF NOT EXISTS categories (
    id INT PRIMARY KEY,
    name VARCHAR(64) NOT NULL,
    icon VARCHAR(16) DEFAULT NULL,
    hue INT DEFAULT NULL,
    subs LONGTEXT DEFAULT NULL,
    sort INT DEFAULT 0
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,

  `CREATE TABLE IF NOT EXISTS products (
    id INT PRIMARY KEY AUTO_INCREMENT,
    title VARCHAR(255) NOT NULL,
    subtitle VARCHAR(255) DEFAULT NULL,
    category_id INT NOT NULL,
    price DECIMAL(10,2) NOT NULL,
    original_price DECIMAL(10,2) DEFAULT NULL,
    sales INT DEFAULT 0,
    rating DECIMAL(3,1) DEFAULT 5.0,
    rating_count INT DEFAULT 0,
    stock INT DEFAULT 0,
    shop VARCHAR(64) DEFAULT NULL,
    merchant_id INT DEFAULT NULL,
    tags LONGTEXT DEFAULT NULL,
    specs LONGTEXT DEFAULT NULL,
    params LONGTEXT DEFAULT NULL,
    images LONGTEXT DEFAULT NULL,
    emoji VARCHAR(16) DEFAULT NULL,
    hue INT DEFAULT NULL,
    seckill_price DECIMAL(10,2) DEFAULT NULL,
    seckill_stock INT DEFAULT NULL,
    seckill_sold INT DEFAULT NULL,
    status TINYINT DEFAULT 1,
    created_at VARCHAR(32) NOT NULL,
    KEY idx_products_cat (category_id),
    KEY idx_products_status (status),
    KEY idx_products_merchant (merchant_id),
    CONSTRAINT fk_products_cat FOREIGN KEY (category_id) REFERENCES categories(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,

  `CREATE TABLE IF NOT EXISTS product_skus (
    id INT PRIMARY KEY AUTO_INCREMENT,
    product_id INT NOT NULL,
    spec VARCHAR(255) NOT NULL,
    attrs LONGTEXT NOT NULL,
    price DECIMAL(10,2) NOT NULL,
    stock INT NOT NULL DEFAULT 0,
    sku_code VARCHAR(32) DEFAULT NULL,
    UNIQUE KEY uk_skus_product_spec (product_id, spec),
    CONSTRAINT fk_skus_product FOREIGN KEY (product_id) REFERENCES products(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,

  `CREATE TABLE IF NOT EXISTS cart_items (
    id INT PRIMARY KEY AUTO_INCREMENT,
    user_id INT NOT NULL,
    product_id INT NOT NULL,
    sku_id INT DEFAULT NULL,
    spec VARCHAR(255) NOT NULL DEFAULT '',
    qty INT NOT NULL DEFAULT 1,
    checked TINYINT NOT NULL DEFAULT 1,
    created_at VARCHAR(32) NOT NULL,
    UNIQUE KEY uk_cart_user_product_spec (user_id, product_id, spec),
    KEY idx_cart_user (user_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,

  `CREATE TABLE IF NOT EXISTS orders (
    id INT PRIMARY KEY AUTO_INCREMENT,
    order_no VARCHAR(32) NOT NULL,
    user_id INT NOT NULL,
    goods_amount DECIMAL(10,2) NOT NULL,
    freight DECIMAL(10,2) NOT NULL DEFAULT 0,
    discount DECIMAL(10,2) NOT NULL DEFAULT 0,
    pay_amount DECIMAL(10,2) NOT NULL,
    status VARCHAR(24) NOT NULL DEFAULT 'pending',
    address_json LONGTEXT NOT NULL,
    remark VARCHAR(255) DEFAULT NULL,
    client_token VARCHAR(64) DEFAULT NULL,
    expire_at VARCHAR(32) DEFAULT NULL,
    created_at VARCHAR(32) NOT NULL,
    paid_at VARCHAR(32) DEFAULT NULL,
    shipped_at VARCHAR(32) DEFAULT NULL,
    finished_at VARCHAR(32) DEFAULT NULL,
    cancel_reason VARCHAR(255) DEFAULT NULL,
    user_coupon_id INT DEFAULT NULL,
    coupon_discount DECIMAL(10,2) NOT NULL DEFAULT 0,
    status_before_refund VARCHAR(24) DEFAULT NULL,
    refunded_at VARCHAR(32) DEFAULT NULL,
    refunded_amount DECIMAL(10,2) NOT NULL DEFAULT 0,
    carrier VARCHAR(32) DEFAULT NULL,
    tracking_no VARCHAR(64) DEFAULT NULL,
    UNIQUE KEY uk_orders_no (order_no),
    -- 幂等的关键：同一用户同一 clientToken 只能有一单
    -- MySQL 唯一索引允许多个 NULL，所以未传 token 的订单不会互相冲突
    UNIQUE KEY uk_orders_token (user_id, client_token),
    KEY idx_orders_user (user_id),
    KEY idx_orders_status (status),
    KEY idx_orders_pending (status, expire_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,

  `CREATE TABLE IF NOT EXISTS order_items (
    id INT PRIMARY KEY AUTO_INCREMENT,
    order_id INT NOT NULL,
    product_id INT NOT NULL,
    sku_id INT DEFAULT NULL,
    title VARCHAR(255) NOT NULL,
    image VARCHAR(255) DEFAULT NULL,
    price DECIMAL(10,2) NOT NULL,
    qty INT NOT NULL,
    spec VARCHAR(255) DEFAULT NULL,
    is_seckill TINYINT NOT NULL DEFAULT 0,
    reviewed TINYINT NOT NULL DEFAULT 0,
    refunded_qty INT NOT NULL DEFAULT 0,
    merchant_id INT DEFAULT NULL,
    KEY idx_order_items_order (order_id),
    KEY idx_order_items_sku (sku_id),
    KEY idx_order_items_merchant (merchant_id),
    CONSTRAINT fk_order_items_order FOREIGN KEY (order_id) REFERENCES orders(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,

  `CREATE TABLE IF NOT EXISTS reviews (
    id INT PRIMARY KEY AUTO_INCREMENT,
    product_id INT NOT NULL,
    user_id INT DEFAULT NULL,
    order_id INT DEFAULT NULL,
    user_nickname VARCHAR(64) NOT NULL,
    rating INT NOT NULL,
    content VARCHAR(1000) NOT NULL,
    spec VARCHAR(255) DEFAULT NULL,
    images TEXT,                       -- 买家晒图（JSON 数组），空数组/空值表示纯文字评价
    merchant_reply VARCHAR(500) DEFAULT NULL,   -- 商家的公开回复
    replied_at VARCHAR(32) DEFAULT NULL,
    created_at VARCHAR(32) NOT NULL,
    KEY idx_reviews_product (product_id),
    -- 每单每商品只能评价一次（order_id 为 NULL 的历史数据不受约束）
    UNIQUE KEY uk_reviews_once (order_id, product_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,

  `CREATE TABLE IF NOT EXISTS freight_templates (
    id INT PRIMARY KEY AUTO_INCREMENT,
    merchant_id INT NOT NULL,
    name VARCHAR(32) NOT NULL,
    base_fee DECIMAL(10,2) NOT NULL DEFAULT 0,     -- 首件/首重费用
    extra_fee DECIMAL(10,2) NOT NULL DEFAULT 0,    -- 续件/续重费用
    free_over DECIMAL(10,2) DEFAULT NULL,          -- 满多少免运费，NULL 表示不免
    regions VARCHAR(255) DEFAULT NULL,             -- 适用地区，逗号分隔；NULL/空表示全国
    is_default TINYINT NOT NULL DEFAULT 0,
    created_at VARCHAR(32) NOT NULL,
    KEY idx_freight_merchant (merchant_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,

  `CREATE TABLE IF NOT EXISTS settlements (
    id INT PRIMARY KEY AUTO_INCREMENT,
    merchant_id INT NOT NULL,
    period VARCHAR(7) NOT NULL,                    -- 2026-11
    gross DECIMAL(10,2) NOT NULL DEFAULT 0,        -- 成交额
    refund DECIMAL(10,2) NOT NULL DEFAULT 0,       -- 退款
    commission DECIMAL(10,2) NOT NULL DEFAULT 0,   -- 平台佣金
    net DECIMAL(10,2) NOT NULL DEFAULT 0,          -- 应结
    status VARCHAR(16) NOT NULL DEFAULT 'pending', -- pending / settled / paid
    settled_at VARCHAR(32) DEFAULT NULL,
    created_at VARCHAR(32) NOT NULL,
    UNIQUE KEY uk_settlement_period (merchant_id, period)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,

  `CREATE TABLE IF NOT EXISTS audit_logs (
    id INT PRIMARY KEY AUTO_INCREMENT,
    actor_id INT DEFAULT NULL,
    actor_name VARCHAR(64) DEFAULT NULL,
    actor_role VARCHAR(16) DEFAULT NULL,
    action VARCHAR(32) NOT NULL,                   -- product.price / order.ship / user.ban
    action_text VARCHAR(64) DEFAULT NULL,
    target_type VARCHAR(24) DEFAULT NULL,
    target_id INT DEFAULT NULL,
    detail VARCHAR(500) DEFAULT NULL,
    ip VARCHAR(64) DEFAULT NULL,
    created_at VARCHAR(32) NOT NULL,
    KEY idx_audit_created (created_at),
    KEY idx_audit_actor (actor_id),
    KEY idx_audit_action (action)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,

  `CREATE TABLE IF NOT EXISTS search_terms (
    product_id INT NOT NULL,
    term VARCHAR(64) NOT NULL,
    weight INT NOT NULL DEFAULT 1,
    PRIMARY KEY (product_id, term),
    KEY idx_search_term (term)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,

  `CREATE TABLE IF NOT EXISTS logistics_nodes (
    id INT PRIMARY KEY AUTO_INCREMENT,
    order_id INT NOT NULL,
    title VARCHAR(64) NOT NULL,
    detail VARCHAR(255) DEFAULT NULL,
    created_at VARCHAR(32) NOT NULL,
    KEY idx_logistics_order (order_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,

  `CREATE TABLE IF NOT EXISTS refunds (
    id INT PRIMARY KEY AUTO_INCREMENT,
    refund_no VARCHAR(32) NOT NULL,
    order_id INT NOT NULL,
    user_id INT NOT NULL,
    type VARCHAR(24) NOT NULL,
    reason VARCHAR(64) NOT NULL,
    description VARCHAR(500) DEFAULT NULL,
    amount DECIMAL(10,2) NOT NULL,
    status VARCHAR(24) NOT NULL DEFAULT 'pending',
    admin_remark VARCHAR(255) DEFAULT NULL,
    created_at VARCHAR(32) NOT NULL,
    handled_at VARCHAR(32) DEFAULT NULL,
    return_tracking_no VARCHAR(64) DEFAULT NULL,
    UNIQUE KEY uk_refunds_no (refund_no),
    KEY idx_refunds_order (order_id),
    KEY idx_refunds_status (status),
    CONSTRAINT fk_refunds_order FOREIGN KEY (order_id) REFERENCES orders(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,

  `CREATE TABLE IF NOT EXISTS refund_items (
    id INT PRIMARY KEY AUTO_INCREMENT,
    refund_id INT NOT NULL,
    order_item_id INT NOT NULL,
    product_id INT NOT NULL,
    sku_id INT DEFAULT NULL,
    title VARCHAR(255) NOT NULL,
    qty INT NOT NULL,
    amount DECIMAL(10,2) NOT NULL,
    KEY idx_refund_items_refund (refund_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,

  `CREATE TABLE IF NOT EXISTS stock_logs (
    id INT PRIMARY KEY AUTO_INCREMENT,
    product_id INT NOT NULL,
    merchant_id INT DEFAULT NULL,
    before_qty INT NOT NULL,
    change_qty INT NOT NULL,
    after_qty INT NOT NULL,
    reason VARCHAR(64) DEFAULT NULL,
    operator VARCHAR(32) DEFAULT NULL,
    created_at VARCHAR(32) NOT NULL,
    KEY idx_stock_logs_product (product_id),
    KEY idx_stock_logs_merchant (merchant_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,

  `CREATE TABLE IF NOT EXISTS coupons (
    id INT PRIMARY KEY AUTO_INCREMENT,
    title VARCHAR(64) NOT NULL,
    type VARCHAR(24) NOT NULL DEFAULT 'threshold',
    value DECIMAL(10,2) NOT NULL,
    min_amount DECIMAL(10,2) NOT NULL DEFAULT 0,
    scope VARCHAR(24) NOT NULL DEFAULT 'all',
    scope_id INT DEFAULT NULL,
    total INT NOT NULL DEFAULT 0,
    claimed INT NOT NULL DEFAULT 0,
    per_user INT NOT NULL DEFAULT 1,
    start_at VARCHAR(32) NOT NULL,
    end_at VARCHAR(32) NOT NULL,
    status TINYINT NOT NULL DEFAULT 1,
    description VARCHAR(255) DEFAULT NULL,
    KEY idx_coupons_status (status)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,

  `CREATE TABLE IF NOT EXISTS user_coupons (
    id INT PRIMARY KEY AUTO_INCREMENT,
    user_id INT NOT NULL,
    coupon_id INT NOT NULL,
    status VARCHAR(24) NOT NULL DEFAULT 'unused',
    order_id INT DEFAULT NULL,
    claimed_at VARCHAR(32) NOT NULL,
    used_at VARCHAR(32) DEFAULT NULL,
    -- 每人每券限领一张
    UNIQUE KEY uk_user_coupons (user_id, coupon_id),
    KEY idx_user_coupons_order (order_id),
    KEY idx_user_coupons_status (status)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,

  `CREATE TABLE IF NOT EXISTS favorites (
    id INT PRIMARY KEY AUTO_INCREMENT,
    user_id INT NOT NULL,
    product_id INT NOT NULL,
    created_at VARCHAR(32) NOT NULL,
    UNIQUE KEY uk_favorites (user_id, product_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`
];

module.exports = { TABLES };
