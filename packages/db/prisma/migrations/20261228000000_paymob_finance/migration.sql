ALTER TABLE `OnlinePayment`
    ADD COLUMN `nextInquiryAt` DATETIME(3) NULL,
    ADD COLUMN `lastInquiryResult` VARCHAR(191) NULL,
    ADD INDEX `OnlinePayment_mode_nextInquiryAt_createdAt_idx` (`mode`, `nextInquiryAt`, `createdAt`);

ALTER TABLE `OnlinePaymentEvent`
    ADD COLUMN `source` VARCHAR(191) NOT NULL DEFAULT 'WEBHOOK',
    ADD COLUMN `reportedOutcome` VARCHAR(191) NULL,
    ADD INDEX `OnlinePaymentEvent_transactionId_idx` (`transactionId`);

CREATE INDEX `LedgerEntry_referenceType_referenceId_type_idx`
    ON `LedgerEntry` (`referenceType`, `referenceId`, `type`);

CREATE TABLE `PaymentInquiry` (
    `id` VARCHAR(191) NOT NULL,
    `paymentId` VARCHAR(191) NOT NULL,
    `openPaymentId` VARCHAR(191) NULL,
    `actorId` VARCHAR(191) NULL,
    `reason` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `leaseUntil` DATETIME(3) NULL,
    `claim` VARCHAR(191) NULL,
    `finishedAt` DATETIME(3) NULL,
    `result` VARCHAR(191) NULL,
    PRIMARY KEY (`id`),
    UNIQUE INDEX `PaymentInquiry_openPaymentId_key` (`openPaymentId`),
    INDEX `PaymentInquiry_finishedAt_leaseUntil_createdAt_idx` (`finishedAt`, `leaseUntil`, `createdAt`),
    INDEX `PaymentInquiry_paymentId_createdAt_idx` (`paymentId`, `createdAt`),
    CONSTRAINT `PaymentInquiry_paymentId_fkey` FOREIGN KEY (`paymentId`) REFERENCES `OnlinePayment`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
