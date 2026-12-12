"""Run the kettle sample through the same backend as the local workbench."""
import base64
import getpass
import os
from pathlib import Path
import sys
import tempfile

here=Path(__file__).resolve().parent
sys.path.insert(0,str(here.parents[1]/'runtime'))
live='--live' in sys.argv
if live and not os.getenv('OPENAI_API_KEY'):
    key=getpass.getpass('此验证会调用真实模型。输入 API Key，回车退出：').strip()
    if not key:raise SystemExit(0)
    os.environ['OPENAI_API_KEY']=key

with tempfile.TemporaryDirectory() as temp:
    os.environ['PAGE_AGENT_DB']=temp+'/review.sqlite'
    import app
    s=app.change(dict(op='import',mode='model' if live else 'sample',originalArt=True,
        name='折叠手冲壶',images=['data:image/png;base64,'+base64.b64encode((here/'product.png').read_bytes()).decode()],
        facts=(here/'material.txt').read_text(encoding='utf8')))
    def act(op,**kw):
        global s
        s=app.change(dict(op=op,id=s['id'],revision=s['revision'],**kw))
    def notes():
        version=s['versions'][-1]
        return [n['block'][1] for n in version.get('otherNotes',[])]+[version['blocks'][3][1]]
    def require(ok,step):
        if not ok:raise SystemExit('未通过：'+step+'；当前状态 '+str((s.get('pending'),s.get('deferredQuestion'),notes())))
        print('通过 · '+step,flush=True)
    print('真实模型验证' if live else '本地规则验证',flush=True)
    act('revise',agentBatch=True,questions=(here/'questions.txt').read_text(encoding='utf8'))
    require(s['pending'] and not any(notes()),'信息不足时追问')
    act('resume',material='我喜欢蓝色')
    require(s['pending'] and not any(notes()),'无关答复保留原问题')
    if live:
        # Let the planner choose which missing fact to resolve first.
        weight=any(t in s['pending'] for t in ('重','克'))
        first,second=('空壶净重为 380 克。','实际容量为 2 升。') if weight else ('实际容量为 2 升。','空壶净重为 380 克。')
        act('resume',material=first)
        require(any(notes()) and s['pending'],'按计划处理第一项')
        act('resume',material='暂时无法确认')
    else:
        second='空壶净重为 380 克。'
        act('resume',material='容量 2 升，重量还没称')
    require(not s['pending'] and s.get('deferredQuestion') and sum(map(bool,notes()))==1,'已核实的一项出稿，另一项暂停')
    act('approve')
    act('resume',material=second)
    require(not s['pending'] and not s.get('deferredQuestion') and len(notes())==2,'恢复待答项并保留上一处修改')
    act('remove_note',target='current')
    act('approve')
    require(sum(map(bool,notes()))==1 and s['approval']==s['versions'][-1]['n'],'移除一处后确认剩余修订')
