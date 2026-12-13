export interface IncidentWaterfall {
  expected_revenue_usd: number;
  actual_revenue_usd: number;
  total_delta_usd: number;
  volume_shift_usd: number;
  view_to_cart_shift_usd: number;
  cart_to_purchase_shift_usd: number;
  aov_shift_usd: number;
}

export interface IncidentCard {
  incident_id: string;
  classification: string;
  is_data_bug: boolean;
  severity: string;
  title: string;
  affected_slices: string[];
  onset_timestamp: string;
  detected_timestamp: string;
  min_fdr_q_value: number;
  max_cusum_stat: number;
  revenue_at_risk_usd: number;
  waterfall: IncidentWaterfall;
  telemetry_signals: Record<string, number>;
  recommended_action: string;
}

export interface SliceRow {
  slice_id: string;
  category_l1: string;
  price_tier: string;
  cusum_triggered: boolean;
  cusum_direction: string;
  cusum_onset_timestamp: string | null;
  cusum_detect_timestamp: string | null;
  cusum_max_stat: number;
  pelt_changepoints: string[];
  stouffer_z: number;
  p_value: number;
  fdr_q_value: number;
  fdr_significant: boolean;
}

export interface BrandSliceRow {
  brand_slice_id: string;
  category_l1: string;
  brand_clean: string;
  price_tier: string;
  mean_daily_sessions: number;
  baseline_conv_rate: number;
  monitoring_conv_rate: number;
  cusum_triggered: boolean;
  cusum_max_stat: number;
  onset_date: string | null;
  stouffer_z: number;
  fdr_q_value: number;
  fdr_significant: boolean;
}

export interface TelemetryHourRow {
  event_date: string;
  event_hour: number;
  total_events: number;
  duplicate_event_rate: number;
  null_category_rate: number;
  invalid_price_rate: number;
  contract_passed: boolean;
  flags: string[];
}

export interface LakehouseData {
  ingestion_dlq?: {
    run_timestamp?: string;
    files_processed?: number;
    total_records?: number;
    valid_records?: number;
    dlq_records?: number;
    dlq_rate?: number;
    dlq_spike_alert?: boolean;
    nosql_total_documents?: number;
    error_breakdown?: Record<string, number>;
  };
  observability?: {
    checked_at?: string;
    freshness_ok?: boolean;
    total_partition_days?: number;
    latest_partition_date?: string;
    latest_order_fail_rate?: number;
    latest_order_latency_ms?: number;
  };
  query_tuning?: {
    engine?: string;
    queries?: Array<{
      id: string;
      title: string;
      why_slow?: string;
      optimization: string;
      before_ms: number;
      after_ms: number;
      speedup_pct: number;
    }>;
  };
  postgres_tuning?: {
    queries?: Array<{
      id: string;
      title: string;
      before_ms: number;
      after_ms: number;
      before_buffers: number;
      after_buffers: number;
      speedup_pct: number;
    }>;
  };
  gharchive_spark?: {
    spark_master?: string;
    dataset?: string;
    files_ingested?: number;
    total_valid_events?: number;
    corrupt_records_quarantined?: number;
    distinct_actors?: number;
    distinct_repos?: number;
    bot_traffic_share?: number;
    etl_runtime_seconds?: number;
    benchmarks?: Array<{
      name: string;
      baseline_seconds: number;
      optimized_seconds: number;
      speedup_pct: number;
    }>;
  };
}

export interface TimePoint {
  timestamp: string;
  window_role: string;
  sessions: number;
  views?: number;
  cart_sessions?: number;
  purchase_sessions?: number;
  conv_actual: number;
  conv_pred: number;
  conv_lower: number;
  conv_upper: number;
  conv_z: number;
  cart_to_purchase_rate: number;
  view_to_cart_rate?: number;
  duplicate_event_rate: number;
  missing_category_rate: number;
  total_revenue: number;
}

export interface DetectorStats {
  precision: number;
  recall: number;
  f1_score: number;
  false_alarm_rate_per_slice_week: number;
  mean_time_to_detection_hours: number;
  true_positives: number;
  false_positives: number;
  false_negatives: number;
}

export interface RecentRunRow {
  run_id: string;
  run_timestamp: string;
  config_hash: string;
  monitoring_rows: number;
  calibration_z_mean: number;
  monitoring_z_mean: number;
  incidents_flagged: number;
  total_revenue_at_risk_usd: number;
}

export interface OverviewData {
  run_id: string | null;
  config_hash: string | null;
  spark_summary: {
    ingest?: { total_rows_ingested?: number };
    rollups?: { sessions?: number; hourly_slice_rows?: number; daily_brand_slice_rows?: number };
  };
  model_benchmarks: Array<{
    target: string;
    model_name: string;
    rmse: number;
    mae: number;
    conformal_coverage_90: number;
    mean_interval_width: number;
  }>;
  drift_summary: {
    train_end_date?: string;
    calibration_end_date?: string;
    monitoring_rows?: number;
    calibration_z_mean?: number;
    monitoring_z_mean?: number;
    monitoring_z_std?: number;
  };
  data_contracts: {
    total_rows?: number;
    passed?: boolean;
    duplicate_event_rate?: number;
    null_rate_category_code?: number;
    invalid_price_rate?: number;
    violations?: string[];
  };
  spark_benchmarks: Array<{
    name: string;
    baseline_seconds: number;
    optimized_seconds: number;
    speedup_pct: number;
    partition_filters_verified?: boolean;
    broadcast_exchange_verified?: boolean;
  }>;
  fault_benchmark: {
    precision?: number;
    recall?: number;
    f1_score?: number;
    false_alarm_rate_per_slice_week?: number;
    mean_time_to_detection_hours?: number;
    root_cause_accuracy?: number;
    true_positives?: number;
    false_positives?: number;
    false_negatives?: number;
  };
  detector_comparison?: Record<string, DetectorStats>;
  gharchive_spark?: LakehouseData["gharchive_spark"];
  recent_runs?: RecentRunRow[];
}

export function fmtUsd(val: number | undefined): string {
  if (val === undefined || Number.isNaN(val)) return "$0";
  const sign = val < 0 ? "-" : "";
  return `${sign}$${Math.abs(val).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
}
