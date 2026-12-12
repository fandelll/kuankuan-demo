import copy, json, os, secrets, sqlite3, sys, threading, webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse
from urllib.parse import urlsplit
import engine as E
import intake
import restoration
import evidence
import local_review
from skills import session
from agent_loop import OpenAIModel

ROOT=Path(__file__).resolve().parent
DB=Path(os.getenv('PAGE_AGENT_DB',str(ROOT/'studio.sqlite3')))
import launcher
BUILD=launcher.identity(ROOT)
PORT=int(os.getenv('PAGE_AGENT_PORT','8765'))
def connect():
 c=sqlite3.connect(DB);c.execute('CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, payload TEXT NOT NULL)');return c
def load(rid):
 with connect() as c:r=c.execute('SELECT revision,payload FROM runs WHERE id=?',(rid,)).fetchone()
 if not r:raise ValueError('找不到该任务')
 state=json.loads(r[1])
 legacy='现有答复仍未确认商品事实。请提供实测结果或选择跳过。'
 for field in ('pending','deferredQuestion'):
  if state.get(field)==legacy and state.get('focus'):
   state[field]=state['focus'][0]
   if field=='pending':state['replyFeedback']='上次回复缺少这项问题所需的核实信息。'
 if state.get('demo')=='izzue':state['mode']='sample'
 return r[0],state
def view(rid,rev,s):return dict(s,id=rid,revision=rev)
def izzue_sample(platform):
 image='data:image/jpeg;base64,'+E.base64.b64encode((ROOT/'assets/izzue-original.jpg').read_bytes()).decode()
 s=E.start('upload',image,'','','model')
 facts=['品牌：i.t · IZZUE','品名：开衫毛衣','面料：99.2% 聚酯纤维、0.8% 氨纶','尺码：M 至 3XL','尺码表：2XL 胸围一栏为 58，原表未注明量法。']
 facts.extend(['洗护说明：请装入洗衣袋，选择轻柔程序。', '收纳说明：晾干后叠放收纳。'])
 s.update(name='IZZUE 针织开衫',demo='izzue',sku='imported',mode='sample',originalArt=True,
          platform=platform, originalImages=[image],image='',hero='',facts=facts,
          screenText=[[{'text':facts[4],'eid':'E5','y':100*7562/20476}]],goal='核对尺码表的测量方式')
 E.make_version(s,[[s['name'],''],['原始详情页',''],['商品规格','\n'.join(facts)],['选购说明','']],'导入开衫原始详情长图')
 E.record(s,'导入样例','已载入开衫原图与尺码表。')
 return s

ground_sessions={}
ground_lock=threading.Lock()
ground_labels={'read_page','read_material','核实依据','单项核对','更新计划','read_facts','inspect_image','search','draft','audit','replan','ask','finish','工具反馈'}
def ground_actions(trace,start):
 return [row['action'] for row in trace[start:] if row['action'] in ground_labels]

def local_consultations(state, raw):
 from collections import Counter
 import re
 groups=[[],[],[],[]]
 public={line.get('eid') for page in state.get('screenText',[]) for line in page}
 version=state['versions'][-1]
 visible_note='\n'.join([version['blocks'][3][1]]+[n['block'][1] for n in version.get('otherNotes',[])])
 specs=[
  ('测量方式',r'怎么量|怎么测|量法|平铺|单面|整圈|绕一圈',r'平铺|两侧腋下|绕一圈|周长|单面'),
  ('面料成分',r'面料|成分',r'(面料|成分).*?(聚酯|棉|羊毛|尼龙|氨纶|亚麻)'),
  ('洗护说明',r'机洗|洗衣袋|轻柔程序|怎么洗',r'洗护说明[：:]'),
  ('收纳说明',r'收纳|叠放|挂起来|怎么放',r'收纳说明[：:]'),
  ('容量',r'容量|多少升|几升|多少毫升',r'容量.{0,12}\d+\s*(升|毫升|[lL]|ml)'),
  ('重量',r'多重|重量|多少克',r'(净重|重量).{0,12}\d+\s*(克|公斤|kg|g)')]
 for q,count in Counter(raw.splitlines()).items():
  item=dict(q=q,count=count,topic=q,eid='')
  category=3
  if re.search(r'我的订单|催发货|单号|宽松一点|适合我',q):category=2
  else:
   for name,pattern,answer in specs:
    if not re.search(pattern,q):continue
    sizes=re.findall(r'(?<![A-Za-z0-9])(?:\d?XL|XS|S|M|L)(?![A-Za-z0-9])',q,re.I)
    nums=re.findall(r'\d+(?:\.\d+)?',re.sub(r'\d?XL','',q,flags=re.I)) if name=='测量方式' else []
    terms=sizes+nums
    item['topic']=' '.join(terms+[name])
    category=0
    for i,f in enumerate(state['facts'],1):
     if not all(t.lower() in f.lower() for t in terms):continue
     eid='E'+str(i)
     if re.search(answer,f,re.I) and not re.search(r'未注明|待确认|不确定|未知|未核实|是否|[？?]',f):
      item['eid']=eid
      if eid in public or f.removeprefix('商家补充：').split('：')[-1] in visible_note:category=1
      break
     if terms and not item['eid'] and eid in public:item['eid']=eid
    break
  groups[category].append(item)
 return groups

