-- Discord routes for more than valuable drops: `min_value` is only for
-- valuable drops, so it may be empty (docs/discord.md). Rebuilds the table;
-- every route and its posts stay.
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_discord_routes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`channel_id` text NOT NULL,
	`channel_name` text NOT NULL,
	`type` text NOT NULL,
	`min_value` integer,
	`enabled` integer NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
INSERT INTO `__new_discord_routes`("id", "channel_id", "channel_name", "type", "min_value", "enabled", "created_at") SELECT "id", "channel_id", "channel_name", "type", "min_value", "enabled", "created_at" FROM `discord_routes`;--> statement-breakpoint
DROP TABLE `discord_routes`;--> statement-breakpoint
ALTER TABLE `__new_discord_routes` RENAME TO `discord_routes`;--> statement-breakpoint
PRAGMA foreign_keys=ON;