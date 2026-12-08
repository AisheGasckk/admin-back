-- =====================================================================
-- AISHE portal - Infrastructure (2026-12-09)
--
-- HOW TO RUN: Hostinger -> phpMyAdmin -> click your database on the left
-- -> SQL tab -> paste this whole file -> Go. Run it BEFORE deploying the code.
--
-- Safe: only creates one NEW table. No existing table or row is changed.
-- Running it twice does no harm.
-- =====================================================================

-- One row for each item of the form and academic year. A new item on the AISHE
-- form needs only a code change, not a new column.
CREATE TABLE IF NOT EXISTS infrastructure_items (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  academic_year VARCHAR(20) NOT NULL,
  item          VARCHAR(40) NOT NULL COMMENT 'for example playground, library_books, iqac',
  available     TINYINT(1)  NULL COMMENT '1 = ticked or Yes, 0 = not ticked or No, NULL = number only item',
  value         DECIMAL(12,2) NULL COMMENT 'count or measure',
  updated_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_infrastructure_item (academic_year, item)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
