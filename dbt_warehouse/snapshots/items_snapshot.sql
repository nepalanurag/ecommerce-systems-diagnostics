{% snapshot items_snapshot %}

{{
    config(
      target_schema='main_snapshots',
      unique_key='product_id',
      strategy='check',
      check_cols=['base_price', 'price_tier'],
    )
}}

SELECT
    p.product_id,
    c.category_code,
    c.category_l1,
    p.brand,
    p.base_price,
    CASE
        WHEN p.base_price < 50 THEN 'low'
        WHEN p.base_price < 200 THEN 'mid'
        WHEN p.base_price < 600 THEN 'high'
        ELSE 'luxury'
    END AS price_tier
FROM {{ source('lakehouse', 'catalog_snapshot_feed') }} p
JOIN {{ ref('nf_categories') }} c
  ON p.category_id = c.category_id

{% endsnapshot %}
