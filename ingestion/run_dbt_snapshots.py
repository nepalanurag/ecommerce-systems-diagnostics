"""Execute sequential catalog snapshot batches for genuine dbt snapshot SCD Type 2 tracking."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import duckdb

from spark_jobs.config import DB_PATH, ROOT_DIR

DBT_DIR = ROOT_DIR / "dbt_warehouse"


def run_dbt_scd2_pipeline(db_path: Path = DB_PATH) -> None:
    """Run two catalog snapshot waves followed by full dbt build."""
    env_vars = {"ESD_DB_PATH": str(db_path)}

    # Wave 1: baseline catalog
    con = duckdb.connect(str(db_path))
    try:
        con.execute("CREATE OR REPLACE TABLE catalog_snapshot_feed AS SELECT * FROM raw_product_catalog")
        con.execute("DROP TABLE IF EXISTS main_snapshots.items_snapshot")
    finally:
        con.close()

    def _run_dbt(*args: str) -> None:
        import os

        merged_env = {**os.environ, **env_vars}
        subprocess.run(
            [sys.executable, "-m", "dbt.cli.main", *args, "--project-dir", str(DBT_DIR), "--profiles-dir", str(DBT_DIR)],
            check=True,
            env=merged_env,
        )

    _run_dbt("run", "--select", "nf_categories")
    _run_dbt("snapshot")

    # Wave 2: price updates on electronics/appliances (simulating vendor catalog repricing feed)
    con = duckdb.connect(str(db_path))
    try:
        con.execute(
            """
            UPDATE catalog_snapshot_feed
            SET base_price = round(base_price * 1.12, 2)
            WHERE category_code LIKE 'electronics.%' AND base_price BETWEEN 180 AND 550
            """
        )
    finally:
        con.close()

    _run_dbt("snapshot")
    _run_dbt("build")


if __name__ == "__main__":
    run_dbt_scd2_pipeline()
