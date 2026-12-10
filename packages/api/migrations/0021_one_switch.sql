-- The kill switch is a row of switches, named `maintenance`, as the narrower switches are (src/maintenance.ts): one
-- mechanism. Its state moves there if it was ever flipped; no row is off.
INSERT INTO switches (name, paused, reason, by, at, noticed)
SELECT 'maintenance', switched_on, reason, by, at, noticed FROM maintenance WHERE id = 1 AND at IS NOT NULL;

DROP TABLE maintenance;
