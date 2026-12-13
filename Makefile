.PHONY: setup generate pipeline lakehouse dbt-build query-tuning benchmark fault-eval test api frontend

PYTHON ?= .venv/bin/python
JAVA_HOME_MAC := /opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home

setup:
	uv venv --python 3.12 .venv
	uv pip install --python .venv/bin/python -e ".[dev]"

generate:
	JAVA_HOME=$(JAVA_HOME_MAC) $(PYTHON) -m spark_jobs.data_generator --rows 2500000 --days 28

pipeline:
	JAVA_HOME=$(JAVA_HOME_MAC) $(PYTHON) -m modeling.pipeline_runner

lakehouse:
	$(PYTHON) -m ingestion.order_log_generator --max-orders 45000
	$(PYTHON) -m ingestion.json_ingestor
	JAVA_HOME=$(JAVA_HOME_MAC) $(PYTHON) -m spark_jobs.flatten_lakehouse_etl

dbt-build:
	$(PYTHON) -m dbt.cli.main build --project-dir dbt_warehouse --profiles-dir dbt_warehouse

query-tuning:
	$(PYTHON) -m benchmarks.query_tuning
	$(PYTHON) -m ingestion.observability

benchmark:
	JAVA_HOME=$(JAVA_HOME_MAC) $(PYTHON) -m spark_jobs.benchmark_optimizations

fault-eval:
	$(PYTHON) -m diagnostics.fault_injector

test:
	JAVA_HOME=$(JAVA_HOME_MAC) .venv/bin/pytest

api:
	.venv/bin/uvicorn app.api:app --reload --port 8000

frontend:
	cd app/frontend && npm run dev
