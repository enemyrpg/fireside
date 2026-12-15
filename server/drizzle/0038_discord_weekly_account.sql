-- An account's own weekly summary in Discord, with its own yes per account
-- (off for every existing account), once per week, route and account
-- (docs/discord.md).
ALTER TABLE `discord_account_posts` ADD `weekly` integer DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `discord_outbox_week_route_account_idx` ON `discord_outbox` (`week`,`route_id`,`account_id`) WHERE week IS NOT NULL AND account_id IS NOT NULL;