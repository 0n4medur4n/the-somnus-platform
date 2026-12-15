-- Mi Sueño's own consent purpose (ADR 0035 §2): wellness_data_processing,
-- separate from health_data_processing, never required. CODE ONLY in B2: this
-- migration is written and tested on loopback MySQL and is NOT run on the live
-- database before B4, after the backup retention is raised and with its legal
-- text (owner decision C7).
--
-- The value is appended at the END of the purpose ENUM of the four tables that
-- carry it, so every stored row keeps its value and its internal index. Then the
-- purpose row is inserted. No legal document and no version are added: the
-- legal text is not written here, and without a document no one can give this
-- consent (the service answers 404 to a receipt for a purpose with no document).
ALTER TABLE `consent_audit_events` MODIFY COLUMN `purpose_key` enum('terms_acceptance','privacy_policy_acknowledgement','health_data_processing','professional_sharing','marketing','research_participation','wellness_data_processing');--> statement-breakpoint
ALTER TABLE `consent_purposes` MODIFY COLUMN `key` enum('terms_acceptance','privacy_policy_acknowledgement','health_data_processing','professional_sharing','marketing','research_participation','wellness_data_processing') NOT NULL;--> statement-breakpoint
ALTER TABLE `consent_receipts` MODIFY COLUMN `purpose_key` enum('terms_acceptance','privacy_policy_acknowledgement','health_data_processing','professional_sharing','marketing','research_participation','wellness_data_processing') NOT NULL;--> statement-breakpoint
ALTER TABLE `legal_documents` MODIFY COLUMN `purpose_key` enum('terms_acceptance','privacy_policy_acknowledgement','health_data_processing','professional_sharing','marketing','research_participation','wellness_data_processing') NOT NULL;--> statement-breakpoint
INSERT INTO `consent_purposes` (`id`, `key`, `name`, `is_required`) VALUES
  ('01a27a76-5914-770c-b90b-6b504c221ba4', 'wellness_data_processing', 'Wellness data processing', false);
