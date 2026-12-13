-- Star Schema Dimension: Product Items sourced from real dbt snapshot SCD Type 2 history
SELECT
    dbt_scd_id AS item_sk,
    product_id,
    category_code,
    category_l1,
    lower(trim(brand)) AS brand,
    price_tier,
    base_price,
    dbt_valid_from AS valid_from,
    coalesce(dbt_valid_to, TIMESTAMP '9999-12-31 23:59:59') AS valid_to,
    dbt_valid_to IS NULL AS is_current
FROM {{ ref('items_snapshot') }}
