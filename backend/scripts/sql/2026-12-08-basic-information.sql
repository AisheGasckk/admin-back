-- =====================================================================
-- AISHE portal - Basic Information update (2026-12-08)
--
-- HOW TO RUN: Hostinger -> phpMyAdmin -> click your database on the left
-- -> SQL tab -> paste this whole file -> Go.
--
-- Safe: it only ADDS columns and tables that are missing. No data is
-- deleted or changed (except filling the new gender_only = 'N' where the
-- old answer was already "No"). Running it twice does no harm.
-- =====================================================================

-- ---------- 1. basic_information: 4 new columns ----------
-- disciplines          : ticked disciplines, e.g. 'GEN,ART,SCI' (question 15)
-- gender_only          : G = girls only, B = boys only, N = no (question 8)
-- divyang_only         : 1 = Yes, 0 = No (question 17)
-- transgender_enrolled : 1 = Yes, 0 = No (question 18)
SET @sql = IF(EXISTS(SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'basic_information' AND COLUMN_NAME = 'disciplines'),
  'DO 0', 'ALTER TABLE basic_information ADD COLUMN disciplines VARCHAR(100) NULL');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF(EXISTS(SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'basic_information' AND COLUMN_NAME = 'gender_only'),
  'DO 0', 'ALTER TABLE basic_information ADD COLUMN gender_only CHAR(1) NULL');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF(EXISTS(SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'basic_information' AND COLUMN_NAME = 'divyang_only'),
  'DO 0', 'ALTER TABLE basic_information ADD COLUMN divyang_only TINYINT(1) NULL');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF(EXISTS(SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'basic_information' AND COLUMN_NAME = 'transgender_enrolled'),
  'DO 0', 'ALTER TABLE basic_information ADD COLUMN transgender_enrolled TINYINT(1) NULL');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- Old answer "No" to question 8 is still exactly "No".
UPDATE basic_information SET gender_only = 'N' WHERE gender_only IS NULL AND exclusive_group = 0;

-- ---------- 2. office_details: gender + Nodal Officer columns ----------
-- head_gender / nodal_gender : M = male, F = female
-- nodal_* columns are added only if they are not there yet.
SET @sql = IF(EXISTS(SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'office_details' AND COLUMN_NAME = 'head_gender'),
  'DO 0', 'ALTER TABLE office_details ADD COLUMN head_gender CHAR(1) NULL');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF(EXISTS(SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'office_details' AND COLUMN_NAME = 'nodal_name'),
  'DO 0', 'ALTER TABLE office_details ADD COLUMN nodal_name VARCHAR(150) NULL');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF(EXISTS(SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'office_details' AND COLUMN_NAME = 'nodal_designation'),
  'DO 0', 'ALTER TABLE office_details ADD COLUMN nodal_designation VARCHAR(100) NULL');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF(EXISTS(SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'office_details' AND COLUMN_NAME = 'nodal_gender'),
  'DO 0', 'ALTER TABLE office_details ADD COLUMN nodal_gender CHAR(1) NULL');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF(EXISTS(SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'office_details' AND COLUMN_NAME = 'nodal_mobile'),
  'DO 0', 'ALTER TABLE office_details ADD COLUMN nodal_mobile VARCHAR(15) NULL');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF(EXISTS(SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'office_details' AND COLUMN_NAME = 'nodal_email'),
  'DO 0', 'ALTER TABLE office_details ADD COLUMN nodal_email VARCHAR(150) NULL');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF(EXISTS(SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'office_details' AND COLUMN_NAME = 'nodal_phone'),
  'DO 0', 'ALTER TABLE office_details ADD COLUMN nodal_phone VARCHAR(20) NULL');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- ---------- 3. office_submission: room for the new lock names ----------
-- Each tab is locked with one row here: 'Basic Details', 'Officers Details',
-- 'Address', 'Residential Facility', 'Institution Bank Details'.
-- Widens the "type" column only if it is shorter than 50 or a fixed list (ENUM).
SET @sql = IFNULL((SELECT IF(DATA_TYPE = 'enum' OR CHARACTER_MAXIMUM_LENGTH < 50,
    CONCAT('ALTER TABLE office_submission MODIFY COLUMN `type` VARCHAR(50) ', IF(IS_NULLABLE = 'NO', 'NOT NULL', 'NULL')),
    'DO 0')
  FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'office_submission' AND COLUMN_NAME = 'type'), 'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- ---------- 4. Residential Facility (questions 23 and 24) ----------
CREATE TABLE IF NOT EXISTS residential_facility (
  id               INT AUTO_INCREMENT PRIMARY KEY,
  staff_quarters   TINYINT(1)   NULL COMMENT '1 = Yes, 0 = No',
  sq_teaching      INT UNSIGNED NULL,
  sq_non_teaching  INT UNSIGNED NULL,
  hostel_available TINYINT(1)   NULL COMMENT '1 = Yes, 0 = No',
  updated_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS hostel_details (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  hostel_name VARCHAR(150) NOT NULL,
  hostel_type CHAR(1)      NOT NULL COMMENT 'B = boys, G = girls, O = others',
  capacity    INT UNSIGNED NOT NULL,
  residing    INT UNSIGNED NOT NULL,
  updated_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ---------- 5. Institution Bank Details (question 25) ----------
-- The account number is NEVER stored as plain text:
--   account_enc   = encrypted number (AES-256-GCM); only the server can read it, for the Nodal officer
--   account_hash  = fingerprint (HMAC-SHA256 of IFSC|number) to stop the same account twice
--   account_last4 = last 4 digits, shown as XXXX1234
CREATE TABLE IF NOT EXISTS bank_accounts (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  holder_name   VARCHAR(150) NOT NULL,
  bank_name     VARCHAR(150) NOT NULL,
  bank_address  VARCHAR(255) NOT NULL,
  ifsc          CHAR(11)     NOT NULL,
  account_type  VARCHAR(4)   NOT NULL COMMENT 'SB, CA, SAL, FD, RD, NROS, NROF, NRES, NREF, FCNR',
  account_enc   VARCHAR(255) NOT NULL,
  account_hash  CHAR(64)     NOT NULL,
  account_last4 CHAR(4)      NOT NULL,
  updated_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_bank_account (account_hash)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ---------- 6. Check: this list should show 34 rows ----------
SELECT TABLE_NAME AS table_name, COLUMN_NAME AS column_name, COLUMN_TYPE AS column_type
  FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE()
   AND (   (TABLE_NAME = 'basic_information' AND COLUMN_NAME IN ('disciplines', 'gender_only', 'divyang_only', 'transgender_enrolled'))
        OR (TABLE_NAME = 'office_details' AND COLUMN_NAME IN ('head_gender', 'nodal_name', 'nodal_designation', 'nodal_gender', 'nodal_mobile', 'nodal_email', 'nodal_phone'))
        OR (TABLE_NAME = 'office_submission' AND COLUMN_NAME = 'type')
        OR TABLE_NAME IN ('residential_facility', 'hostel_details', 'bank_accounts'))
 ORDER BY TABLE_NAME, ORDINAL_POSITION;
