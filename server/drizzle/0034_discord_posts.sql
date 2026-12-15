-- Discord bot: where it posts (routes), which accounts users let it post
-- about, and the posts waiting to be sent (docs/discord.md). New tables only,
-- all empty.
CREATE TABLE `discord_account_posts` (
	`account_id` integer PRIMARY KEY NOT NULL,
	`user_id` integer NOT NULL,
	`enabled` integer NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `account_ids`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `discord_outbox` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` integer NOT NULL,
	`account_id` integer NOT NULL,
	`event_id` text NOT NULL,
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
CREATE UNIQUE INDEX `discord_outbox_event_route_idx` ON `discord_outbox` (`event_id`,`route_id`);--> statement-breakpoint
CREATE INDEX `discord_outbox_status_idx` ON `discord_outbox` (`status`,`next_attempt_at`);--> statement-breakpoint
CREATE INDEX `discord_outbox_user_idx` ON `discord_outbox` (`user_id`);--> statement-breakpoint
CREATE INDEX `discord_outbox_account_idx` ON `discord_outbox` (`account_id`);--> statement-breakpoint
CREATE TABLE `discord_routes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`channel_id` text NOT NULL,
	`channel_name` text NOT NULL,
	`type` text NOT NULL,
	`min_value` integer NOT NULL,
	`enabled` integer NOT NULL,
	`created_at` text NOT NULL
);
