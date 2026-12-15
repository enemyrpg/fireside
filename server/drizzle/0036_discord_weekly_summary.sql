-- The shared weekly summary in Discord is about nobody in particular: posts
-- may have no user, account or event, and have a week instead, once per week
-- and route (docs/discord.md). Rebuilds the table; every post stays. drizzle-kit
-- copied the new `week` column too; it is left out, since it is new.
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_discord_outbox` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` integer,
	`account_id` integer,
	`event_id` text,
	`week` text,
	`route_id` integer NOT NULL,
	`payload` text NOT NULL,
	`status` text NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_attempt_at` text NOT NULL,
	`last_error` text,
	`created_at` text NOT NULL,
	`finished_at` text,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`account_id`) REFERENCES `account_ids`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`route_id`) REFERENCES `discord_routes`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_discord_outbox`("id", "user_id", "account_id", "event_id", "route_id", "payload", "status", "attempts", "next_attempt_at", "last_error", "created_at", "finished_at") SELECT "id", "user_id", "account_id", "event_id", "route_id", "payload", "status", "attempts", "next_attempt_at", "last_error", "created_at", "finished_at" FROM `discord_outbox`;--> statement-breakpoint
DROP TABLE `discord_outbox`;--> statement-breakpoint
ALTER TABLE `__new_discord_outbox` RENAME TO `discord_outbox`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `discord_outbox_event_route_idx` ON `discord_outbox` (`event_id`,`route_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `discord_outbox_week_route_idx` ON `discord_outbox` (`week`,`route_id`) WHERE account_id IS NULL;--> statement-breakpoint
CREATE INDEX `discord_outbox_status_idx` ON `discord_outbox` (`status`,`next_attempt_at`);--> statement-breakpoint
CREATE INDEX `discord_outbox_user_idx` ON `discord_outbox` (`user_id`);--> statement-breakpoint
CREATE INDEX `discord_outbox_account_idx` ON `discord_outbox` (`account_id`);