def organize_consultations(s,body):
 raw='\n'.join(q.strip() for q in body['questions'].splitlines() if q.strip())
 if not raw or len(raw)>60000 or len(set(raw.splitlines()))>300:raise ValueError('请导入至多 300 个不同问题，合计不超过 60000 字。')
 if s['mode']=='model':
  model=OpenAIModel()
  E.record(s,'整理咨询','开始按本批客服记录归并问题')
  groups=intake.classify(s,raw,model)
  s.setdefault('modelCalls',[]).extend(model.calls)
 else:groups=local_consultations(s,raw)
 # Baseline: the average topic share in this batch; compare exact fractions.
 totals={}
 for group in groups:
  for row in group:
   topic=row['topic']
   totals[topic]=totals.get(topic,0)+row['count']
 size=len(raw.splitlines())
 kinds=len(totals)
 focus=[]
 for group in ((groups[0],groups[1],groups[3]) if s.get('mode')=='model' and s.get('originalArt') else (groups[0],groups[3])):
  for row in group:
   count=totals[row['topic']]
   if count>1 and count*kinds>=size and row['q'] not in focus:
    focus.append(row['q'])
 s.pop('batchMinimum',None)
 s.update(groups=groups,questionsText=raw,focus=focus,
          batchFrequency={'total':size,'thresholdShare':1/kinds if kinds else None,
                          'topicShares':{topic:n/size for topic,n in totals.items()}})
 E.record(s,'已整理本批咨询',str(len(raw.splitlines())))
 return focus

def match_expression_examples(s):
 context=' '.join(s.get('focus',[]))
 category=s['name']+' '+context
 candidates=E.lookup(s,category)
 examples=[]
 for item in candidates:
  scene=item.get('scene','')
  if scene=='上衣尺码测量' and any(word in context for word in ('量','胸围','尺码','尺寸')):
   examples.append(item)
  elif scene=='随身携带电脑' and E.FIT.search(context):
   examples.append(item)
  elif scene and scene in context:
   examples.append(item)
 s['peerCheck']=dict(searched=True,sources=examples,reason='自动匹配本次问题的表达示例')

