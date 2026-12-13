-- Star Schema Dimension: Users enriched with lifetime order metrics
WITH user_agg AS (
    SELECT
        user_id,
        count(*) AS lifetime_orders,
        round(sum(CASE WHEN payment_status IN ('captured', 'authorized') THEN amount_usd ELSE 0.0 END), 2) AS lifetime_spend_usd
    FROM {{ ref('nf_orders') }}
    GROUP BY user_id
)
SELECT
    md5(cast(u.user_id AS VARCHAR)) AS user_sk,
    u.user_id,
    u.first_seen_dt,
    u.primary_device_os,
    coalesce(a.lifetime_orders, 0) AS lifetime_orders,
    coalesce(a.lifetime_spend_usd, 0.0) AS lifetime_spend_usd,
    CASE
        WHEN coalesce(a.lifetime_spend_usd, 0) >= 800 THEN 'high_value'
        WHEN coalesce(a.lifetime_orders, 0) >= 2 THEN 'repeat'
        ELSE 'standard'
    END AS user_segment
FROM {{ ref('nf_users') }} u
LEFT JOIN user_agg a
  ON u.user_id = a.user_id
