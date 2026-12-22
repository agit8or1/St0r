-- Agit8or Connect customer directory (customer-directory/1, roadmap INTG-6): reviewed import and export of
-- customer IDs and display names with a ClientSt0r hub. Only names and IDs; no contacts, no access. Nothing here
-- grants a user, a hub or a connection access to a customer's backups, and nothing starts a backup or changes a
-- policy. Deleting a link or a connection never deletes a customer.
-- Idempotent: safe to re-apply (every update applies every migration).

-- The customers an administrator chose to offer on one connection (empty by default; at most 500).
CREATE TABLE IF NOT EXISTS connect_customer_export (
    connection_id CHAR(36) NOT NULL,
    customer_id INT NOT NULL,
    selected_by INT NULL,
    selected_at BIGINT NOT NULL,
    PRIMARY KEY (connection_id, customer_id),
    FOREIGN KEY (connection_id) REFERENCES connect_connection(id) ON DELETE CASCADE,
    FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- A hub's customer row bound to a St0r customer. link_key is the SDK's key: sha256 of (owner, connection, peer
-- installation, remote id). last_label is the name both sides last agreed on; authority says whose renames are
-- offered ('remote': the hub's, the default; 'local': St0r keeps its own name).
CREATE TABLE IF NOT EXISTS connect_customer_link (
    link_key CHAR(64) NOT NULL PRIMARY KEY,
    connection_id CHAR(36) NOT NULL,
    peer_installation VARCHAR(128) NOT NULL,
    remote_id VARCHAR(128) NOT NULL,
    customer_id INT NOT NULL,
    last_label VARCHAR(255) NOT NULL,
    authority VARCHAR(8) NOT NULL DEFAULT 'remote',
    created_by INT NULL,
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL,
    UNIQUE KEY uq_connect_link_remote (connection_id, remote_id),
    UNIQUE KEY uq_connect_link_customer (connection_id, customer_id),
    FOREIGN KEY (connection_id) REFERENCES connect_connection(id) ON DELETE CASCADE,
    FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- The latest directory preview per connection (counts only, no names), from Sync Now or the daily schedule.
CREATE TABLE IF NOT EXISTS connect_directory_status (
    connection_id CHAR(36) NOT NULL PRIMARY KEY,
    checked_at BIGINT NOT NULL,
    counts TEXT NOT NULL,
    error VARCHAR(500) NULL,
    auto_rename TINYINT(1) NOT NULL DEFAULT 0,
    FOREIGN KEY (connection_id) REFERENCES connect_connection(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
