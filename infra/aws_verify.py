"""End-to-end AWS live verification: Terraform apply -> S3/DynamoDB/Glue/Athena -> Terraform destroy."""

from __future__ import annotations

import json
import os
import subprocess

import boto3

from spark_jobs.config import ROOT_DIR

TF_DIR = ROOT_DIR / "infra" / "terraform"


def _aws_env(region: str = "us-east-2") -> dict[str, str]:
    sess = boto3.Session(region_name=region)
    creds = sess.get_credentials().get_frozen_credentials()
    env = dict(os.environ)
    env["AWS_ACCESS_KEY_ID"] = creds.access_key
    env["AWS_SECRET_ACCESS_KEY"] = creds.secret_key
    if creds.token:
        env["AWS_SESSION_TOKEN"] = creds.token
    env["AWS_DEFAULT_REGION"] = region
    env["AWS_REGION"] = region
    return env


def _run_tf(args: list[str], env: dict[str, str]) -> str:
    cmd = [
        "/usr/local/bin/docker",
        "run",
        "--rm",
        "-e",
        "AWS_ACCESS_KEY_ID",
        "-e",
        "AWS_SECRET_ACCESS_KEY",
        "-e",
        "AWS_SESSION_TOKEN",
        "-e",
        "AWS_REGION",
        "-e",
        "AWS_DEFAULT_REGION",
        "-v",
        f"{TF_DIR}:/tf",
        "-w",
        "/tf",
        "hashicorp/terraform:1.9.8",
        *args,
    ]
    res = subprocess.run(cmd, env=env, check=True, capture_output=True, text=True)
    return res.stdout


def _run_py_in_container(script: str, env: dict[str, str]) -> str:
    cmd = [
        "/usr/local/bin/docker",
        "exec",
        "-i",
        "-e",
        f"AWS_ACCESS_KEY_ID={env['AWS_ACCESS_KEY_ID']}",
        "-e",
        f"AWS_SECRET_ACCESS_KEY={env['AWS_SECRET_ACCESS_KEY']}",
        "-e",
        f"AWS_SESSION_TOKEN={env.get('AWS_SESSION_TOKEN', '')}",
        "-e",
        f"AWS_REGION={env['AWS_REGION']}",
        "-e",
        f"AWS_DEFAULT_REGION={env['AWS_DEFAULT_REGION']}",
        "esd-api",
        "python",
        "-",
    ]
    res = subprocess.run(cmd, input=script, check=True, capture_output=True, text=True)
    return res.stdout


