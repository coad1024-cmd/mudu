ALTER TABLE eval_analytics_ingestion
  ADD COLUMN IF NOT EXISTS collector_http_status INTEGER;
