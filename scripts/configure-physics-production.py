"""Change only physics release flags; preserve payment/OAuth/AI credentials."""
from pathlib import Path
import os, sys
maintenance = '--maintenance' in sys.argv
for name in ['island.env', 'island-admin.env']:
    path = Path('/etc/island') / name
    updates = {'PHYSICS_ENABLED':'true', 'PHYSICS_MAX_ROOMS':'2',
               'PHYSICS_MAINTENANCE':'true' if maintenance else 'false',
               'DEV_AUTH_ENABLED':'false'}
    lines = [line for line in path.read_text().splitlines() if line.split('=',1)[0].strip() not in updates]
    temp = path.with_suffix('.env.physics-next')
    with open(temp, 'x', opener=lambda p,f: os.open(p,f,0o600)) as stream:
        stream.write('\n'.join(lines + [key+'='+value for key,value in updates.items()])+'\n')
    os.chmod(temp,0o600)
    os.replace(temp,path)
