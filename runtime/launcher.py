"""Open the local workbench, including when the preferred port is occupied."""
import errno
import hashlib
import json
import os
import sys
import threading
import urllib.request
import webbrowser
from pathlib import Path

def identity(root):
    h=hashlib.sha256(str(root.resolve()).encode())
    for pattern in ('*.py','static/*.js','static/*.html','static/*.css','skills/*.py'):
        for p in sorted(root.glob(pattern)):
            h.update(p.read_bytes())
    return h.hexdigest()

def start(app):
    configured=bool(os.getenv('OPENAI_API_KEY'))
    def announce(port):
        url=f'http://127.0.0.1:{port}'
        print('款款已就绪，浏览器地址为 '+url,flush=True)
        if '--no-browser' not in sys.argv:threading.Timer(.2,webbrowser.open,args=(url,)).start()
    previous=app.ROOT/'.last-port'
    try:ports=[int(previous.read_text()),app.PORT]
    except (OSError,ValueError):ports=[app.PORT]
    client=urllib.request.build_opener(urllib.request.ProxyHandler({}))
    for port in dict.fromkeys(ports):
        if not 1<=port<=65535:continue
        try:
            with client.open(f'http://127.0.0.1:{port}/api/status',timeout=.5) as response:
                data=json.loads(response.read(8192))
            if data.get('build')==app.BUILD and data.get('configured')==configured:
                announce(port);return
        except (OSError,ValueError,AttributeError):pass
    try:server=app.ThreadingHTTPServer(('127.0.0.1',app.PORT),app.Handler)
    except OSError as error:
        if error.errno!=errno.EADDRINUSE:raise
        server=app.ThreadingHTTPServer(('127.0.0.1',0),app.Handler)
        print('原端口正在使用，已自动选择可用端口。',flush=True)
    app.PORT=server.server_port
    try:previous.write_text(str(app.PORT))
    except OSError:pass
    announce(app.PORT)
    try:server.serve_forever()
    except KeyboardInterrupt:pass
    finally:server.server_close()
