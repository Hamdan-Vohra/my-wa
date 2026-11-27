-- CreateTable
CREATE TABLE `tenants` (
    `id` VARCHAR(191) NOT NULL,
    `slug` VARCHAR(30) NOT NULL,
    `name` VARCHAR(120) NOT NULL,
    `status` ENUM('PROVISIONING', 'ACTIVE', 'PAUSED', 'FAILED', 'ARCHIVED') NOT NULL DEFAULT 'PROVISIONING',
    `dbName` VARCHAR(64) NOT NULL,
    `dbUser` VARCHAR(32) NOT NULL,
    `dbPasswordEnc` TEXT NOT NULL,
    `schemaVersion` INTEGER NOT NULL DEFAULT 0,
    `timezone` VARCHAR(64) NOT NULL DEFAULT 'Asia/Karachi',
    `currency` CHAR(3) NOT NULL DEFAULT 'PKR',
    `contactName` VARCHAR(120) NULL,
    `contactPhone` VARCHAR(32) NULL,
    `contactEmail` VARCHAR(191) NULL,
    `notes` TEXT NULL,
    `lastError` TEXT NULL,
    `createdBy` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `tenants_slug_key`(`slug`),
    UNIQUE INDEX `tenants_dbName_key`(`dbName`),
    UNIQUE INDEX `tenants_dbUser_key`(`dbUser`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `tenant_sessions` (
    `id` VARCHAR(191) NOT NULL,
    `tenantId` VARCHAR(191) NOT NULL,
    `waSessionId` VARCHAR(191) NOT NULL,
    `label` VARCHAR(120) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `tenant_sessions_waSessionId_key`(`waSessionId`),
    INDEX `tenant_sessions_tenantId_idx`(`tenantId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `businesses` (
    `id` VARCHAR(191) NOT NULL,
    `tenantId` VARCHAR(191) NOT NULL,
    `tenantSessionId` VARCHAR(191) NOT NULL,
    `businessType` VARCHAR(40) NOT NULL,
    `name` VARCHAR(120) NOT NULL,
    `slug` VARCHAR(40) NOT NULL,
    `entryCode` VARCHAR(20) NOT NULL,
    `status` ENUM('ACTIVE', 'PAUSED') NOT NULL DEFAULT 'ACTIVE',
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `businesses_tenantId_slug_key`(`tenantId`, `slug`),
    UNIQUE INDEX `businesses_tenantSessionId_entryCode_key`(`tenantSessionId`, `entryCode`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `provisioning_runs` (
    `id` VARCHAR(191) NOT NULL,
    `tenantId` VARCHAR(191) NOT NULL,
    `businessId` VARCHAR(191) NULL,
    `kind` ENUM('CREATE_TENANT', 'ADD_BUSINESS', 'MIGRATE', 'DROP_TENANT') NOT NULL,
    `status` ENUM('PENDING', 'RUNNING', 'OK', 'FAILED') NOT NULL DEFAULT 'PENDING',
    `startedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `finishedAt` DATETIME(3) NULL,

    INDEX `provisioning_runs_tenantId_startedAt_idx`(`tenantId`, `startedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `provisioning_steps` (
    `id` VARCHAR(191) NOT NULL,
    `runId` VARCHAR(191) NOT NULL,
    `stepKey` VARCHAR(60) NOT NULL,
    `status` ENUM('PENDING', 'RUNNING', 'OK', 'FAILED') NOT NULL DEFAULT 'PENDING',
    `message` TEXT NULL,
    `at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `provisioning_steps_runId_stepKey_key`(`runId`, `stepKey`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `tenant_sessions` ADD CONSTRAINT `tenant_sessions_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `businesses` ADD CONSTRAINT `businesses_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `businesses` ADD CONSTRAINT `businesses_tenantSessionId_fkey` FOREIGN KEY (`tenantSessionId`) REFERENCES `tenant_sessions`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `provisioning_runs` ADD CONSTRAINT `provisioning_runs_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `provisioning_steps` ADD CONSTRAINT `provisioning_steps_runId_fkey` FOREIGN KEY (`runId`) REFERENCES `provisioning_runs`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