def execute_ground(s,body,key):
 op=body['op']
 local=s['mode']!='model'
 start=len(s['trace'])
 s.pop('replyFeedback',None)
 s['groundPlan']=[]
 if op=='resume':
  s['groundPlan']=['保留原页'] if body.get('skip') else ['读取商家补充的事实','核对说明并准备修订稿']
 elif local:
  s['groundPlan']=['归并本轮所选咨询','核对本款商品资料','判断能否生成修订说明']
 with ground_lock:
  if key in ground_sessions:raise ValueError('此版本正在核对')
  ground_sessions[key]=(s,start)
 try:
  if op=='revise' and body.get('agentBatch'):
   s['groundPlan']=['归并咨询并统计频次','核对高频问题与本款依据','决定保留、修订或追问']
   focus=organize_consultations(s,body)
   match_expression_examples(s)
   if not focus:
    s['pending']=None
    if s.get('issueTasks'):
     s['issueTasks']=[i for i in s['issueTasks'] if i['status'] in ('waiting','paused')]
     for i in s['issueTasks']:i['status']='paused'
     session.select_question(s)
    E.record(s,'finish','本批没有需要改页的高频问题')
    s.update(groundActions=['已整理本批咨询','finish'])
    return
   body=dict(body,questions='\n'.join(focus))
  if op=='revise':
   if local:
    selected=body['questions'].splitlines()
    matched=[row for group in s.get('groups',[]) for row in group if row['q'] in selected]
    if matched:E.record(s,'已匹配所选咨询',str(len(matched)))
    if s.get('facts'):E.record(s,'read_facts','已读取本款资料')
   if local and body.get('agentBatch'):
    rows=[r for g in s['groups'] for r in g if r['q'] in s['focus']]
    drafts={}
    missing=[]
    for row in rows:
     ref=row.get('eid')
     fact=s['facts'][int(ref[1:])-1] if ref else ''
     if not fact or any(term in fact for term in ('未注明','待确认','未知','不确定','未核实')):
      missing.append(row)
      continue
     topic=row['topic']
     item=drafts.setdefault(topic,dict(block=[topic,''],questions=[]))
     item['questions'].append(row['q'])
     text=fact.removeprefix(topic+'：')
     if text not in item['block'][1].splitlines():
      item['block'][1]=(item['block'][1]+'\n'+text).strip()
    s['localReady']=bool(drafts and missing)
    if drafts:
     s['draftItems']=list(drafts.values())
     blocks=copy.deepcopy(s['versions'][-1]['blocks'])
     blocks[3]=s['draftItems'][-1]['block']
     E.make_version(s,blocks,'根据本款资料逐项补充说明')
     E.record(s,'draft','、'.join(drafts))
    local_review.begin(s,missing)
   elif not local and s.get('originalArt'):
    s.update(intent='revise',focus=body['questions'].splitlines())
    session.run(s,OpenAIModel())
   else:E.action(s,body['questions'])
   if local and s.get('pending'):E.record(s,'ask','需要商家补充事实')
  else:
   material=str(body.get('material',''))[:2500].strip()
   if not (s.get('pending') or s.get('deferredQuestion')):raise ValueError('当前没有待补资料')
   item=next((i for i in s.get('issueTasks',[]) if i['topic']==s.get('activeIssue')),None)
   managed=bool(item and not local and s.get('originalArt'))
   if local and s.get('originalArt') and not s.get('localTopics') and s.get('focus'):
    # Older saved drafts only stored the question text and focus.
    focus=s['focus']
    known={r['q']:r for g in s.get('groups',[]) for r in g}
    rows=[known.get(q,dict(q=q,topic=q)) for q in focus]
    if not s.get('numericConflict'):
     local_review.begin(s,rows)
   local_queue=local and bool(s.get('localTopics'))
   if local_queue and not s.get('numericConflict') and (body.get('skip') or not evidence.conflict(s,material)):
    local_review.resume(s,body)
   elif evidence.unavailable(material) and not body.get('skip'):
    s['deferredQuestion']=s.get('pending') or s.get('deferredQuestion')
    s['pending']=None
    E.record(s,'待实测','保留当前稿，等待商家主动补充。')
    if managed:
     item['status']='paused'
     if s.get('numericConflict'):item['conflict']=s.pop('numericConflict')
     session.select_question(s)
   elif body.get('skip'):
    s['pending']=s.get('pending') or s.get('deferredQuestion')
    s.pop('numericConflict',None)
    E.resume(s,'',True)
    if managed:
     item['status']='skipped';session.select_question(s)
    E.record(s,'finish','商家选择跳过')
   elif s.get('numericConflict'):
    record=s['numericConflict']
    evidence.resolve(s,body)
    if local_queue and not s.get('numericConflict'):
     task=next(t for t in s['localTopics'] if t['state'] in ('waiting','paused') and t['questions']==s['focus'])
     task['state']='drafted'
     local_review.select(s)
    if managed and not s.get('numericConflict'):
     answer=record['reply'] if body.get('resolution')=='correct' else material
     s['facts'].append('商家补充：'+item['topic']+'；'+answer)
     item['status']='drafted'
     session.select_question(s)
   elif material and (mismatch:=evidence.conflict(s,material)):
    mismatch['question']='原表写的是「'+mismatch['source']+'」，这次回复是「'+material+'」。要在原表下方添加数值更正说明，还是保留原值、只补充说明？'
    s['numericConflict']=mismatch
    s['pending']=mismatch['question']
    s.pop('deferredQuestion',None)
    E.record(s,'ask','发现数值差异，等待商家确认修订范围')
   elif not material:raise ValueError('请填写核实结果')
   elif not local and s.get('originalArt') and (feedback:=evidence.check_reply(s,material)):
    s['pending']=s.get('pending') or s.pop('deferredQuestion')
    s['replyFeedback']=feedback
    E.record(s,'ask',feedback)
   elif local:
    s['pending']=s.get('pending') or s.get('deferredQuestion')
    unknown=any(w in material for w in ('不知道','不确定','不清楚','待确认','？','?'))
    if unknown or (any(intake.asks_measurement_method(q) for q in s.get('focus',[])) and not intake.merchant_measurement_reply(material)):
     s['replyFeedback']='这条回复还没有说明具体是怎么量的。' if any(intake.asks_measurement_method(q) for q in s.get('focus',[])) else '这条回复还没有给出问题所需的实测信息。'
     E.record(s,'ask','资料仍不足')
    else:
     E.record(s,'开始复核','核对补充资料')
     E.resume(s,material,False);E.record(s,'finish','已生成待审稿')
   else:
    question=s.get('pending') or s.get('deferredQuestion')
    s['facts'].append('商家补充：'+(item['topic']+'；' if managed else '')+material)
    s['pending']=None
    if managed:
     item['status']='new'
     session.run(s,OpenAIModel(),resumed=True,reply=(material,'E'+str(len(s['facts']))))
    elif s.get('originalArt'):evidence.decide(s,material)
    else:E.live(s,'上轮待确认事项：'+question+'；商家回复：'+material+'。请重新评估证据，可以继续核对、追问、修订或结束。')
  if op=='resume' and not local_queue and not managed and (body.get('skip') or (local and not evidence.unavailable(material))):s.pop('deferredQuestion',None)
  info=ground_info(s,start)
  s.update(groundPlan=info['plan'],groundActions=info['actions'])
 except Exception as exc:
  events=s['trace'][start:]+[{'action':'执行中止','result':str(exc)[:600]}]
  with connect() as c:
   c.execute('CREATE TABLE IF NOT EXISTS failed_actions (run_id TEXT, revision TEXT, events TEXT)')
   c.execute('INSERT INTO failed_actions VALUES(?,?,?)',(*key,json.dumps(events,ensure_ascii=False)))
  raise
 finally:
  with ground_lock:ground_sessions.pop(key,None)

