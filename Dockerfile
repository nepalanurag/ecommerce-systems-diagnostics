FROM python:3.12-slim-bookworm

RUN apt-get update && apt-get install -y --no-install-recommends \
    openjdk-17-jre-headless \
    libgomp1 \
    curl \
    && rm -rf /var/lib/apt/lists/*

ENV JAVA_HOME=/usr/lib/jvm/java-17-openjdk-arm64
ENV JAVA_HOME_ALT=/usr/lib/jvm/java-17-openjdk-amd64
ENV PATH="/usr/lib/jvm/default-java/bin:${PATH}"
WORKDIR /workspace

COPY pyproject.toml ./
RUN pip install --no-cache-dir -e . && pip install --no-cache-dir "pyspark==3.5.3" "pandas<3.0.0"

COPY spark_jobs ./spark_jobs
COPY modeling ./modeling
COPY diagnostics ./diagnostics
COPY ingestion ./ingestion
COPY benchmarks ./benchmarks
COPY app ./app
EXPOSE 8000
CMD ["uvicorn", "app.api:app", "--host", "0.0.0.0", "--port", "8000"]
