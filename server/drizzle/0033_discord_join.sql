-- Discord bot: invites made by /fireside join, and the Discord names of linked
-- users (docs/discord.md). Existing invites become `dashboard`, with no
-- Discord user; existing links get their names at the next command. New
-- columns only.
ALTER TABLE `discord_links` ADD `discord_username` text;--> statement-breakpoint
ALTER TABLE `discord_links` ADD `discord_display_name` text;--> statement-breakpoint
ALTER TABLE `invites` ADD `via` text DEFAULT 'dashboard' NOT NULL;--> statement-breakpoint
ALTER TABLE `invites` ADD `discord_user_id` text;--> statement-breakpoint
ALTER TABLE `invites` ADD `discord_username` text;--> statement-breakpoint
ALTER TABLE `invites` ADD `discord_display_name` text;