-- Persistent audit log (SEC-9). audit_logs existed in the original schema but was never written; St0r now
-- records every audited event there. The username is kept with each row so the record survives the
-- account being deleted (user_id is set to NULL then).
-- Idempotent: safe to re-apply (the backend also applies it at startup).

CREATE TABLE IF NOT EXISTS audit_logs (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT,
    username VARCHAR(255) NULL,
    action VARCHAR(255) NOT NULL,
    entity_type VARCHAR(100),
    entity_id VARCHAR(255),
    details TEXT,
    ip_address VARCHAR(45),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_user_id (user_id),
    INDEX idx_action (action),
    INDEX idx_created_at (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS username VARCHAR(255) NULL AFTER user_id;
