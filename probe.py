import base64
import json
import os
import sys
import tempfile
from datetime import datetime
from getpass import getpass
from pathlib import Path

def main(archive, root, offline=False):
    # Both the real probe and the reproducible integration check use app.change.
    with tempfile.TemporaryDirectory() as isolated:
        os.environ['PAGE_AGENT_DB']=str(Path(isolated)/'probe.sqlite')
        sys.path.insert(0,str(root/'runtime'))
        import app
        if offline:
            from fixture import install
            install(app)
        elif not os.getenv('OPENAI_API_KEY'):
            key=getpass('真实模型盲测会产生 API 费用。输入 OpenAI API Key（隐藏输入，回车退出）：').strip()
            if not key:return
            os.environ['OPENAI_API_KEY']=key
        report=archive.parent/('款款标签机测试-'+datetime.now().strftime('%Y%m%d-%H%M%S-%f')+'.txt')
        def log(message):
            print(message,flush=True)
            with report.open('a',encoding='utf8') as f:f.write(message+'\n')
        log('替身模型集成回归' if offline else '真实模型盲测（使用应用后端，模拟商品，独立数据库）')
        fact='使用标准纸架时，支持宽度为 18 至 42 毫米的标签纸。'
        queries='可以用多宽的标签纸？\n支持的标签宽度范围是多少？\n标签纸最窄和最宽分别是多少？\n我的订单发货了吗？'
        passed=0
        for case in ['原页已写','仅商家资料','缺少资料']:
            log('\n场景 · '+case)
            r=None
            try:
                image=(root/('with.png' if case=='原页已写' else 'without.png')).read_bytes()
                r=app.change(dict(op='import',mode='model',originalArt=True,name='桌面标签打印机',facts=fact if case=='仅商家资料' else '',images=['data:image/png;base64,'+base64.b64encode(image).decode()]))
                def act(op,**options):
                    old=len(r['trace'])
                    updated=app.change(dict(op=op,id=r['id'],revision=r['revision'],**options))
                    log(json.dumps(dict(actions=updated['trace'][old:],pending=updated['pending'],deferred=updated.get('deferredQuestion'),note=updated['versions'][-1]['blocks'][3],sources=updated['versions'][-1].get('citations')),ensure_ascii=False))
                    return updated
                def check(value,msg):
                    if not value:raise ValueError(msg)
                r=act('revise',questions=queries,agentBatch=True,newBatch=True,minimum=3)
                if case=='原页已写':
                    records=[v for v in r['groups'][1] if v.get('eid') and '42' in r['facts'][int(v['eid'][1:])-1]]
                    check(sum(v['count'] for v in records)==3 and not r['pending'] and len(r['versions'])==1,'未完整引用原页并保留原稿')
                else:
                    if case=='缺少资料':
                        check(r['pending'] and len(r['versions'])==1,'需要先追问')
                        r=act('resume',material='暂时不确定，还没有测过。')
                        check(r.get('deferredQuestion') and not r['pending'] and len(r['versions'])==1,'应暂停并保留原稿')
                        r=act('resume',material=fact)
                    version=r['versions'][-1]
                    check(not r['pending'] and not r.get('deferredQuestion') and len(r['versions'])==2 and fact in version['blocks'][3][1] and version.get('citations'),'应生成一份带引用且保留限定条件的草稿')
                passed+=1;log('通过')
            except Exception as exc:
                if r:
                    with app.connect() as db:
                        if db.execute("SELECT 1 FROM sqlite_master WHERE name='failed_actions'").fetchone():
                            for row in db.execute('SELECT events FROM failed_actions WHERE run_id=? ORDER BY rowid',(r['id'],)):log('失败前动作 '+row[0])
                log('未通过 · '+str(exc))
        log(f'{passed}/3 场景通过')
        print('报告已保存到',report)
        if passed<3:raise SystemExit(1)
