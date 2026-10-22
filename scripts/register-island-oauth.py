"""Register the Island app callback (or --admin); preserve other clients and secrets."""
from pathlib import Path
import json
import os
import shutil
import subprocess
import time
import sys

path=Path('/etc/joyhouse-cloud.env')
lines=path.read_text().splitlines()
key='JOYHOUSE_OAUTH_CLIENTS_JSON='
matching=[(i,line[len(key):]) for i,line in enumerate(lines) if line.startswith(key)]
if len(matching)!=1: raise SystemExit('Expected exactly one existing OAuth client registry')
i,raw=matching[0]
clients=json.loads(raw)
admin = '--admin' in sys.argv
client_id = 'joyhouse-island-admin' if admin else 'joyhouse-island-web'
origin = 'https://joy-admin.joyhouse.chat' if admin else 'https://app.joyhouse.chat'
callback=origin+'/api/auth/joyhouse/callback'
if client_id in clients and clients[client_id] != [callback]:
    raise SystemExit('Conflicting Island registration; refusing to replace')
clients[client_id]=[callback]
# Validate using the installed service version and current environment, without printing secrets.
pid=subprocess.check_output(['systemctl','show','joyhouse-cloud','-p','MainPID','--value']).decode().strip()
for item in Path(f'/proc/{pid}/environ').read_bytes().split(b'\0'):
    if b'=' in item:
        k,v=item.split(b'=',1);os.environ[k.decode()]=v.decode()
os.environ['JOYHOUSE_OAUTH_CLIENTS_JSON']=json.dumps(clients,separators=(',',':'))
from joyhouse_market.config import MarketConfig
config=MarketConfig.from_env()
assert config.oauth_clients[client_id]==(callback,)
backup=Path('/var/backups/island')/f'joyhouse-cloud.env.{int(time.time())}'
shutil.copy2(path,backup);backup.chmod(0o600)
lines[i]=key+json.dumps(clients,separators=(',',':'))
temp=path.with_suffix('.env.island-next');temp.write_text('\n'.join(lines)+'\n');temp.chmod(0o600);temp.replace(path)
try:
    subprocess.run(['systemctl','restart','joyhouse-cloud'],check=True)
except Exception:
    shutil.copy2(backup,path);subprocess.run(['systemctl','restart','joyhouse-cloud'],check=True);raise
print('Island callback registered; existing clients preserved:', ', '.join(clients))
print('Protected backup:',backup)
