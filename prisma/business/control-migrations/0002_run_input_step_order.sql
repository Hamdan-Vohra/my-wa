-- Phase 3: keep the request on each run (for retry) and the display order of steps.
ALTER TABLE `provisioning_runs` ADD COLUMN `input` JSON NULL;

ALTER TABLE `provisioning_steps` ADD COLUMN `position` INTEGER NOT NULL DEFAULT 0;
