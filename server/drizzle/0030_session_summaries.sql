-- Hand-edited: `last_event_at` is NOT NULL without a default, so `sessions` is
-- rebuilt (the pattern drizzle-kit uses for such changes). Existing rows get
-- `last_event_at` from the last heartbeat, else the end, else the start; the
-- sessions projection's version bump recomputes every row at startup anyway.
-- The other new columns start false or `null` and are recomputed the same way.
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` integer NOT NULL,
	`started_at` text NOT NULL,
	`ended_at` text,
	`end_reason` text,
	`world` integer,
	`world_types` text,
	`last_heartbeat_at` text NOT NULL,
	`last_event_at` text NOT NULL,
	`duration_seconds` integer NOT NULL,
	`afk_seconds` integer NOT NULL,
	`active_seconds` integer NOT NULL,
	`start_received` integer DEFAULT false NOT NULL,
	`has_heartbeats` integer DEFAULT false NOT NULL,
	`has_summary` integer DEFAULT false NOT NULL,
	`recovered` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_sessions` (`id`, `account_id`, `started_at`, `ended_at`, `end_reason`, `world`, `last_heartbeat_at`, `last_event_at`, `duration_seconds`, `afk_seconds`, `active_seconds`)
SELECT `id`, `account_id`, `started_at`, `ended_at`, `end_reason`, `world`, `last_heartbeat_at`, coalesce(`last_heartbeat_at`, `ended_at`, `started_at`), `duration_seconds`, `afk_seconds`, `active_seconds`
FROM `sessions`;--> statement-breakpoint
DROP TABLE `sessions`;--> statement-breakpoint
ALTER TABLE `__new_sessions` RENAME TO `sessions`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `sessions_account_started_idx` ON `sessions` (`account_id`,`started_at`);--> statement-breakpoint
CREATE INDEX `sessions_open_last_event_idx` ON `sessions` (`last_event_at`) WHERE "sessions"."ended_at" IS NULL;--> statement-breakpoint
CREATE INDEX `events_account_received_idx` ON `events` (`user_id`,`account_hash`,`received_at`);