def main() -> None:
    region = "us-east-2"
    env = _aws_env(region)

    print("1/5 Applying Terraform stack in us-east-2...")
    _run_tf(["apply", "-auto-approve", f"-var=aws_region={region}"], env)
    outputs_raw = _run_tf(["output", "-json"], env)
    tf_out = {k: v["value"] for k, v in json.loads(outputs_raw).items()}
    bucket = tf_out["lakehouse_bucket_name"]
    ddb_table_name = tf_out["dynamodb_session_table_name"]
    glue_db = tf_out["glue_database_name"]
    wg_name = tf_out["athena_workgroup_name"]
    print(f"    Provisioned bucket={bucket}, ddb={ddb_table_name}, glue_db={glue_db}, wg={wg_name}")

    worker_script = f"""
import json, sqlite3, time
from datetime import UTC, datetime
from pathlib import Path
import boto3

region = {region!r}
bucket = {bucket!r}
ddb_table_name = {ddb_table_name!r}
glue_db = {glue_db!r}
wg_name = {wg_name!r}
lake_dir = Path("/workspace/data/lake")

s3 = boto3.client("s3", region_name=region)
ddb = boto3.resource("dynamodb", region_name=region)
glue = boto3.client("glue", region_name=region)
athena = boto3.client("athena", region_name=region)

uploaded_objects = 0
for p in sorted((lake_dir / "raw" / "order_logs").rglob("*.jsonl"))[:2]:
    key = f"raw/order_logs/{{p.parent.name}}/{{p.name}}"
    s3.upload_file(str(p), bucket, key, ExtraArgs={{"ServerSideEncryption": "AES256"}})
    uploaded_objects += 1

for p in sorted((lake_dir / "quarantine").glob("dt=*/*.jsonl"))[:2]:
    key = f"quarantine/{{p.parent.name}}/{{p.name}}"
    s3.upload_file(str(p), bucket, key, ExtraArgs={{"ServerSideEncryption": "AES256"}})
    uploaded_objects += 1

pq_files = sorted(
    (lake_dir / "curated" / "gharchive_events" / "dt=2024-11-15" / "event_type=PushEvent").glob("*.parquet")
)[:2]
for p in pq_files:
    key = f"curated/gharchive_events/dt=2024-11-15/event_type=PushEvent/{{p.name}}"
    s3.upload_file(str(p), bucket, key, ExtraArgs={{"ServerSideEncryption": "AES256"}})
    uploaded_objects += 1

scon = sqlite3.connect("/workspace/data/nosql/session_state.db")
docs = [json.loads(r[0]) for r in scon.execute("SELECT document_json FROM session_state LIMIT 100").fetchall()]
scon.close()

table = ddb.Table(ddb_table_name)
expires_at = int(time.time()) + 86400
with table.batch_writer() as batch:
    for d in docs:
        item = dict(d)
        item["expires_at"] = expires_at
        batch.put_item(Item=item)

sample = docs[0]
pk_item = table.get_item(
    Key={{"user_session": sample["user_session"], "event_date": sample["event_date"]}}
).get("Item")

glue.create_table(
    DatabaseName=glue_db,
    TableInput={{
        "Name": "gharchive_events",
        "TableType": "EXTERNAL_TABLE",
        "Parameters": {{"classification": "parquet", "EXTERNAL": "TRUE"}},
        "PartitionKeys": [
            {{"Name": "dt", "Type": "string"}},
            {{"Name": "event_type", "Type": "string"}},
        ],
        "StorageDescriptor": {{
            "Columns": [
                {{"Name": "event_id", "Type": "string"}},
                {{"Name": "event_hour", "Type": "int"}},
                {{"Name": "actor_id", "Type": "bigint"}},
                {{"Name": "actor_login", "Type": "string"}},
                {{"Name": "is_bot", "Type": "boolean"}},
                {{"Name": "repo_id", "Type": "bigint"}},
                {{"Name": "repo_name", "Type": "string"}},
                {{"Name": "push_commit_count", "Type": "bigint"}},
            ],
            "Location": f"s3://{{bucket}}/curated/gharchive_events/",
            "InputFormat": "org.apache.hadoop.hive.ql.io.parquet.MapredParquetInputFormat",
            "OutputFormat": "org.apache.hadoop.hive.ql.io.parquet.MapredParquetOutputFormat",
            "SerdeInfo": {{
                "SerializationLibrary": "org.apache.hadoop.hive.ql.io.parquet.serde.ParquetHiveSerDe"
            }},
        }},
    }},
)

def _run_athena(sql):
    q_id = athena.start_query_execution(
        QueryString=sql,
        QueryExecutionContext={{"Database": glue_db}},
        WorkGroup=wg_name,
    )["QueryExecutionId"]
    while True:
        status = athena.get_query_execution(QueryExecutionId=q_id)["QueryExecution"]
        state = status["Status"]["State"]
        if state in ("SUCCEEDED", "FAILED", "CANCELLED"):
            if state != "SUCCEEDED":
                raise RuntimeError(f"Athena query {{state}}: {{status['Status'].get('StateChangeReason')}}")
            return status
        time.sleep(1.5)

_run_athena("MSCK REPAIR TABLE gharchive_events")
q_status = _run_athena(\"\"\"
    SELECT is_bot, COUNT(*) AS push_events, SUM(push_commit_count) AS total_commits
    FROM gharchive_events
    WHERE dt = '2024-11-15' AND event_type = 'PushEvent'
    GROUP BY is_bot
    ORDER BY push_events DESC
\"\"\")
q_exec_id = q_status["QueryExecutionId"]
res_rows = athena.get_query_results(QueryExecutionId=q_exec_id)["ResultSet"]["Rows"]
parsed_rows = [[col.get("VarCharValue", "") for col in r["Data"]] for r in res_rows]
stats = q_status["Statistics"]

report = {{
    "verified_at": datetime.now(UTC).isoformat(),
    "aws_region": region,
    "s3_bucket": bucket,
    "s3_objects_uploaded": uploaded_objects,
    "dynamodb_table": ddb_table_name,
    "dynamodb_items_written": len(docs),
    "dynamodb_pk_get_verified": pk_item is not None,
    "glue_database": glue_db,
    "athena_workgroup": wg_name,
    "athena_query_execution_id": q_exec_id,
    "athena_data_scanned_bytes": stats.get("DataScannedInBytes"),
    "athena_engine_exec_ms": stats.get("EngineExecutionTimeInMillis"),
    "athena_query_results": parsed_rows,
}}
Path("/workspace/artifacts/aws_live_verification.json").write_text(json.dumps(report, indent=2))
print(json.dumps(report, indent=2))
"""

    cleanup_script = f"""
import boto3
region = {region!r}
bucket = {bucket!r}
glue_db = {glue_db!r}
glue = boto3.client("glue", region_name=region)
s3 = boto3.client("s3", region_name=region)
try:
    glue.delete_table(DatabaseName=glue_db, Name="gharchive_events")
except Exception:
    pass
try:
    paginator = s3.get_paginator("list_object_versions")
    for page in paginator.paginate(Bucket=bucket):
        objs = [
            {{"Key": o["Key"], "VersionId": o["VersionId"]}}
            for o in page.get("Versions", []) + page.get("DeleteMarkers", [])
        ]
        if objs:
            s3.delete_objects(Bucket=bucket, Delete={{"Objects": objs}})
except Exception:
    pass
"""

    try:
        print("2/5 Running S3 upload, DynamoDB write/read, Glue table, and Athena SQL inside Docker...")
        out = _run_py_in_container(worker_script, env)
        print(out)
    finally:
        print("3/5 Emptying S3 & Glue table and running terraform destroy...")
        try:
            _run_py_in_container(cleanup_script, env)
        except subprocess.CalledProcessError as exc:
            print(f"    Cleanup warning: {exc}")
        _run_tf(["destroy", "-auto-approve", f"-var=aws_region={region}"], env)
        print("    AWS teardown complete.")


if __name__ == "__main__":
    main()
