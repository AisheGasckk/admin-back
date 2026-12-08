-- =====================================================================
-- AISHE portal - Scholarships and Fellowships (2026-12-09)
--
-- HOW TO RUN: Hostinger -> phpMyAdmin -> click your database on the left
-- -> SQL tab -> paste this whole file -> Go. Run it BEFORE deploying the code.
--
-- Safe: only creates two NEW tables. No existing table or row is changed
-- (category_master and student_enrollment are not touched).
-- Running it twice does no harm.
-- =====================================================================

-- "Whether Institution maintains scholarships / fellowships data".
CREATE TABLE IF NOT EXISTS scholarship_status (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  academic_year VARCHAR(20) NOT NULL,
  type          VARCHAR(20) NOT NULL COMMENT 'scholarship, fellowship',
  maintained    TINYINT(1)  NOT NULL COMMENT '1 = Yes, 0 = No',
  updated_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_scholarship_status (academic_year, type)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Student numbers: one row for each line of the table and each category column.
-- The "Total" column on screen is not stored (General + SC + ST + OBC).
CREATE TABLE IF NOT EXISTS scholarship_counts (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  academic_year VARCHAR(20)  NOT NULL,
  type          VARCHAR(20)  NOT NULL COMMENT 'scholarship, fellowship',
  student_group VARCHAR(10)  NOT NULL COMMENT 'TOTAL, PWBD, MUSLIM, OTHER',
  category      VARCHAR(10)  NOT NULL COMMENT 'GEN, EWS, SC, ST, OBC',
  male          INT UNSIGNED NOT NULL DEFAULT 0,
  female        INT UNSIGNED NOT NULL DEFAULT 0,
  transgender   INT UNSIGNED NOT NULL DEFAULT 0,
  updated_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_scholarship_counts (academic_year, type, student_group, category)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
