-- Agit8or Connect (roadmap INTG-5): approved, encrypted connections between this St0r installation and
-- ClientSt0r installations. Nothing here is used unless AGIT8OR_CONNECT_ENABLED=true and an administrator
-- approves a connection. Private keys are stored only encrypted (AES-256-GCM, row-bound associated data) with a
-- master key derived from APP_SECRET_KEY, which lives in .env, never in this database. No table holds an access
-- token, assertion, pairing code or signature in the clear; pairing codes are stored as peppered HMACs.
-- Idempotent: safe to re-apply (every update applies every migration).

-- This installation's identity and its kill switch (one row, id = 1).
CREATE TABLE IF NOT EXISTS connect_installation (
    id TINYINT NOT NULL PRIMARY KEY,
    installation_id CHAR(36) NOT NULL,
    kill_switch TINYINT(1) NOT NULL DEFAULT 0,
    kill_switch_at BIGINT NULL,
    created_at BIGINT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One row per connection with a peer installation. `id` is our UUID for it (the peer's client_id when it calls
-- us); `remote_connection_id` is the peer's UUID (our client_id at the peer). JSON columns hold small validated
-- documents: endpoints from verified discovery, negotiated extensions, scope lists.
CREATE TABLE IF NOT EXISTS connect_connection (
    id CHAR(36) NOT NULL PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    role VARCHAR(16) NOT NULL,
    state VARCHAR(32) NOT NULL,
    paused TINYINT(1) NOT NULL DEFAULT 0,
    remote_installation VARCHAR(128) NOT NULL,
    remote_app_type VARCHAR(64) NOT NULL DEFAULT '',
    remote_display_name VARCHAR(200) NOT NULL DEFAULT '',
    remote_version VARCHAR(64) NOT NULL DEFAULT '',
    remote_connection_id VARCHAR(128) NOT NULL DEFAULT '',
    remote_base VARCHAR(512) NOT NULL DEFAULT '',
    discovery_url VARCHAR(1024) NOT NULL DEFAULT '',
    remote_endpoints TEXT NOT NULL,
    negotiated TEXT NOT NULL,
    inbound_scopes TEXT NOT NULL,
    outbound_scopes TEXT NOT NULL,
    requested_scopes TEXT NOT NULL,
    peer_requested_scopes TEXT NOT NULL,
    proposed_tenants TEXT NOT NULL,
    request_id CHAR(36) NULL,
    request_jti VARCHAR(128) NOT NULL DEFAULT '',
    request_jws TEXT NULL,
    sas CHAR(9) NOT NULL DEFAULT '',
    result_jws TEXT NULL,
    tokens_not_before BIGINT NOT NULL DEFAULT 0,
    remote_keys_expire_at BIGINT NOT NULL DEFAULT 0,
    remote_keys_fetched_at BIGINT NOT NULL DEFAULT 0,
    created_by INT NULL,
    approved_by INT NULL,
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL,
    approved_at BIGINT NULL,
    revoked_at BIGINT NULL,
    last_test_at BIGINT NULL,
    last_test_result TEXT NULL,
    last_error VARCHAR(255) NULL,
    last_error_at BIGINT NULL,
    last_success_at BIGINT NULL,
    certificate TEXT NULL,
    -- At most one live (not revoked, not failed) connection per peer installation.
    live_remote VARCHAR(128) AS (CASE WHEN state IN ('revoked', 'failed') THEN NULL ELSE remote_installation END) PERSISTENT,
    UNIQUE KEY uq_connect_request (request_id),
    UNIQUE KEY uq_connect_live_remote (live_remote),
    INDEX idx_connect_state (state)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Our signing keys per connection (RFC 7638 thumbprint as kid). private_key_enc is the a8ck1 envelope; it is set
-- to NULL when a key is retired, fails validation or the connection is revoked.
CREATE TABLE IF NOT EXISTS connect_key (
    connection_id CHAR(36) NOT NULL,
    kid VARCHAR(64) NOT NULL,
    state VARCHAR(16) NOT NULL,
    private_key_enc TEXT NULL,
    public_jwk TEXT NOT NULL,
    created_at BIGINT NOT NULL,
    activated_at BIGINT NULL,
    retire_after BIGINT NULL,
    PRIMARY KEY (connection_id, kid),
    FOREIGN KEY (connection_id) REFERENCES connect_connection(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- The peer's public keys, from pairing and from its endorsed JWKS (the ring is replaced on each refresh).
CREATE TABLE IF NOT EXISTS connect_remote_key (
    connection_id CHAR(36) NOT NULL,
    kid VARCHAR(64) NOT NULL,
    jwk TEXT NOT NULL,
    PRIMARY KEY (connection_id, kid),
    FOREIGN KEY (connection_id) REFERENCES connect_connection(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Tenant grants: our customer `customer_id` is reachable through this connection under the peer's tenant id
-- `remote_tenant`, with these scopes. Resolved only by (connection, remote tenant).
CREATE TABLE IF NOT EXISTS connect_tenant_grant (
    connection_id CHAR(36) NOT NULL,
    remote_tenant VARCHAR(128) NOT NULL,
    customer_id INT NOT NULL,
    scopes TEXT NOT NULL,
    active TINYINT(1) NOT NULL DEFAULT 1,
    created_by INT NULL,
    created_at BIGINT NOT NULL,
    PRIMARY KEY (connection_id, remote_tenant),
    UNIQUE KEY uq_connect_grant_customer (connection_id, customer_id),
    FOREIGN KEY (connection_id) REFERENCES connect_connection(id) ON DELETE CASCADE,
    FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Approved outbound destination per connection (host, port, approved addresses, optional private CA), with the
-- digest of its record so a changed row is refused (SDK destinations.ts).
CREATE TABLE IF NOT EXISTS connect_destination (
    connection_id CHAR(36) NOT NULL PRIMARY KEY,
    version BIGINT NOT NULL,
    record TEXT NOT NULL,
    digest CHAR(64) NOT NULL,
    updated_at BIGINT NOT NULL,
    FOREIGN KEY (connection_id) REFERENCES connect_connection(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Invitation codes this installation issued (responder side), stored as peppered HMACs only.
CREATE TABLE IF NOT EXISTS connect_invitation (
    id INT AUTO_INCREMENT PRIMARY KEY,
    code_hash CHAR(64) NOT NULL,
    name VARCHAR(100) NOT NULL,
    expires_at BIGINT NOT NULL,
    attempts INT NOT NULL DEFAULT 0,
    used TINYINT(1) NOT NULL DEFAULT 0,
    burned TINYINT(1) NOT NULL DEFAULT 0,
    created_by INT NULL,
    created_at BIGINT NOT NULL,
    INDEX idx_connect_invitation_open (used, burned, expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Single-use identifiers (assertion and DPoP jti, poll proofs, pairing requests, event ids) until they expire.
CREATE TABLE IF NOT EXISTS connect_replay (
    namespace VARCHAR(32) NOT NULL,
    rkey VARCHAR(255) NOT NULL,
    expires_at BIGINT NOT NULL,
    PRIMARY KEY (namespace, rkey),
    INDEX idx_connect_replay_expiry (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS connect_ratelimit (
    bucket VARCHAR(80) NOT NULL,
    window_start BIGINT NOT NULL,
    count BIGINT NOT NULL,
    expires_at BIGINT NOT NULL,
    PRIMARY KEY (bucket, window_start),
    INDEX idx_connect_ratelimit_expiry (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Hash-chained, redacted audit of every security-relevant Connect operation (PROTOCOL.md §14).
CREATE TABLE IF NOT EXISTS connect_audit (
    seq BIGINT NOT NULL PRIMARY KEY,
    record TEXT NOT NULL,
    prev_hash CHAR(64) NOT NULL,
    hash CHAR(64) NOT NULL,
    created_at BIGINT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS connect_audit_checkpoint (
    seq BIGINT NOT NULL PRIMARY KEY,
    hash CHAR(64) NOT NULL,
    jws TEXT NOT NULL,
    created_at BIGINT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- When an administrator last re-entered their password (and 2FA code) for Connect approvals.
CREATE TABLE IF NOT EXISTS connect_admin_reauth (
    user_id INT NOT NULL PRIMARY KEY,
    reauth_at BIGINT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES app_users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Events received from peers: one row per (connection, event id), written in the transaction that handles the
-- event, so a duplicate delivery is answered "duplicate" and changes nothing. No event body is kept.
CREATE TABLE IF NOT EXISTS connect_inbound_event (
    connection_id CHAR(36) NOT NULL,
    event_id CHAR(36) NOT NULL,
    event_type VARCHAR(64) NOT NULL,
    tenant VARCHAR(128) NOT NULL DEFAULT '',
    outcome VARCHAR(16) NOT NULL,
    received_at BIGINT NOT NULL,
    PRIMARY KEY (connection_id, event_id),
    INDEX idx_connect_inbound_received (received_at),
    FOREIGN KEY (connection_id) REFERENCES connect_connection(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- integration/sync.sql from the Agit8or Connect kit (receipts and per-subject revision cursors for applySync).
CREATE TABLE IF NOT EXISTS connect_sync_receipt (
    event_key CHAR(64) PRIMARY KEY,
    subject_key CHAR(64) NOT NULL,
    payload_hash CHAR(64) NOT NULL,
    outcome VARCHAR(16) NOT NULL,
    received_at BIGINT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS connect_sync_cursor (
    subject_key CHAR(64) PRIMARY KEY,
    revision BIGINT NOT NULL,
    payload_hash CHAR(64) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
