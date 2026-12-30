-- CreateTable
CREATE TABLE `BillingRecord` (
    `id` VARCHAR(191) NOT NULL,
    `sourceKey` VARCHAR(191) NOT NULL,
    `organizationId` VARCHAR(191) NOT NULL,
    `channel` VARCHAR(191) NOT NULL,
    `paymentId` VARCHAR(191) NOT NULL,
    `caseId` VARCHAR(191) NULL,
    `originalId` VARCHAR(191) NULL,
    `kind` VARCHAR(191) NOT NULL,
    `workspace` VARCHAR(191) NOT NULL,
    `issuer` VARCHAR(191) NOT NULL DEFAULT 'Aiwa Creators',
    `method` VARCHAR(191) NOT NULL,
    `amountBaisa` BIGINT NOT NULL,
    `creditChange` BIGINT NOT NULL,
    `holdChange` BIGINT NOT NULL DEFAULT 0,
    `funded` BOOLEAN NOT NULL DEFAULT true,
    `historical` BOOLEAN NOT NULL DEFAULT false,
    `effectiveAt` DATETIME(3) NOT NULL,
    `issuedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `version` INTEGER NOT NULL DEFAULT 1,

    UNIQUE INDEX `BillingRecord_sourceKey_key`(`sourceKey`),
    INDEX `BillingRecord_organizationId_effectiveAt_idx`(`organizationId`, `effectiveAt`),
    INDEX `BillingRecord_paymentId_channel_idx`(`paymentId`, `channel`),
    INDEX `BillingRecord_caseId_idx`(`caseId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `BillingRender` (
    `recordId` VARCHAR(191) NOT NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'PENDING',
    `nextAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `attempts` INTEGER NOT NULL DEFAULT 0,
    `claim` VARCHAR(191) NULL,
    `sha256` VARCHAR(191) NULL,
    `pdf` MEDIUMBLOB NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `BillingRender_status_nextAt_idx`(`status`, `nextAt`),
    PRIMARY KEY (`recordId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `BillingDelivery` (
    `id` VARCHAR(191) NOT NULL,
    `recordId` VARCHAR(191) NOT NULL,
    `requestKey` VARCHAR(191) NOT NULL,
    `ownerId` VARCHAR(191) NOT NULL,
    `dueAt` DATETIME(3) NOT NULL,
    `state` VARCHAR(191) NOT NULL DEFAULT 'PENDING',
    `mailId` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `BillingDelivery_requestKey_key`(`requestKey`),
    UNIQUE INDEX `BillingDelivery_mailId_key`(`mailId`),
    INDEX `BillingDelivery_state_dueAt_idx`(`state`, `dueAt`),
    INDEX `BillingDelivery_recordId_idx`(`recordId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `BillingRender` ADD CONSTRAINT `BillingRender_recordId_fkey` FOREIGN KEY (`recordId`) REFERENCES `BillingRecord`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `BillingDelivery` ADD CONSTRAINT `BillingDelivery_recordId_fkey` FOREIGN KEY (`recordId`) REFERENCES `BillingRecord`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
