-- Down migration for 0001_sync_core: drops the three sync tables.
-- Every row in them is Mi Sueño data of a person; on a real database this is
-- the same as erasing every person, so it runs only on a local or CI loopback
-- database (test/destructive-guard.ts).
DROP TABLE IF EXISTS `idempotency_records`;
DROP TABLE IF EXISTS `devices`;
DROP TABLE IF EXISTS `person_sequences`;
