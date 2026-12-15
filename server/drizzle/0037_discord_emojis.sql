-- Emojis the Discord bot made from skill and boss icons, one per icon image
-- (docs/discord.md). Starts empty.
CREATE TABLE `discord_emojis` (
	`application_id` text NOT NULL,
	`sha256` text NOT NULL,
	`emoji_id` text NOT NULL,
	`name` text NOT NULL,
	`created_at` text NOT NULL,
	PRIMARY KEY(`application_id`, `sha256`)
);
