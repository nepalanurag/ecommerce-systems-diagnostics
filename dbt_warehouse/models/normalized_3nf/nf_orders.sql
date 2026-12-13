-- 3NF Normalized Entity: Orders referencing nf_users via user_id FK
SELECT
    order_id,
    user_id,
    user_session,
    dt AS order_dt,
    event_ts_parsed,
    schema_version,
    category_l1,
    price_tier,
    payment_gateway,
    payment_status,
    amount_usd,
    payment_latency_ms,
    shipping_tier,
    fulfillment_warehouse,
    experiment_variant
FROM {{ source('lakehouse', 'raw_orders_curated') }}