def ground_info(state,start):
 rows=state['trace'][start:]
 plan=state.get('groundPlan',[])
 if any(row['action']=='更新计划' for row in rows):
  plan=(state.get('agent_plan') or {}).get('steps',[])
 return {'plan':list(plan),'actions':[row['action'] for row in rows if row['action'] in ground_labels or row['action'] in ('待实测','定位依据','核对缺口','已整理本批咨询','已匹配所选咨询','开始复核','开始模型审稿','提交草稿')]}

def suggested_note_position(state):
 focus=set(state.get('focus',[]))
 ids={row['eid'] for group in state.get('groups',[]) for row in group if row.get('q') in focus and row.get('eid')}
 pages=[i for i,lines in enumerate(state.get('screenText',[])) if any(line.get('eid') in ids for line in lines)]
 for page in pages:
  if page<len(state.get('originalImages',[])):
   lines=state['screenText'][page]
   last=max(i for i,line in enumerate(lines) if line.get('eid') in ids)
   y=next((line['y'] for line in lines[last+1:] if line.get('y',0)>lines[last].get('y',0)),100)
   return {'page':page,'y':min(100,max(0,y))}
 return {'page':max(0,len(state.get('originalImages',[]))-1),'y':100}

def change(body):
 op=body['op']
 if op=='import':
  images=body.get('images',[]);name=str(body.get('name','')).strip()[:120]
  if not name or not isinstance(images,list) or not 1<=len(images)<=(30 if body.get("originalArt") is True else 12):raise ValueError('缺少商品名或截图')
  size=0
  for image in images:
   checked=E.start('upload',image,'','','model')
   size+=len(E.base64.b64decode(image.split(',')[1]))
  if size>(18000000 if body.get('originalArt') is True else 5000000):raise ValueError('截图总计超过 5 MB')
  raw=str(body.get('facts',''))[:6000]
  s=checked;s.update(platform=body.get('platform','淘宝／天猫'),screenText=body.get('screenText',[]),name=name,sku='imported',mode='sample',originalImages=images,facts=raw.splitlines(),image='',hero='')
  mode=body.get('mode','sample')
  if mode not in ('model','sample'):raise ValueError('运行模式无效')
  s.update(originalArt=body.get('originalArt') is True,restoreRequired=body.get('restore') is True,mode=mode,goal='根据本款原页和买家提问修订选购说明')
  refs=body.get('references',[])
  if not isinstance(refs,list) or len(refs)>6 or any(not isinstance(u,str) for u in refs) or sum(map(len,refs))>6_670_000:
   raise ValueError('参考截图最多 6 张，合计 5 MB')
  for image in refs:E.start('upload',image,'','','model')
  local_example=body.get('example')=='izzue'
  if local_example:
   mode=s['mode']='sample'
  if refs and mode=='sample':s['referenceImages']=refs
  if local_example and s['originalArt'] and len(images)==1 and E.base64.b64decode(images[0].split(',')[1])==(ROOT/'assets/izzue-original.jpg').read_bytes():
   s['demo']='izzue'
   if mode=='sample':
    for index,line in enumerate(s['facts'],1):
     if '2XL' in line and '58' in line:
      s['screenText']=[[{'text':line,'eid':'E'+str(index),'y':100*7562/20476}]]
      break
  if mode=='model':
   model=OpenAIModel();intake.read_artwork(s,model,body.get('tiles',[]) if s.get('originalArt') else [])
   if refs:
    context={'originalImages':refs,'facts':[],'name':s['name']}
    intake.read_pages(context,model)
    s['facts'].extend('参考'+line for line in context['facts'])
   s['modelCalls']=getattr(model,'calls',[])
  if s.get('originalArt') and s.get('geometry'):
   suggestions=[g['style'] for g in s['geometry'] if g and g.get('style')]
   if suggestions:s['noteStyle']=suggestions[0]
  E.make_version(s,[[s['name'],''],['原始详情页',''],['商品规格',raw],['选购说明','']],'商家上传原页')
  E.record(s,'导入原始详情页',f'已保留 {len(images)} 张原图。')
  rid=secrets.token_hex(16)
  with connect() as c:c.execute('INSERT INTO runs VALUES(?,?,?)',(rid,1,json.dumps(s,ensure_ascii=False)))
  return view(rid,1,s)
 if op=='start':
  mode=body.get('mode','sample')
  if mode not in ('sample','model'):raise ValueError('运行模式无效')
  if body.get('sku')=='izzue':
   s=izzue_sample(body.get('platform','淘宝／天猫'))
  else:
   s=E.start(body['sku'],body.get('image',''),body.get('facts','')[:6000],body.get('goal','')[:1500],mode)
   s['platform']=body.get('platform','淘宝／天猫')
   if mode=='sample':E.sample_run(s)
   else:E.live(s)
  rid=secrets.token_hex(16)
  with connect() as c:c.execute('INSERT INTO runs VALUES(?,?,?)',(rid,1,json.dumps(s,ensure_ascii=False)))
  return view(rid,1,s)
 rid=body['id'];rev,s=load(rid)
 if body.get('revision')!=rev:raise ValueError('版本已更新，请刷新后重试')
 previous=s['versions'][-1]
 if s.get('originalArt') and previous['blocks'][3][1] and not s.get('noteAnchor'):
  s['noteAnchor']=previous.get('noteAnchor') or suggested_note_position(s)
  previous['noteAnchor']=s['noteAnchor']
 before=previous['n']
 if s.get('originalArt'):
  previous['approved']=bool(previous.get('approved') or s.get('approval')==before)
  previous.setdefault('noteStyle',s.get('noteStyle',{}))
  previous.setdefault('noteAnchor',s.get('noteAnchor'))
  previous.setdefault('otherNotes',[])
 other=copy.deepcopy(previous.get('otherNotes',[]))
 def keep_previous():
  if previous['blocks'][3][1]:
   if not previous.get('noteAnchor'):raise ValueError('请先为当前说明确认插入位置')
   other.append(dict(block=previous['blocks'][3],**previous['noteAnchor']))

 if op in ('restore_scan','restore_save','restore_style','restore_draft'):
  if op=='restore_scan' and s.get('demo')=='izzue':raise ValueError('案例使用已保存的原图，请直接预览。')
  restoration.apply(s,body)
  if op=='restore_style' and s.get('originalArt'):
   E.make_version(s,previous['blocks'],'调整说明字体与排版')
   s['proposalBase']=before
 elif op=='peer_add':
  category=str(body.get('category','')).strip()[:100]
  title=str(body.get('title','')).strip()[:150]
  pattern=str(body.get('pattern','')).strip()[:800]
  url=str(body.get('url','')).strip()[:1500]
  if not all([category,title,pattern]) or urlsplit(url).scheme!='https' or not urlsplit(url).hostname:raise ValueError('请填写类目、来源标题、HTTPS 链接及可借鉴的说明方式')
  item=dict(category=category,title=title,url=url,answerPattern=pattern,platform='商家提供',scene=str(body.get('scene','')).strip()[:100])
  peers=s.setdefault('merchantPeers',[])
  peers[:]=[r for r in peers if r['url']!=url or r['category']!=category]
  peers.append(item)
  s['peerCheck']=dict(reason='商家提供的同行页面，仅供表达参考。',searched=True,sources=E.lookup(s,category))
 elif op=='peer_lookup':
  category=str(body.get('category','')).strip()[:100]
  if not category:raise ValueError('请填写本款商品类目')
  sources=E.lookup(s,category)
  s['peerCheck']={'reason':f'商家手动查询「{category}」的公开说明。','searched':True,'sources':sources}
 elif op=='save_offline_batch':
  raw=body.get('questions','')
  groups=body.get('groups')
  if s['mode']!='sample' or not isinstance(raw,str) or len(raw)>60000 or not isinstance(groups,list) or len(groups)!=4:
   raise ValueError('离线咨询格式无效')
  from collections import Counter
  expected=Counter(q.strip() for q in raw.splitlines() if q.strip())
  seen=set()
  for group in groups:
   if not isinstance(group,list):raise ValueError('分类格式无效')
   for item in group:
    q=item['q']
    if q in seen or q not in expected or item.get('count')!=expected[q]:raise ValueError('咨询计数不一致')
    seen.add(q)
  if seen!=set(expected):raise ValueError('咨询分类不完整')
  s.update(questionsText=raw,groups=groups)
 elif op=='classify':
  if s.get('restoreRequired'):raise ValueError('请先核对并确认详情长图')
  if s['mode']!='model':raise ValueError('当前任务使用样例规则')
  model=OpenAIModel();s['groups']=intake.classify(s,body['questions'],model);s['questionsText']=body['questions']
  s.setdefault('modelCalls',[]).extend(getattr(model,'calls',[]))
  E.record(s,'模型整理咨询','已按本款资料分类并记录引用。')
 elif op=='revise':
  if s.get('numericConflict') and s.get('issueTasks'):
   for i in s['issueTasks']:
    if i['topic']==s.get('activeIssue'):i['conflict']=s['numericConflict']
  if not body['questions'].strip():raise ValueError('请输入咨询')
  s.pop('deferredQuestion',None)
  s.pop('numericConflict',None)
  if s['pending'] and body.get('newBatch') is True:
   s['pending']=None;E.record(s,'导入新一批咨询','保留原稿，重新分析新咨询。')
  if not body.get('agentBatch') and len(body['questions'])>6000:raise ValueError('候选问题超过 6000 字，请分批')
  s.pop('peerCheck',None)
  execute_ground(s,body,(rid,str(rev)))
  if not body.get('agentBatch') and s.get('demo')=='izzue' and s.get('pending') and all('2XL' in q and '58' in q for q in s['focus']):
   s['pending']='请核实 2XL 的 58 厘米是怎样量得的，并写下可以放在尺码表下方的说明。'
  if s.get('originalArt') and s['versions'][-1]['n']>before:s['noteAnchor']=None
 elif op=='resume':execute_ground(s,body,(rid,str(rev)))
 elif op=='positioned_edit':
  if not s.get('originalArt') or s.get('pending'):raise ValueError('请先完成资料核对')
  page,y=body.get('page'),body.get('y')
  if type(page)!=int or not 0<=page<len(s['originalImages']) or type(y) not in (int,float) or not 0<=y<=100:raise ValueError('请选择有效插入位置')
  title,text=body.get('title','').strip(),body.get('text','').strip()
  if not title or not text or len(title)>180 or len(text)>5000:raise ValueError('请填写标题和说明，正文上限为 5000 字')
  b=copy.deepcopy(s['versions'][-1]['blocks'])
  target=body.get('target','current')
  if target=='new':keep_previous()
  elif type(target)==int and 0<=target<len(other):
   other.pop(target)
   keep_previous()
  elif target!='current':raise ValueError('说明已变更，请重新选择')
  b[3]=[title,text]
  E.make_version(s,b,'商家确认说明与插入位置')
  s['noteAnchor']={'page':page,'y':y}
  s['versions'][-1]['noteAnchor']=dict(s['noteAnchor'])
  s['approval']=None
  s['proposalBase']=before
  E.record(s,'手动排版',f'说明已插入第 {page+1} 张图')
 elif op=='edit':
  idx=body['module']
  if type(idx)!=int or not 0<=idx<4 or (s.get('originalImages') and idx!=3):raise ValueError('模块无效')
  b=copy.deepcopy(s['versions'][-1]['blocks']);title=body['title'].strip();text=body['text'].strip()
  if not title or not text:raise ValueError('标题与正文不能为空')
  replacement=[title[:180],text[:5000]]
  target=body.get('target','current')
  if target=='current':b[idx]=replacement
  elif s.get('originalArt') and idx==3 and str(target).isascii() and str(target).isdigit() and int(target)<len(other):
   other[int(target)]['block']=replacement
  else:raise ValueError('说明已变化，请重新选择')
  E.make_version(s,b,'商家编辑：'+E.NAMES[idx]);E.record(s,'商家修改',E.NAMES[idx])
 elif op=='remove_note':
  if s.get('approval')==before:raise ValueError('当前稿已确认')
  target=body.get('target')
  blocks=copy.deepcopy(previous['blocks'])
  if s.get('originalArt'):
   if target=='current' and blocks[3][1]:
    if other:
     promoted=other.pop()
     blocks[3]=promoted['block']
     s['noteAnchor']={key:promoted[key] for key in ('page','y')}
    else:
     blocks[3]=copy.deepcopy(s['versions'][0]['blocks'][3])
     s['noteAnchor']=None
   elif type(target)==int and 0<=target<len(other):other.pop(target)
   else:raise ValueError('请选择要移除的说明')
  elif type(target)==int and 0<=target<len(blocks):
   blocks[target]=copy.deepcopy(s['versions'][0]['blocks'][target])
  else:raise ValueError('请选择要移除的修改')
  E.make_version(s,blocks,'移除选中的修改')
  if not other and blocks==s['versions'][0]['blocks']:s['proposalBase']=None
  E.record(s,'移除修改','仅移除选中内容')
 elif op=='discard':
  base=s.get('proposalBase')
  if not base or s['approval']==before:raise ValueError('没有可跳过的修订')
  other=copy.deepcopy(s['versions'][base-1].get('otherNotes',[]))
  s['noteStyle']=s['versions'][base-1].get('noteStyle',{})
  s['noteAnchor']=s['versions'][base-1].get('noteAnchor')
  E.make_version(s,s['versions'][base-1]['blocks'],'跳过本次修订');s['proposalBase']=None;E.record(s,'跳过','已保留修订前的商品页。')
 elif op=='restore_version':
  if s.get('pending') or s.get('deferredQuestion'):
   raise ValueError('请先处理或跳过当前待确认的问题')
  number=body.get('version')
  if type(number)!=int or not 1<=number<before:
   raise ValueError('请选择较早保存的稿件')
  target=s['versions'][number-1]
  E.make_version(s,target['blocks'],'恢复此前保存的稿件')
  restored=s['versions'][-1]
  for key,value in target.items():
   if key not in ('n','why','blocks','approved'):
    restored[key]=copy.deepcopy(value)
  s['noteAnchor']=copy.deepcopy(target.get('noteAnchor'))
  s['noteStyle']=copy.deepcopy(target.get('noteStyle') or {})
  other=copy.deepcopy(target.get('otherNotes',[]))
  s['proposalBase']=before
  E.record(s,'恢复稿件',target['why'])
 elif op=='approve':
  if s['pending'] and not ((s.get('issueTasks') or s.get('localReady')) and s.get('proposalBase')):raise ValueError('请先补资料，或明确跳过')
  if s.get('originalArt') and previous['blocks'][3][1] and not s.get('noteAnchor'):
   raise ValueError('请先在图上确认说明位置')
  previous['approved']=True
  s['approval']=s['versions'][-1]['n'];E.record(s,'商家确认','已确认更新版')
 else:raise ValueError('未知操作')
 if s.get('originalArt') and s['versions'][-1]['n']>before:
  if op in ('resume','revise'):
   if (s.get('demo')=='izzue' and s.get('peerCheck',{}).get('sources') and not s['versions'][-1].get('merchantResolution')):
    block=s['versions'][-1]['blocks'][3]
    if block[1].strip(' 。') in ('绕一圈','平铺','整圈','平铺量') and all('2XL' in q and '58' in q for q in s.get('focus',[])):
     method='绕衣身一圈测得的周长' if block[1].strip(' 。') in ('绕一圈','整圈') else '衣服平铺时测得的单面宽度'
     block[1]='2XL 胸围栏的 58 厘米为'+method+'。'
   keep_previous()
   items=s.pop('draftItems',[])
   for i,item in enumerate(items):
    anchor=suggested_note_position(dict(s,focus=item['questions']))
    if s.get('demo')=='izzue' and item['block'][0]=='胸围测量方式':anchor={'page':0,'y':100*7562/20476}
    if i<len(items)-1:other.append(dict(block=item['block'],**anchor))
   s['noteAnchor']=anchor if items else suggested_note_position(s)
   if s.get('demo')=='izzue' and op=='resume' and not items and s.get('focus') and all('2XL' in q and '58' in q for q in s['focus']):
    s['noteAnchor']={'page':0,'y':100*7562/20476}
    if not s['versions'][-1].get('merchantResolution'):s['versions'][-1]['blocks'][3][0]='胸围测量方式'
  s['versions'][-1].update(otherNotes=other,noteStyle=s.get('noteStyle',{}),approved=False)
  s['versions'][-1]['noteAnchor']=s.get('noteAnchor')
 if op in ('resume','revise'):
  if s['versions'][-1]['n']>before:s['proposalBase']=before
  elif op=='revise' or not (s.get('issueTasks') or (s.get('originalArt') and previous['blocks'][3][1])):s['proposalBase']=None
 with connect() as c:
  if c.execute('UPDATE runs SET revision=?,payload=? WHERE id=? AND revision=?',(rev+1,json.dumps(s,ensure_ascii=False),rid,rev)).rowcount!=1:raise ValueError('另一个请求已更新该任务，请刷新')
 return view(rid,rev+1,s)
