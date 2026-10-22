"""Run as root on the deployment server. Creates only Island-owned resources.
Secrets are generated remotely, saved mode 0600, and never printed.
"""
import os
from pathlib import Path
import secrets
import subprocess

def run(*args, **kw):
    return subprocess.run(args, check=True, **kw)

if os.geteuid() != 0:
    raise SystemExit('Run as root on the server')
if subprocess.run(['id', '-u', 'island'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode:
    run('useradd', '--system', '--home-dir', '/var/lib/island', '--create-home', '--shell', '/usr/sbin/nologin', 'island')
for directory in ['/etc/island', '/opt/island/releases', '/var/lib/island/core-assets', '/var/lib/island/assets', '/var/lib/island/tmp', '/var/backups/island', '/var/www/island-web']:
    Path(directory).mkdir(parents=True, exist_ok=True)
os.chmod('/etc/island', 0o700)
os.chmod('/var/backups/island', 0o700)
run('chown', '-R', 'island:island', '/var/lib/island')
env = Path('/etc/island/island.env')
if not env.exists():
    existing = subprocess.check_output(['runuser', '-u', 'postgres', '--', 'psql', '-Atc', "SELECT rolname FROM pg_roles WHERE rolname='island_app' UNION ALL SELECT datname FROM pg_database WHERE datname='island_prod'"]).decode().strip()
    if existing:
        raise SystemExit('Existing Island database/role found without environment; stop instead of replacing credentials')
    password = secrets.token_hex(32)
    sql = "CREATE ROLE island_app LOGIN PASSWORD '" + password + "';\nCREATE DATABASE island_prod OWNER island_app;\nREVOKE ALL ON DATABASE island_prod FROM PUBLIC;\n"
    run('runuser', '-u', 'postgres', '--', 'psql', '-v', 'ON_ERROR_STOP=1', input=sql.encode(), stdout=subprocess.DEVNULL)
    fd = os.open(env, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'w') as f:
        f.write('NODE_ENV=production\nHOST=127.0.0.1\nPORT=3001\nPUBLIC_ORIGIN=https://app.joyhouse.chat\nDEV_AUTH_ENABLED=false\nADMIN_ORIGINS=https://joy-admin.joyhouse.chat\nADMIN_DEV_SUBJECTS=\nJOYHOUSE_AUTH_ORIGIN=https://auth.joyhouse.chat\nJOYHOUSE_OAUTH_CLIENT_ID=joyhouse-island-web\nCORE_ASSETS_DIR=/var/lib/island/core-assets\nDATABASE_URL=postgresql://island_app:' + password + '@127.0.0.1:5432/island_prod\n')
    print('Created dedicated Island database, role and protected environment')
else:
    print('Using existing Island environment; credentials unchanged')
