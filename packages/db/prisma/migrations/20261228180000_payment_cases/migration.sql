-- CreateTable
CREATE TABLE `PaymentCharge` (
    `id` VARCHAR(191) NOT NULL,
    `paymentId` VARCHAR(191) NOT NULL,
    `transactionId` VARCHAR(191) NOT NULL,
    `mode` VARCHAR(191) NOT NULL,
    `funded` BOOLEAN NOT NULL,
    `ownerId` VARCHAR(191) NULL,
    `amountBaisa` BIGINT NOT NULL,
    `method` VARCHAR(191) NULL,
    `verifiedAt` DATETIME(3) NULL,
    `refundedBaisa` BIGINT NOT NULL DEFAULT 0,
    `voided` BOOLEAN NOT NULL DEFAULT false,
    `settled` BOOLEAN NULL,
    `checkedAt` DATETIME(3) NULL,
    `checkResult` VARCHAR(191) NULL,
    `checkDue` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `PaymentCharge_paymentId_idx`(`paymentId`),
    INDEX `PaymentCharge_mode_checkDue_idx`(`mode`, `checkDue`),
    UNIQUE INDEX `PaymentCharge_mode_transactionId_key`(`mode`, `transactionId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `PaymentCase` (
    `id` VARCHAR(191) NOT NULL,
    `chargeId` VARCHAR(191) NOT NULL,
    `openChargeId` VARCHAR(191) NULL,
    `kind` VARCHAR(191) NOT NULL,
    `state` VARCHAR(191) NOT NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `basis` VARCHAR(191) NOT NULL,
    `reference` VARCHAR(191) NOT NULL,
    `disputeKey` VARCHAR(191) NULL,
    `deadline` DATETIME(3) NULL,
    `reminderAt` DATETIME(3) NULL,
    `requesterId` VARCHAR(191) NOT NULL,
    `assigneeId` VARCHAR(191) NOT NULL,
    `approverId` VARCHAR(191) NULL,
    `amountBaisa` BIGINT NOT NULL,
    `feeBaisa` BIGINT NOT NULL DEFAULT 0,
    `baselineBaisa` BIGINT NOT NULL,
    `targetCredits` BIGINT NOT NULL,
    `heldCredits` BIGINT NOT NULL DEFAULT 0,
    `recoveredCredits` BIGINT NOT NULL DEFAULT 0,
    `shortfall` BIGINT NOT NULL DEFAULT 0,
    `writtenOff` BIGINT NOT NULL DEFAULT 0,
    `appliedBaisa` BIGINT NOT NULL DEFAULT 0,
    `providerActionId` VARCHAR(191) NULL,
    `dispatchedAt` DATETIME(3) NULL,
    `nextCheck` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `PaymentCase_openChargeId_key`(`openChargeId`),
    UNIQUE INDEX `PaymentCase_disputeKey_key`(`disputeKey`),
    UNIQUE INDEX `PaymentCase_providerActionId_key`(`providerActionId`),
    INDEX `PaymentCase_chargeId_state_idx`(`chargeId`, `state`),
    INDEX `PaymentCase_state_nextCheck_idx`(`state`, `nextCheck`),
    INDEX `PaymentCase_deadline_reminderAt_idx`(`deadline`, `reminderAt`),
    INDEX `PaymentCase_createdAt_idx`(`createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `PaymentCaseEvent` (
    `id` VARCHAR(191) NOT NULL,
    `caseId` VARCHAR(191) NOT NULL,
    `requestKey` VARCHAR(191) NOT NULL,
    `fingerprint` VARCHAR(191) NOT NULL,
    `actorId` VARCHAR(191) NULL,
    `action` VARCHAR(191) NOT NULL,
    `state` VARCHAR(191) NOT NULL,
    `evidence` VARCHAR(191) NULL,
    `moneyDelta` BIGINT NOT NULL DEFAULT 0,
    `feeDelta` BIGINT NOT NULL DEFAULT 0,
    `creditDelta` BIGINT NOT NULL DEFAULT 0,
    `holdDelta` BIGINT NOT NULL DEFAULT 0,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `PaymentCaseEvent_requestKey_key`(`requestKey`),
    INDEX `PaymentCaseEvent_caseId_createdAt_idx`(`caseId`, `createdAt`),
    INDEX `PaymentCaseEvent_createdAt_idx`(`createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `PaymentCharge` ADD CONSTRAINT `PaymentCharge_paymentId_fkey` FOREIGN KEY (`paymentId`) REFERENCES `OnlinePayment`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `PaymentCase` ADD CONSTRAINT `PaymentCase_chargeId_fkey` FOREIGN KEY (`chargeId`) REFERENCES `PaymentCharge`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `PaymentCaseEvent` ADD CONSTRAINT `PaymentCaseEvent_caseId_fkey` FOREIGN KEY (`caseId`) REFERENCES `PaymentCase`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