class Handler(BaseHTTPRequestHandler):
 def log_message(self,*a):pass
 def reply(self,code,body,typ):
  if not isinstance(body,bytes):body=json.dumps(body,ensure_ascii=False).encode()
  self.send_response(code);self.send_header('Content-Type',typ);self.send_header('Content-Length',str(len(body)));self.send_header('Cache-Control','no-store');self.send_header('X-Content-Type-Options','nosniff');self.end_headers();self.wfile.write(body)
 def host_ok(self):return self.headers.get('Host') in (f'127.0.0.1:{PORT}',f'localhost:{PORT}')
 def do_GET(self):
  if not self.host_ok():return self.send_error(403)
  route=self.path.split('?')[0]
  files={'/izzue-revised.jpg':'assets/izzue-revised.jpg','/izzue-original.jpg':'assets/izzue-original.jpg','/':'static/index.html','/shop.css':'static/shop.css','/restore.js':'static/restore.js','/ui.js':'static/ui.js','/ui.css':'static/ui.css'}
  for k in E.SAMPLES:files['/'+k+'.webp']='assets/'+k+'-base.webp'
  if route in files:
   p=ROOT/files[route];return self.reply(200,p.read_bytes(),{'.html':'text/html; charset=utf-8','.css':'text/css','.js':'application/javascript','.webp':'image/webp','.jpg':'image/jpeg'}[p.suffix])
  if route=='/api/status':return self.reply(200,{'configured':bool(os.environ.get('OPENAI_API_KEY')),'build':BUILD},'application/json')
  if route.startswith('/api/ground/'):
   with ground_lock:
    entry=ground_sessions.get(tuple(route.split('/')[3:]))
    actions=ground_info(*entry) if entry else {'plan':[],'actions':[]}
   return self.reply(200,actions,'application/json')
  if route.startswith('/api/run/'):
   try:rid=route.split('/')[-1];rev,s=load(rid);return self.reply(200,view(rid,rev,s),'application/json')
   except ValueError:return self.send_error(404)
  self.send_error(404)
 def do_POST(self):
  if self.path!='/api/run' or not self.host_ok() or self.headers.get('Origin') not in (None,'http://'+self.headers['Host']):return self.send_error(403)
  try:
   size=int(self.headers.get('Content-Length','0'))
   if not 0<size<64_000_000 or self.headers.get_content_type()!='application/json':raise ValueError('请求格式或图片大小无效')
   out=change(json.loads(self.rfile.read(size)))
  except Exception as e:
   msg=str(e)[:300] if isinstance(e,(ValueError,KeyError)) else '模型或任务执行失败，已保留原版本。请检查连接后重试。'
   return self.reply(400,{'error':msg},'application/json')
  self.reply(200,out,'application/json')
if __name__=='__main__':
 if '--live' in sys.argv and not os.getenv('OPENAI_API_KEY'):
  import getpass
  key=getpass.getpass('输入本机 OpenAI API Key，直接回车退出：').strip()
  if not key:sys.exit(0)
  os.environ['OPENAI_API_KEY']=key
 launcher.start(sys.modules[__name__])
