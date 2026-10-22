"""Copy the existing live merchant configuration within the production host.

No keys leave the host or appear in output. Explicit user-approved sale prices:
1 CNY = 100 Credit, with 6/18/30 CNY packs. H5 needs separate product verification.
"""
from pathlib import Path
import datetime
import json
import os
import re
import shutil
import subprocess
import sys
import urllib.parse

if sys.argv[1:] != ["--apply"] or os.geteuid() != 0:
    raise SystemExit("Run as root with --apply on the Island production host")
pid = subprocess.check_output(
    ["systemctl", "show", "joyclaw-cloud-api-go", "-p", "MainPID", "--value"],
    text=True,
).strip()
env = dict(
    entry.split("=", 1)
    for entry in Path(f"/proc/{pid}/environ").read_text().split("\0")
    if "=" in entry
)
url = urllib.parse.urlparse(env["DATABASE_URL"])
query_env = os.environ.copy()
query_env.update(
    PGHOST=url.hostname,
    PGPORT=str(url.port or 5432),
    PGUSER=urllib.parse.unquote(url.username or ""),
    PGPASSWORD=urllib.parse.unquote(url.password or ""),
    PGDATABASE=url.path[1:],
    PGOPTIONS="-c default_transaction_read_only=on -c statement_timeout=5000",
)
result = subprocess.run(
    ["psql", "-XAt", "-v", "ON_ERROR_STOP=1", "-c",
     "SELECT row_to_json(c) FROM pay_configs c WHERE provider='wechat' AND is_active=true AND is_sandbox=false"],
    env=query_env, text=True, capture_output=True,
)
if result.returncode or len(result.stdout.strip().splitlines()) != 1:
    raise SystemExit("Expected exactly one active live merchant configuration")
c = json.loads(result.stdout)
if not (re.fullmatch(r"wx[A-Za-z0-9]{1,30}", c["app_id"] or "")
        and re.fullmatch(r"\d{6,32}", c["mch_id"] or "")
        and re.fullmatch(r"[A-Za-z0-9]{32}", c["api_key"] or "")):
    raise SystemExit("Existing merchant configuration is incomplete")
packs = [{"id": f"credit-{yuan}", "credits": yuan * 100, "amountFen": yuan * 100} for yuan in [6, 18, 30]]
updates = {
    "WECHAT_PAY_ENABLED": "true", "WECHAT_PAY_VERSION": "v2",
    "WECHAT_PAY_APP_ID": c["app_id"], "WECHAT_PAY_MCH_ID": c["mch_id"],
    "WECHAT_PAY_API_KEY": c["api_key"],
    "WECHAT_PAY_PACKS": "'" + json.dumps(packs, separators=(",", ":")) + "'",
    "WECHAT_PAY_H5_ENABLED": "false", "DEV_AUTH_ENABLED": "false",
}
backup = Path("/var/backups/island") / ("payment-config-" + datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%S%fZ"))
backup.mkdir(mode=0o700)
paths = [Path("/etc/island") / name for name in ["island.env", "island-admin.env"]]
for path in paths:
    shutil.copy2(path, backup / path.name)
    os.chmod(backup / path.name, 0o600)
for path in paths:
    lines = path.read_text().splitlines()
    keep = [line for line in lines if line.split("=", 1)[0].strip() not in updates]
    temporary = path.with_suffix(".env.credit-next")
    with open(temporary, "x", opener=lambda p, flags: os.open(p, flags, 0o600)) as output:
        output.write("\n".join(keep + [f"{k}={v}" for k, v in updates.items()]) + "\n")
    os.chmod(temporary, 0o600)
    os.replace(temporary, path)
print("Copied live V2 merchant configuration; Native enabled; H5 disabled.")
print("Packs: CNY 6/18/30 = Credit 600/1800/3000. Protected backup:", backup)
