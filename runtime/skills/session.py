"""Product-scoped task state, persisted inside the existing optimistic transaction."""
import copy
import unicodedata
import engine as E
from .verify import verify
from .revise import revise

def question_key(text):
    # Preserve numbers, units, operators and variant names when matching.
    return unicodedata.normalize('NFKC',text).strip().rstrip('?？').strip()


def saved_page_answer(state, questions, notes):
    asked={question_key(q) for q in questions}
    for version in reversed(state['versions']):
        if not version.get('approved') and version['n']!=state.get('approval'):
            continue
        for record in version.get('answeredQuestions',[]):
            if record['block'] not in notes or not asked.issubset({question_key(q) for q in record['questions']}):
                continue
            block=record['block']
            key='P'+str(notes.index(block)+1)
            return dict(status='covered',citations=[key],quotes={key:'：'.join(block)},answer=block[1])
    return None


def select_question(s):
    tasks=s['issueTasks']
    waiting=next((i for i in tasks if i['status']=='waiting'),None)
    paused=next((i for i in tasks if i['status']=='paused'),None)
    current=waiting or paused
    s['activeIssue']=current['topic'] if current else None
    s['pending']=waiting['question'] if waiting else None
    s.pop('deferredQuestion',None)
    if paused and not waiting:s['deferredQuestion']=paused['question']
    if current:
        s['focus']=current['questions']
        if current.get('conflict'):s['numericConflict']=current.pop('conflict')

def run(s, model, resumed=False, reply=None):
    def call(role,ctx):
        E.record(s,'调用模型',role)
        return model(role,ctx)
    def log(action,result):E.record(s,action,result)
    try:
        if not resumed:
            selected=set(s['focus']); topics={}
            for group in s.get('groups',[]):
                for row in group:
                    if row['q'] in selected:topics.setdefault(row['topic'],[]).append(row['q'])
            if not topics:topics={q:[q] for q in s['focus']}
            numbered=list(topics)
            plan=call('plan',dict(task='逐项核对疑问，提出可执行计划。可返回 order（主题名称列表）指定优先顺序。',topics=numbered))
            steps=plan.get('steps')
            if not isinstance(steps,list) or not steps or not all(isinstance(v,str) for v in steps):raise ValueError('模型计划格式无效')
            order=plan.get('order',[])
            if not isinstance(order,list):order=[]
            names=list(dict.fromkeys([k for k in order if isinstance(k,str) and k in topics]+numbered))
            s['agent_plan']=dict(steps=steps[:5],completed=[])
            log('更新计划',' → '.join(steps[:5]))
            backlog=[i for i in s.get('issueTasks',[]) if i['status'] in ('paused','waiting') and i['topic'] not in names]
            for i in backlog:i['status']='paused'
            s['issueTasks']=[dict(topic=k,questions=topics[k],status='new') for k in names]+backlog
        facts={k:v for k,v in E.facts(s).items() if not v.startswith('参考截图')}
        visible={r.get('eid') for page in s.get('screenText',[]) for r in page}
        latest=s['versions'][-1]
        notes=[latest['blocks'][3]]+[entry['block'] for entry in latest.get('otherNotes',[])]
        # An exact quote already in the current page can serve as page evidence.
        for key,value in facts.items():
            quote=value.removeprefix('商家补充：')
            if quote and any(quote in block[1] for block in notes):visible.add(key)
        for n,block in enumerate(notes):
            if block[1]:
                key='P'+str(n+1)
                facts[key]='：'.join(block)
                visible.add(key)
        pools={'read_page':{k:v for k,v in facts.items() if k in visible},
               'read_material':{k:v for k,v in facts.items() if k not in visible}}
        drafted=[]
        for item in s['issueTasks']:
            if item['status']!='new':continue
            if resumed and reply and item['topic']==s.get('activeIssue'):
                text,eid=reply
                # Relevance was checked before entry. Verify sufficiency against this
                # question; the topic label alone is never evidence of a product fact.
                proof=call('topic_check',dict(questions=item['questions'],answer=text,facts={eid:text}))
                log('核实依据',item['topic']+' · '+eid)
                if proof.get('ok') is True:
                    result=dict(status='ready',citations=[eid],quotes={eid:text},answer=text,verbatim=text if len(text)>=12 and not text.startswith(("是的","对的","没错")) else None)
                else:
                    result=dict(status='waiting',question=proof.get('gap') or item['questions'][0])
            else:
                result=saved_page_answer(s,item['questions'],notes)
                if result:
                    log('复用已确认说明',item['topic'])
                else:
                    result=verify(item['topic'],item['questions'],pools,call,log,s['agent_plan']['steps'])
            item.update(result)
            if item['status']=='ready':
                item.update(revise(s,item,call,log))
            if item['status']=='drafted':drafted.append(item)
            if resumed and item['status']=='waiting':item['status']='paused'
            if item['status'] in ('covered','drafted'):s['agent_plan']['completed'].append(item['topic'])
            log('单项核对',item['topic']+' · '+{'covered':'原页已说明','drafted':'已生成修订','waiting':'需要核实','paused':'等待补充','blocked':'复核未通过'}[item['status']])
        if drafted:
            blocks=copy.deepcopy(latest['blocks'])
            blocks[3]=drafted[-1]['block']
            E.make_version(s,blocks,'根据商品依据补充说明')
            s['versions'][-1]['answeredQuestions']=[dict(questions=i['questions'][:],block=i['block'][:]) for i in drafted]
            s['versions'][-1]['citedText']={k:v for i in drafted for k,v in i['quotes'].items()}
            s['versions'][-1]['citations']=list(dict.fromkeys(k for i in drafted for k in i['citations']))
            s['draftItems']=drafted
        select_question(s)
        log('ask' if s['pending'] else 'finish',s['pending'] or '本轮核对已结束')
    finally:s.setdefault('modelCalls',[]).extend(model.calls)
