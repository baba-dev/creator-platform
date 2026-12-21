ALTER TABLE `OnlinePayment`
  MODIFY `status` ENUM('CREATING','PENDING','UNKNOWN','PAID','TEST_PAID','PROCESSING','EXPIRED','FAILED','REVIEW') NOT NULL DEFAULT 'CREATING',
  ADD `omanNetId` VARCHAR(191) NULL,
  ADD `method` VARCHAR(191) NULL,
  ADD `expiresAt` DATETIME(3) NULL;

CREATE TABLE `PaymobInbox` (
  `fingerprint` CHAR(64) NOT NULL,
  `mode` VARCHAR(191) NOT NULL,
  `orderId` VARCHAR(191) NOT NULL,
  `transactionId` VARCHAR(191) NOT NULL,
  `amountBaisa` BIGINT NOT NULL,
  `currency` VARCHAR(191) NOT NULL,
  `integrationId` VARCHAR(191) NOT NULL,
  `outcome` VARCHAR(191) NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`fingerprint`),
  INDEX `PaymobInbox_mode_orderId_idx` (`mode`, `orderId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
