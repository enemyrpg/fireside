PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_bank_snapshots` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`account_id` integer NOT NULL,
	`session_id` text NOT NULL,
	`event_id` text NOT NULL,
	`taken_at` text NOT NULL,
	`content_hash` text NOT NULL,
	`tab_sizes` text NOT NULL,
	`total_ge` integer NOT NULL,
	`total_ha` integer NOT NULL,
	`inventory_ge` integer,
	`inventory_ha` integer,
	`equipment_ge` integer,
	`equipment_ha` integer,
	`cash` integer NOT NULL,
	`inventory_cash` integer,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`event_id`) REFERENCES `events`(`event_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_bank_snapshots`("id", "account_id", "session_id", "event_id", "taken_at", "content_hash", "tab_sizes", "total_ge", "total_ha", "inventory_ge", "inventory_ha", "equipment_ge", "equipment_ha", "cash") SELECT "id", "account_id", "session_id", "event_id", "taken_at", "content_hash", "tab_sizes", "total_ge", "total_ha", "inventory_ge", "inventory_ha", "equipment_ge", "equipment_ha", "cash" FROM `bank_snapshots`;--> statement-breakpoint
DROP TABLE `bank_snapshots`;--> statement-breakpoint
ALTER TABLE `__new_bank_snapshots` RENAME TO `bank_snapshots`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `bank_snapshots_event_id_unique` ON `bank_snapshots` (`event_id`);--> statement-breakpoint
CREATE INDEX `bank_snapshots_account_taken_idx` ON `bank_snapshots` (`account_id`,`taken_at`,`event_id`);--> statement-breakpoint
CREATE INDEX `bank_snapshots_account_inventory_idx` ON `bank_snapshots` (`account_id`,`taken_at`,`event_id`) WHERE "bank_snapshots"."inventory_ge" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `bank_snapshots_account_equipment_idx` ON `bank_snapshots` (`account_id`,`taken_at`,`event_id`) WHERE "bank_snapshots"."equipment_ge" IS NOT NULL;