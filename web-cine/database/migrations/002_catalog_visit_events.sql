CREATE TABLE IF NOT EXISTS catalog_visit_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  event_date DATE NOT NULL,
  page_key VARCHAR(32) NOT NULL,
  visitor_hash CHAR(64) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_catalog_visit_day_page_visitor (event_date, page_key, visitor_hash),
  KEY idx_catalog_visit_date_page (event_date, page_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
