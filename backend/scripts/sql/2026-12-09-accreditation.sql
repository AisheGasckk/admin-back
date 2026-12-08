-- =====================================================================
-- AISHE portal - Accreditation (2026-12-09)
--
-- HOW TO RUN: Hostinger -> phpMyAdmin -> click your database on the left
-- -> SQL tab -> paste this whole file -> Go. Run it BEFORE deploying the code.
--
-- Safe: only creates two NEW tables. No existing table or row is changed.
-- Running it twice does no harm.
-- =====================================================================

-- "Whether Institution accredited", one answer per academic year.
CREATE TABLE IF NOT EXISTS accreditation_status (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  academic_year VARCHAR(20) NOT NULL,
  accredited    TINYINT(1)  NOT NULL COMMENT '1 = Yes, 0 = No',
  updated_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_accreditation_year (academic_year)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Rows of the Accreditation Details table. Dropdown values are stored as text,
-- so the choices can change without changing this table.
CREATE TABLE IF NOT EXISTS accreditation_details (
  id             INT AUTO_INCREMENT PRIMARY KEY,
  academic_year  VARCHAR(20)  NOT NULL,
  body           VARCHAR(30)  NOT NULL COMMENT 'Accreditation Body',
  name           VARCHAR(255) NOT NULL,
  score_provided TINYINT(1)   NOT NULL COMMENT '1 = Yes, 0 = No',
  max_score      DECIMAL(8,2) NULL,
  score          DECIMAL(8,2) NULL,
  cycle          VARCHAR(10)  NOT NULL,
  status         VARCHAR(30)  NOT NULL,
  valid_until    DATE         NOT NULL COMMENT 'Date of Accreditation Validity',
  grade          VARCHAR(10)  NOT NULL,
  updated_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_accreditation_details (academic_year)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
