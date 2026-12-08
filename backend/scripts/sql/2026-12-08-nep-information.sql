-- =====================================================================
-- AISHE portal - NEP Information (2026-12-08)
--
-- HOW TO RUN: Hostinger -> phpMyAdmin -> click your database on the left
-- -> SQL tab -> paste this whole file -> Go. Run it BEFORE deploying the code.
--
-- Safe: only creates two NEW tables. No existing table or row is changed.
-- Running it twice does no harm.
-- =====================================================================

-- One Yes/No answer per section and academic year.
-- male / female / transgender are used by the 'skill' section only.
CREATE TABLE IF NOT EXISTS nep_information (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  academic_year VARCHAR(20)  NOT NULL,
  section       VARCHAR(20)  NOT NULL COMMENT 'skill, internship, apprenticeship',
  answer        TINYINT(1)   NOT NULL COMMENT '1 = Yes, 0 = No',
  male          INT UNSIGNED NOT NULL DEFAULT 0,
  female        INT UNSIGNED NOT NULL DEFAULT 0,
  transgender   INT UNSIGNED NOT NULL DEFAULT 0,
  updated_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_nep_section (academic_year, section)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Rows of the internship and apprenticeship tables.
CREATE TABLE IF NOT EXISTS nep_programmes (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  academic_year VARCHAR(20)  NOT NULL,
  section       VARCHAR(20)  NOT NULL COMMENT 'internship, apprenticeship',
  discipline    VARCHAR(3)   NOT NULL,
  credits       INT UNSIGNED NULL     COMMENT 'internship only',
  partner       VARCHAR(255) NULL     COMMENT 'apprenticeship only',
  male          INT UNSIGNED NOT NULL DEFAULT 0,
  female        INT UNSIGNED NOT NULL DEFAULT 0,
  transgender   INT UNSIGNED NOT NULL DEFAULT 0,
  updated_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_nep_programmes (academic_year, section)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
