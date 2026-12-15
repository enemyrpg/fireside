-- Discord bot: links between Discord users and Fireside users, and the
-- one-time codes that make them (docs/discord.md). New tables only.
CREATE TABLE `discord_link_codes` (
	`user_id` integer PRIMARY KEY NOT NULL,
	`code_hash` text NOT NULL,
	`created_at` text NOT NULL,
	`expires_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `discord_link_codes_code_hash_unique` ON `discord_link_codes` (`code_hash`);--> statement-breakpoint
CREATE TABLE `discord_links` (
	`user_id` integer PRIMARY KEY NOT NULL,
	`discord_user_id` text NOT NULL,
	`linked_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `discord_links_discord_user_id_unique` ON `discord_links` (`discord_user_id`);