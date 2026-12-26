-- Bind locally queued backup events to the exact customer/client assignment.
-- Existing rows deliberately remain unbound: they cannot prove their original assignment.
-- A subsequent collection refreshes the asset under its current assignment.
-- Retain historical rows for audit; deleting a mapping must not delete outbox history.
ALTER TABLE connect_asset ADD COLUMN IF NOT EXISTS assignment_id INT NULL;
ALTER TABLE connect_incident ADD COLUMN IF NOT EXISTS assignment_id INT NULL;
ALTER TABLE connect_outbox ADD COLUMN IF NOT EXISTS assignment_id INT NULL;
