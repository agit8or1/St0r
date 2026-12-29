-- Security Center (SEC-19): accepted exceptions to installation checks. An exception never changes a check's
-- result; it records who accepted it, for which scope, why and until when. Rows are revoked, not deleted, so the
-- history stays. Idempotent: safe to re-apply (the backend also applies it at startup).
CREATE TABLE IF NOT EXISTS security_exceptions (
    id CHAR(36) NOT NULL PRIMARY KEY,
    check_id VARCHAR(64) NOT NULL,
    scope VARCHAR(255) NOT NULL,
    reason TEXT NOT NULL,
    owner VARCHAR(255) NOT NULL,
    expires_at DATE NOT NULL,
    created_by VARCHAR(255) NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    revoked_at TIMESTAMP NULL DEFAULT NULL,
    revoked_by VARCHAR(255) NULL,
    INDEX idx_check_id (check_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
