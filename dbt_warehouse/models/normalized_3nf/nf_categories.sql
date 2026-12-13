-- 3NF Normalized Entity: Categories (eliminates transitive category_code -> category_l1 dependency)
SELECT DISTINCT
    category_id,
    category_code,
    split_part(category_code, '.', 1) AS category_l1,
    coalesce(nullif(split_part(category_code, '.', 2), ''), 'general') AS category_l2
FROM {{ source('lakehouse', 'raw_product_catalog') }}
WHERE category_id IS NOT NULL
QUALIFY row_number() OVER (PARTITION BY category_id ORDER BY category_code) = 1
