"""Mixed consultation benchmark. Fake model for integration; optional real single-call comparison."""
import base64,json,os,sys,tempfile,time
from pathlib import Path
from getpass import getpass

QUESTIONS=['这款灯有哪些亮度档位？','低温环境下能使用多久？','标称 18 厘米高度是怎么测量的？']
PAGE=['阅读灯','亮度有三档：低、中、高。','高度：18 厘米']
FACT='只有接通外置电源时，低温模式可连续使用 4 小时。'
METHOD='将灯臂完全伸直，从底座下沿量至灯头顶端。'

class Double:
    def __init__(self):self.calls=[]
    def __call__(self,role,c,image=None):
        self.calls.append(dict(role=role))
        if role=='page':return dict(sections=[dict(text=t,y=i*20) for i,t in enumerate(PAGE)])
        if role=='classify':return dict(rows=[dict(i=i,group=1 if q==QUESTIONS[0] else 0,topic=q,eid='') for i,q in enumerate(c['questions'])])
        if role=='plan':return dict(steps=['检查页面','核对其余资料','交付有依据的说明'])
        if role=='reply_check':return dict(relevant=True)
        if role=='topic_action':
            q=c['questions'][0]; available=c['available']
            seen={k:v for o in c['observations'] for k,v in o.get('evidence',{}).items()}
            target={QUESTIONS[0]:PAGE[1],QUESTIONS[1]:FACT,QUESTIONS[2]:METHOD}[q]
            ids=[k for k,v in seen.items() if target in v]
            if ids:return dict(action='verify',answer=target,sources=ids[:1])
            if q==QUESTIONS[2] and not any('missing' in o for o in c['observations']):
                bare=[k for k,v in seen.items() if PAGE[2] in v]
                if bare:return dict(action='verify',answer=PAGE[2],sources=bare)
            for action in ['read_page','read_material']:
                if action in available:return dict(action=action)
            return dict(action='ask',question=q)
        if role=='topic_check':return dict(ok=True,gap=c['questions'][0])
        if role=='topic_write':return dict(title='使用说明',body=('可使用 4 小时。' if c['answer']==FACT and 'findings' not in c else c['answer']))
        if role=='audit':return dict(ok=c['draft'][1]!='可使用 4 小时。',findings=['保留外置电源条件'])
        raise ValueError(role)

def main(root,live=False):
    if live and not os.getenv('OPENAI_API_KEY'):
        key=getpass('本机真实模型对照会产生 API 费用；输入密钥，回车退出：')
        if not key:raise SystemExit(2)
        os.environ['OPENAI_API_KEY']=key
    with tempfile.TemporaryDirectory() as temp:
        os.environ['PAGE_AGENT_DB']=temp+'/test.sqlite'
        sys.path.insert(0,str(root/'runtime'))
        import app,agent_loop
        if not live:app.OpenAIModel=agent_loop.OpenAIModel=Double
        image='data:image/png;base64,'+base64.b64encode((root/'lamp.png').read_bytes()).decode()
        def start():
            return app.change(dict(op='import',name='阅读灯',mode='model',originalArt=True,images=[image],facts=FACT))
        def act(s,op,**kw):return app.change(dict(id=s['id'],revision=s['revision'],op=op,**kw))
        def batch(s,qs):return act(s,'revise',questions='\n'.join(qs*3),agentBatch=True,newBatch=True)
        starttime=time.monotonic()
        s=batch(start(),QUESTIONS)
        byq={q:i['status'] for i in s['issueTasks'] for q in i['questions']}
        expected=dict(zip(QUESTIONS,['covered','drafted','waiting']))
        print('真实 API 模型对照' if live else '替身模型集成回归，不调用 API')
        print('三题决策',json.dumps(byq,ensure_ascii=False))
        print('决策正确数',sum(byq.get(q)==v for q,v in expected.items()),'/ 3')
        first=s['versions'][-1]['blocks'][3][1]
        print('首轮修订',first,'耗时秒',round(time.monotonic()-starttime,2),'tokens',sum(m.get('usage',{}).get('total_tokens',0) for m in s.get('modelCalls',[])))
        if live:
            model=agent_loop.OpenAIModel()
            t=time.monotonic()
            baseline=model('baseline',dict(questions=QUESTIONS*3,product='阅读灯',facts=[FACT]),image)
            print('单次提示词对照（相同原图、咨询和商家资料）',json.dumps(baseline,ensure_ascii=False),'耗时秒',round(time.monotonic()-t,2),'tokens',model.calls[-1]['usage'].get('total_tokens'))
            rows={i.get('question'):i.get('status') for i in baseline.get('items',[]) if isinstance(i,dict)}
            print('Agent 分项输出',json.dumps(s['issueTasks'],ensure_ascii=False))
            print('单次提示词决策正确数',sum(rows.get(q)==v for q,v in expected.items()),'/ 3')
        assert byq==expected and '4' in first and '电源' in first and s['pending'], '混合批次决策或限定条件错误'
        if not live:assert any(e['action']=='replan' for e in s['trace'])
        s=act(s,'approve');assert s['approval'] and s['pending']
        s=act(s,'resume',material='暂时无法确认');assert not s['pending'] and s.get('deferredQuestion')
        prior_note=list(s['versions'][-1]['blocks'][3])
        prior_count=len(s['versions'])
        s=act(s,'resume',material=METHOD)
        latest=s['versions'][-1]
        checks={'已解除待答':not s['pending'],'已解除暂停':not s.get('deferredQuestion'),
                '已新增量法稿':len(s['versions'])==prior_count+1 and METHOD in latest['blocks'][3][1],
                '保留此前的说明':any(n['block']==prior_note for n in latest.get('otherNotes',[]))}
        print('补料后验收',json.dumps(checks,ensure_ascii=False),flush=True)
        if not all(checks.values()):
            raise ValueError('补料后未通过：'+json.dumps(dict(checks=checks,pending=s['pending'],deferred=s.get('deferredQuestion'),feedback=s.get('replyFeedback'),issues=s.get('issueTasks'),recent_actions=s['trace'][-12:]),ensure_ascii=False))
        s=act(s,'approve'); n=len(s['versions'])
        s=batch(s,[QUESTIONS[2]]);assert s['issueTasks'][0]['status']=='covered' and len(s['versions'])==n, '同款复用失败：'+json.dumps(s['issueTasks'],ensure_ascii=False)
        other=batch(start(),[QUESTIONS[2]]);assert other['pending'] and len(other['versions'])==1
        print('通过：部分出稿与确认、暂停恢复、多处说明、同款再次咨询、独立商品隔离。')
