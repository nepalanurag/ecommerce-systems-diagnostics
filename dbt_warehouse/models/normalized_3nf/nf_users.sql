-- 3NF Normalized Entity: Users
SELECT
    user_id,
    min(dt) AS first_seen_dt,
    arg_max(device_os, event_ts_parsed) AS primary_device_os
FROM {{ source('lakehouse', 'raw_orders_curated') }}
GROUP BY user_id
