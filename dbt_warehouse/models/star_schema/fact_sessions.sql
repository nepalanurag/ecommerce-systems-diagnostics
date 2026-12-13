-- Star Schema Fact: Hourly Funnel Rollups joined to dim_date
SELECT
    md5(cast(k.event_date AS VARCHAR) || '|' || cast(k.event_hour AS VARCHAR) || '|' || k.category_l1 || '|' || k.price_tier) AS session_fact_sk,
    d.date_key,
    k.event_date,
    k.event_hour,
    k.category_l1,
    k.price_tier,
    k.sessions,
    k.views,
    k.cart_sessions,
    k.purchase_sessions,
    round(k.total_revenue, 2) AS total_revenue_usd,
    k.view_to_cart_rate,
    k.cart_to_purchase_rate,
    k.session_conversion_rate
FROM {{ source('lakehouse', 'kpi_hourly_slice') }} k
JOIN {{ ref('dim_date') }} d
  ON k.event_date::DATE = d.full_date
