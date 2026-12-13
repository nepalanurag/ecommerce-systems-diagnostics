-- 3NF Normalized Entity: Products referencing nf_categories via category_id FK
SELECT
    product_id,
    category_id,
    lower(trim(brand)) AS brand,
    base_price,
    margin_pct
FROM {{ source('lakehouse', 'raw_product_catalog') }}
WHERE product_id IS NOT NULL
QUALIFY row_number() OVER (PARTITION BY product_id ORDER BY base_price DESC) = 1
