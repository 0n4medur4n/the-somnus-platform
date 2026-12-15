CREATE TABLE `devices` (
	`device_id` varchar(36) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
	`user_id` varchar(36) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
	`secret_hash` char(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
	`max_device_seq` bigint unsigned NOT NULL DEFAULT 0,
	CONSTRAINT `devices_device_id` PRIMARY KEY(`device_id`)
);
--> statement-breakpoint
CREATE TABLE `idempotency_records` (
	`user_id` varchar(36) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
	`device_id` varchar(36) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
	`idempotency_key` varchar(36) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
	`device_seq` bigint unsigned NOT NULL,
	`position` bigint unsigned NOT NULL,
	CONSTRAINT `idempotency_records_pk` PRIMARY KEY(`user_id`,`device_id`,`idempotency_key`),
	CONSTRAINT `idempotency_records_position_idx` UNIQUE(`user_id`,`position`)
);
--> statement-breakpoint
CREATE TABLE `person_sequences` (
	`user_id` varchar(36) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
	`last_position` bigint unsigned NOT NULL DEFAULT 0,
	CONSTRAINT `person_sequences_user_id` PRIMARY KEY(`user_id`)
);
--> statement-breakpoint
CREATE INDEX `devices_user_idx` ON `devices` (`user_id`);--> statement-breakpoint
CREATE INDEX `idempotency_records_device_seq_idx` ON `idempotency_records` (`user_id`,`device_id`,`device_seq`);