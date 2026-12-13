-- Star Schema Dimension: Calendar Date
WITH bounds AS (
    SELECT
        min(event_date)::DATE AS min_dt,
        max(event_date)::DATE AS max_dt
    FROM {{ source('lakehouse', 'kpi_hourly_slice') }}
),
spine AS (
    SELECT unnest(generate_series(min_dt, max_dt, INTERVAL 1 DAY))::DATE AS full_date
    FROM bounds
)
SELECT
    CAST(strftime(full_date, '%Y%m%d') AS INTEGER) AS date_key,
    full_date,
    dayofweek(full_date) AS day_of_week,
    dayofweek(full_date) IN (0, 6) AS is_weekend,
    weekofyear(full_date) AS week_num,
    month(full_date) AS month_num
FROM spine
