-- Agit8or Connect backup status (st0r-clientst0r/1, roadmap INTG-4): backup alerts and backup health sent to a
-- connected ClientSt0r for customers mapped on that connection, and ticket status received back. Only identifiers
-- and states: no file names, paths, sizes, credentials or backup contents. Nothing received here changes a backup,
-- a policy or a health state. Idempotent: safe to re-apply (every update applies every migration).

-- Event types an administrator approved per connection and direction ('out': St0r sends, 'in': St0r accepts).
-- Nothing is sent or accepted for a profile event without a row here.
CREATE TABLE IF NOT EXISTS connect_route (
    connection_id CHAR(36) NOT NULL,
    direction VARCHAR(3) NOT NULL,
    event_type VARCHAR(64) NOT NULL,
    approved_by INT NULL,
    approved_at BIGINT NOT NULL,
    PRIMARY KEY (connection_id, direction, event_type),
    FOREIGN KEY (connection_id) REFERENCES connect_connection(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- A backup client as one connection sees it. asset_id is stable: built from the backup server id and UrBackup's
-- numeric client id, never from the host name, so a renamed client keeps it.
CREATE TABLE IF NOT EXISTS connect_asset (
    connection_id CHAR(36) NOT NULL,
    asset_id VARCHAR(128) NOT NULL,
    server_id INT NOT NULL,
    client_id INT NOT NULL,
    customer_id INT NOT NULL,
    health_state VARCHAR(16) NULL,
    health_revision BIGINT NOT NULL DEFAULT 0,
    health_changed_at BIGINT NULL,
    created_at BIGINT NOT NULL,
    PRIMARY KEY (connection_id, asset_id),
    UNIQUE KEY uq_connect_asset_client (connection_id, server_id, client_id),
    FOREIGN KEY (connection_id) REFERENCES connect_connection(id) ON DELETE CASCADE,
    FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One incident per asset, condition and episode (raised → updated → resolved), with the ClientSt0r ticket status
-- reported for it. A ticket closing never resolves the incident: only St0r's own next check does.
CREATE TABLE IF NOT EXISTS connect_incident (
    incident_id VARCHAR(128) NOT NULL PRIMARY KEY,
    connection_id CHAR(36) NOT NULL,
    asset_id VARCHAR(128) NOT NULL,
    customer_id INT NOT NULL,
    `condition` VARCHAR(32) NOT NULL,
    severity VARCHAR(16) NOT NULL,
    state VARCHAR(16) NOT NULL,
    revision BIGINT NOT NULL,
    opened_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL,
    resolved_at BIGINT NULL,
    ticket_id VARCHAR(128) NULL,
    ticket_state VARCHAR(16) NULL,
    ticket_observed_at BIGINT NULL,
    KEY idx_connect_incident_open (connection_id, asset_id, `condition`, state),
    FOREIGN KEY (connection_id) REFERENCES connect_connection(id) ON DELETE CASCADE,
    FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Transactional outbox: each event is written with the state change that caused it, with its final id and body
-- (identifiers and states only), and delivered by a worker with retries, backoff and a dead-letter state that an
-- administrator can retry.
CREATE TABLE IF NOT EXISTS connect_outbox (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    connection_id CHAR(36) NOT NULL,
    event_id CHAR(36) NOT NULL,
    event_type VARCHAR(64) NOT NULL,
    subject VARCHAR(128) NOT NULL,
    envelope MEDIUMTEXT NOT NULL,
    state VARCHAR(8) NOT NULL DEFAULT 'pending',
    attempts INT NOT NULL DEFAULT 0,
    next_attempt_at BIGINT NOT NULL,
    last_error VARCHAR(500) NULL,
    created_at BIGINT NOT NULL,
    sent_at BIGINT NULL,
    UNIQUE KEY uq_connect_outbox_event (event_id),
    KEY idx_connect_outbox_due (state, next_attempt_at),
    KEY idx_connect_outbox_subject (connection_id, subject, state),
    FOREIGN KEY (connection_id) REFERENCES connect_connection(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
