-- Down migration for 0007_wellness_data_processing_purpose. It REFUSES, before
-- it changes anything, when any row still uses wellness_data_processing: a
-- consent receipt, a legal document, or a consent audit event (the audit trail
-- is never rewritten). Each guard inserts its reason into a guard table that
-- already holds that reason, so the database stops with "Duplicate entry
-- '<reason>'" and nothing after it runs. A guard table left by a refused attempt
-- is dropped by the next one. Plain statements only, one per semicolon, as the
-- consent down runner and the consent runbook execute them.
DROP TABLE IF EXISTS `__down_0007_guard`;
CREATE TABLE `__down_0007_guard` (`refused` varchar(80) NOT NULL, PRIMARY KEY (`refused`));
INSERT INTO `__down_0007_guard` (`refused`) VALUES ('a consent receipt uses wellness_data_processing'), ('a legal document uses wellness_data_processing'), ('a consent audit event uses wellness_data_processing');
INSERT INTO `__down_0007_guard` (`refused`) SELECT 'a consent receipt uses wellness_data_processing' FROM `consent_receipts` WHERE `purpose_key` = 'wellness_data_processing' LIMIT 1;
INSERT INTO `__down_0007_guard` (`refused`) SELECT 'a legal document uses wellness_data_processing' FROM `legal_documents` WHERE `purpose_key` = 'wellness_data_processing' LIMIT 1;
INSERT INTO `__down_0007_guard` (`refused`) SELECT 'a consent audit event uses wellness_data_processing' FROM `consent_audit_events` WHERE `purpose_key` = 'wellness_data_processing' LIMIT 1;
DROP TABLE `__down_0007_guard`;
DELETE FROM `consent_purposes` WHERE `key` = 'wellness_data_processing';
ALTER TABLE `consent_audit_events` MODIFY COLUMN `purpose_key` enum('terms_acceptance','privacy_policy_acknowledgement','health_data_processing','professional_sharing','marketing','research_participation');
ALTER TABLE `legal_documents` MODIFY COLUMN `purpose_key` enum('terms_acceptance','privacy_policy_acknowledgement','health_data_processing','professional_sharing','marketing','research_participation') NOT NULL;
ALTER TABLE `consent_receipts` MODIFY COLUMN `purpose_key` enum('terms_acceptance','privacy_policy_acknowledgement','health_data_processing','professional_sharing','marketing','research_participation') NOT NULL;
ALTER TABLE `consent_purposes` MODIFY COLUMN `key` enum('terms_acceptance','privacy_policy_acknowledgement','health_data_processing','professional_sharing','marketing','research_participation') NOT NULL;
