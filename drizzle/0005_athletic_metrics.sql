CREATE TABLE IF NOT EXISTS `metric_attempts` (
	`id` text PRIMARY KEY NOT NULL,
	`owner` text NOT NULL,
	`metric_id` text NOT NULL,
	`session_id` text,
	`set_id` text,
	`created_at` integer NOT NULL,
	`value` real NOT NULL,
	`unit` text NOT NULL,
	`timing_method` text,
	`formal` integer NOT NULL DEFAULT 0,
	`side` text NOT NULL DEFAULT 'both',
	`note` text NOT NULL DEFAULT ''
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_metric_attempts_owner_metric` ON `metric_attempts` (`owner`,`metric_id`,`created_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_metric_attempts_owner_session` ON `metric_attempts` (`owner`,`session_id`);
