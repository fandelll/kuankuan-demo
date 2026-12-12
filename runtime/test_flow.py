"""Exercise the distributed app over HTTP with its own temporary SQLite database."""
import json, os, socket, subprocess, sys, tempfile, time, unittest
from pathlib import Path
from urllib.request import Request, urlopen, build_opener, ProxyHandler
from urllib.error import HTTPError
import engine

ROOT=Path(__file__).resolve().parent
TITLE='早八通勤，把日常装好'
HTTP=build_opener(ProxyHandler({}))
class Flow(unittest.TestCase):
 def setUp(self):
  self.temp=tempfile.TemporaryDirectory()
  with socket.socket() as sock:sock.bind(('127.0.0.1',0));self.port=sock.getsockname()[1]
  self.url=f'http://127.0.0.1:{self.port}';self.s={};self.start_service()
 def start_service(self):
  env=dict(os.environ,PAGE_AGENT_PORT=str(self.port),PAGE_AGENT_DB=self.temp.name+'/test.sqlite3',OPENAI_API_KEY='')
  self.proc=subprocess.Popen([sys.executable,str(ROOT/'app.py'),'--no-browser'],env=env,stdout=subprocess.DEVNULL)
  for i in range(100):
   try:
    with HTTP.open(self.url+'/api/status',timeout=1) as r:self.assertFalse(json.load(r)['configured'])
    return
   except OSError:time.sleep(.03)
  self.fail('service did not start')
 def tearDown(self):
  self.proc.terminate();self.proc.wait();self.temp.cleanup()
 def call(self,op,**fields):
  data=dict(id=self.s.get('id'),revision=self.s.get('revision'),op=op,**fields)
  with HTTP.open(Request(self.url+'/api/run',data=json.dumps(data).encode(),headers={'Content-Type':'application/json'})) as r:self.s=json.load(r)
  return self.s
 def test_main(self):
  self.call('start',sku='pack',mode='sample')
  self.call('edit',module=0,title=TITLE,text=self.s['versions'][-1]['blocks'][0][1])
  v2=self.s['versions'][-1]['blocks'];self.call('revise',questions='14 英寸电脑放得下吗？\n我的订单什么时候发货？')
  self.assertTrue(self.s['pending']);self.assertEqual(self.s['versions'][-1]['n'],2)
  self.assertEqual(self.s['versions'][-1]['blocks'],v2)
  with self.assertRaises(HTTPError):self.call('approve')
  self.call('resume',material='隔层净尺寸待确认，电脑是14英寸');self.assertTrue(self.s['pending'])
  self.proc.terminate();self.proc.wait();self.start_service()
  with HTTP.open(self.url+'/api/run/'+self.s['id']) as r:self.s=json.load(r)
  self.assertTrue(self.s['pending'])
  self.call('resume',material='隔层净尺寸：32 × 23 × 2 cm；开口净宽：31 cm')
  v3=self.s['versions'][-1]['blocks']
  self.assertIsNone(self.s['pending']);self.assertEqual(self.s['versions'][-1]['n'],3)
  self.assertEqual([i for i in range(4) if v2[i]!=v3[i]],[3]);self.assertEqual(v3[0][0],TITLE)
  self.assertIn('32 × 23 × 2 cm',v3[3][1]);self.assertIn('31 cm',v3[3][1]);self.assertNotIn('订单',v3[3][1])
  self.call('approve');self.assertEqual(self.s['approval'],3)
  print('V2 → V3: 首屏、细节、商品规格逐字相同；变更项：选购提示。',v3[3],flush=True)
  self.proc.terminate();self.proc.wait();self.start_service()
  with HTTP.open(self.url+'/api/run/'+self.s['id']) as r:persisted=json.load(r)
  self.assertEqual(self.s,persisted)
 def test_skip(self):
  self.call('start',sku='pack',mode='sample');self.call('revise',questions='能放笔记本吗？');self.call('resume',skip=True);self.call('approve');self.assertEqual(self.s['approval'],1)
 def test_no_fake_model(self):
  with self.assertRaises(HTTPError) as ctx:self.call('start',sku='pack',mode='model')
  self.assertIn('OPENAI_API_KEY',ctx.exception.read().decode())
 def test_model_patch_scope(self):
  old=[[TITLE,'A'],['B','C'],['D','E'],['F','G']]
  bad=[['changed','changed'] for _ in old]
  self.assertEqual(engine.revision_blocks({},old,bad,[0,1,2,3]),old[:3]+bad[3:])
if __name__=='__main__':unittest.main(verbosity=2)
