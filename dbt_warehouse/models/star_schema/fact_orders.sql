-- Star Schema Fact: Order Transactions joined to dim_users and dim_date
SELECT
    md5(o.order_id) AS order_sk,
    o.order_id,
    u.user_sk,
    d.date_key,
    o.order_dt,
    o.category_l1,
    o.price_tier,
    o.payment_gateway,
    o.payment_status,
    o.amount_usd,
    o.payment_latency_ms,
    o.shipping_tier,
    o.fulfillment_warehouse,
    o.experiment_variant
FROM {{ ref('nf_orders') }} o
JOIN {{ ref('dim_users') }} u
  ON o.user_id = u.user_id
JOIN {{ ref('dim_date') }} d
  ON o.order_dt::DATE = d.full_date
