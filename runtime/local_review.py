"""Offline evidence checks for a batch of merchant questions."""
import re

import evidence
import intake
import engine as E
from copy import deepcopy

# (field words, a usable answer). Unknown fields require a model or a later manual review.
FIELDS = {
    '容量': (r'容量|容积', r'\d+(?:\.\d+)?\s*(?:毫升|升|ml|L)(?![a-z])'),
    '重量': (r'重量|净重|毛重', r'\d+(?:\.\d+)?\s*(?:千克|公斤|毫克|克|kg|mg|g)(?![a-z])'),
    '洗护说明': (r'洗护|洗涤', r'手洗|机洗|干洗|洗衣袋|轻柔程序'),
    '收纳说明': (r'收纳|存放', r'叠放|平放|悬挂|挂放|卷起'),
    '面料成分': (r'成分|面料', r'聚酯|氨纶|棉|羊毛|尼龙|亚麻'),
}
def unavailable(text):
    return evidence.unavailable(text) or bool(re.search(r'没称|没秤|未称|没量|没测|待测|不清楚|不确定|不知道',text))

def select(s):
    tasks=s['localTopics']
    active=next((t for t in tasks if t['state']=='waiting'),None)
    paused=next((t for t in tasks if t['state']=='paused'),None)
    s['pending']=active['questions'][0] if active else None
    s['deferredQuestion']=paused['questions'][0] if paused else None
    if active or paused:s['focus']=(active or paused)['questions']

def begin(s,rows):
    topics={}
    for row in rows:
        topics.setdefault(row['topic'],[]).append(row['q'])
    s['localTopics']=[dict(topic=k,questions=v,state='waiting') for k,v in topics.items()]
    select(s)

def resume(s,body):
    tasks=[t for t in s['localTopics'] if t['state'] in ('waiting','paused')]
    current=next((t for t in tasks if t['state']=='waiting'),tasks[0])
    reply=str(body.get('material','')).strip()
    if body.get('skip'):
        current['state']='skipped'
        E.record(s,'跳过','跳过当前问题')
        select(s)
        return
    if not reply:raise ValueError('请填写核实结果')
    clauses=[c.strip() for c in re.split(r'[，,；;。\n]',reply) if c.strip()]
    drafted=[]
    changed=False
    for task in tasks:
        topic=task['topic']
        words,answer=FIELDS.get(topic,(re.escape(topic),None))
        relevant=[c for c in clauses if re.search(words,c)]
        # Bare answers apply only to the current question.
        if not relevant and task is current and not any(
            re.search(FIELDS.get(t['topic'],(re.escape(t['topic']),None))[0],reply)
            for t in tasks if t is not task):
            relevant=[reply]
        if not relevant:continue
        text='，'.join(relevant)
        if unavailable(text):
            task['state']='paused';changed=True;continue
        if re.search(r'可能|好像|据说|猜|[？?]',text):continue
        if topic in ('容量','重量') and re.search(r'不是|并非',text):continue
        method=topic.endswith('测量方式')
        if method:
            valid=intake.merchant_measurement_reply(text)
        else:
            valid=bool(answer and re.search(answer,text,re.I))
        if not valid:continue
        # Avoid silently dropping a usage condition when splitting a compound reply.
        if len(tasks)==1:text=reply
        elif any(not any(re.search(FIELDS.get(t['topic'],(re.escape(t['topic']),None))[0],c)
                             for t in tasks) for c in clauses) and len(clauses)>1:
            continue
        task['state']='drafted';changed=True
        title='胸围测量方式' if method and any('胸围' in q for q in task['questions']) else topic
        if title=='胸围测量方式' and text=='平铺':text='胸围为衣服平铺时测得的单面宽度。'
        drafted.append(dict(block=[title,text],questions=task['questions']))
        s['facts'].append('商家补充：'+topic+'：'+text)
    if drafted:
        blocks=deepcopy(s['versions'][-1]['blocks'])
        blocks[3]=drafted[-1]['block']
        E.make_version(s,blocks,'按商家回复逐项补充商品说明')
        s['draftItems']=drafted;s['localReady']=True
        E.record(s,'draft','、'.join(i['block'][0] for i in drafted))
    if not changed:
        hint={'容量':'请提供实测容量及单位，例如升或毫升。','重量':'请提供实测重量及单位，例如克或千克。'}
        s['replyFeedback']=hint.get(current['topic'],'还缺少可核实的具体量法或商品事实。可以补充资料，也可以跳过这项。')
        E.record(s,'ask',s['replyFeedback'])
    else:E.record(s,'核对回复','已逐项记录商家确认或暂缓的内容')
    select(s)
