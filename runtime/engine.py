"""Page Studio. Facts belong to this SKU; reference products only supply layout ideas."""
import base64, copy, json, os, re, urllib.request, urllib.error
from pathlib import Path

ROOT = Path(__file__).resolve().parent
REFS = json.loads((ROOT/'references.json').read_text())
SAMPLES = {
 'pack': ('日序通勤双肩包', ['品类：通勤双肩包','颜色：石墨灰','容量：15 L','重量：520 g','外部尺寸：42 × 29 × 12 cm','结构：主仓、前拉链袋、内隔层','背负：可调节双肩带']),
 'sling': ('弧线随行斜挎包',['品类：斜挎包','颜色：松针绿','容量：3 L','重量：210 g','外部尺寸：26 × 15 × 8 cm','结构：主拉链仓、前插袋','背负：可调节单肩带'])}
NAMES=['首屏','细节与收纳','商品规格','选购提示']
FIT=re.compile(r'电脑|笔记本|英寸|laptop|macbook',re.I)
ORDER=re.compile(r'订单|单号|到货|快递|发货')
def image_uri(path):
 return 'data:image/webp;base64,'+base64.b64encode(path.read_bytes()).decode()
def record(s,action,result):
 s['trace'].append({'action':action,'result':result})
def facts(s):return {f'E{i+1}':v for i,v in enumerate(s['facts'])}
def sample_image(k,kind):return image_uri(ROOT/'assets'/f'{k}-{kind}.webp')
def start(k,image,raw,goal,mode):
 if k not in (*SAMPLES,'upload'):raise ValueError('商品不存在')
 if k=='upload' and mode=='sample':raise ValueError('新图片需要选择真实模型。样例模式仅回放已标注的两款商品。')
 if k=='upload':
  if not re.fullmatch(r'data:image/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+',image):raise ValueError('请选择 JPG、PNG 或 WebP 图片')
  if len(image)>8_500_000:raise ValueError('图片超过 6 MB')
  base64.b64decode(image.split(',')[1],validate=True)
  name='上传商品'; entries=[]; hero=image
 else:
  name, entries=SAMPLES[k];image=sample_image(k,'base');hero=sample_image(k,'hero')
 s={'sku':k,'name':name,'mode':mode,'image':image,'hero':hero,'facts':list(entries)+raw.splitlines(),'goal':goal.strip() or '制作本款完整商品详情页','trace':[],'refs':[],'versions':[],'pending':None,'approval':None,'focus':[],'intent':'create','reviews':[]}
 return s
def lookup(s,category):
 category=category.lower()
 if re.search('斜挎|sling|挎包',category):k='sling'
 elif re.search('背包|双肩|通勤包|backpack',category):k='pack'
 elif re.search('开衫|上衣|服装|毛衣|针织|外套|cardigan|apparel',category):k='apparel'
 else:k=None
 s['refs']=[r for r in REFS.get(k,[]) if r['platform'] in ('品牌官网',s.get('platform','淘宝／天猫'))]
 s['refs'].extend(r for r in s.get('merchantPeers',[]) if category==r['category'].lower())
 record(s,'参考检索',f'按「{category[:50]}」匹配公开页快照，命中 {len(s["refs"])} 条。')
 return s['refs']
def seed_blocks(s):
 e=facts(s); lines=list(e.values());structure=[v for v in lines if '结构' in v or '背负' in v]
 return [[s['name'],' · '.join(v.split('：',1)[-1] for v in lines[:2])],['分区与背负','。'.join(structure)],['商品规格','\n'.join(lines)],['选购提示','选购前请对照常用物品与包身的外部尺寸，内部可用空间还取决于开口和分区。']]
def fit_evidence(s):
 valid=[]
 for value in s['facts']:
  for piece in re.split(r'[；;。\n]',value):
   if re.search('不确定|未知|待确认|未测|没有|没量|可能|[?？]',piece):continue
   size=re.search(r'(?:隔层|开口)(?:净|内|实测)?(?:尺寸|宽度|宽|高|长)?[：:\s]*[0-9.]+(?:\s*(?:×|[xX*])\s*[0-9.]+){0,2}\s*(?:cm|mm|厘米|毫米)',piece,re.I)
   tested=re.search(r'(?:实测机型|实测装入)[：:\s]+.{2,80}',piece)
   if size or tested:
    item=(size or tested).group().strip()
    if item not in valid:valid.append(item)
 return valid
def revision_blocks(s,old,new,indices):
 if not old:return new
 # Consultation changes belong in the buyer guide. Product record corrections use the editor.
 merged=copy.deepcopy(old)
 if 3 in indices:merged[3]=new[3]
 return merged
def make_version(s,blocks,why):
 s['versions'].append({'n':len(s['versions'])+1,'blocks':copy.deepcopy(blocks),'why':why})
 s['approval']=None
def sample_run(s):
 record(s,'制定计划','读取样例商品资料 → 匹配同类快照 → 编排四个模块 → 逐项复核')
 lookup(s,s['facts'][0]); blocks=seed_blocks(s)
 if FIT.search(s['goal']):
  blocks[3]=['电脑适配','购买前请对照设备外形和隔层净尺寸，单凭包身外部尺寸不足以确认适配。']
  if not fit_evidence(s):s['pending']='有没有这款的隔层净尺寸、开口净尺寸或指定机型实测记录？可以补充，也可以跳过。'
 record(s,'依据复核','样例规则核对：规格直接取自本款资料；无实测依据时不写具体机型适配。')
 make_version(s,blocks,'样例执行器生成首版')
def review_data(s,out):
 blocks=out.get('blocks'); cites=out.get('citations')
 if not isinstance(blocks,list) or len(blocks)!=4 or not all(isinstance(b,list) and len(b)==2 and all(isinstance(t,str) and len(t)<=5000 for t in b) for b in blocks):raise ValueError('模型返回的页面不符合四模块格式')
 if not isinstance(cites,list) or len(cites)!=4:raise ValueError('缺少模块依据')
 sources=facts(s)
 for i,ids in enumerate(cites):
  if not isinstance(ids,list) or any(id not in sources for id in ids):raise ValueError('引用了未知资料')
  allowed=' '.join(sources[id] for id in ids)
  nums=set(re.findall(r'\d+(?:\.\d+)?',' '.join(blocks[i])))
  if nums-set(re.findall(r'\d+(?:\.\d+)?',allowed)):raise ValueError('数值缺少本款依据：'+NAMES[i])
 return blocks
def action(s,ask,extra=''):
 if s['pending']:raise ValueError('请先处理未决的补料请求')
 ask=ask.strip()
 if not ask:raise ValueError('请输入咨询')
 s['focus']=[v.strip() for v in ask.splitlines() if v.strip()];s['intent']='revise'
 if s['mode']!='sample':return live(s,extra)
 if s.get('originalArt') and s.get('sku')=='imported':
  s['pending']='请提供本款可核实的资料，并填写希望买家在页面上看到的说明。'
  s['peerCheck']={'searched':False,'sources':[],'reason':'本次先核实本款事实，商家可按需查同类表达。'}
  record(s,'等待本款资料','离线模式由商家确认补充内容。')
  return
 before=s['versions'][-1]['blocks'];target=copy.deepcopy(before)
 relevant=[v for v in s['focus'] if not ORDER.search(v)]
 match=any(FIT.search(q) for q in relevant)
 use=match and not fit_evidence(s)
 reason='咨询涉及携带电脑；核对同行怎样标示适配范围，再向商家索取本款证据。' if use else '本款已有适配资料。' if match else '当前咨询未命中需要参考的选购场景。'
 sources=[r for r in REFS.get(s['sku'],[]) if r.get('scene')=='随身携带电脑' and r['platform']==s.get('platform','淘宝／天猫')] if use else []
 s['peerCheck']={'reason':reason,'sources':sources,'searched':use}
 record(s,'同类参考判断',reason)
 if match:
  if not fit_evidence(s):
   s['pending']='电脑适配缺少依据。请提供隔层净尺寸、开口净尺寸或指定机型实测记录。'
   record(s,'暂停补料','当前资料仅有包身外部尺寸；保留当前版本。');return
  target[3]=['电脑适配','\n'.join(fit_evidence(s))+'。请将电脑机身的长、宽、厚与实测数据逐项对照，仅凭屏幕英寸数无法确认是否适配。']
 elif any(re.search('重|容量|多大|多大尺寸',q) for q in relevant):
  record(s,'保留原页','规格区已列出样例容量、重量和外部尺寸；请审核是否需要进一步解释。');return
 else:
  record(s,'保留原页','现有样例规则未发现有依据的商品资料修改，订单问题或未知主题留给运营。');return
 if before!=target:make_version(s,target,'基于本款咨询与商家补料，局部修订选购提示')
 record(s,'复核','仅更新选购提示，其他模块保持原文。')
def resume(s,material,skip):
 if not s['pending']:raise ValueError('本任务没有待补信息')
 if not skip and not material.strip():raise ValueError('请填写补充资料或选择跳过')
 if skip:
  s['pending']=None;record(s,'跳过补料','不新增缺乏证据的描述，保留现有稿。');return
 s['facts'].extend('商家补充：'+x.strip() for x in material.splitlines() if x.strip())
 if s.get('originalImages') and s['mode']=='model':
  from agent_loop import OpenAIModel
  model=OpenAIModel()
  sources=facts(s)
  questions=s.get('focus') or [s['pending']]
  reply=model('supplement',{'pending':s['pending'],'questions':questions,'facts':sources,'new_material':material})
  if reply.get('ask'):
   s['pending']=str(reply['ask'])[:500]
   record(s,'继续核实',s['pending'])
  else:
   block=[reply.get('title'),reply.get('body')]
   refs=reply.get('citations')
   if not all(isinstance(x,str) and x.strip() for x in block) or not isinstance(refs,list) or not refs:
    raise ValueError('补充说明缺少正文或引用，请检查资料后重试。')
   draft={'blocks':[['',''],['',''],['',''],block],'citations':[[],[],[],refs]}
   review_data(s,draft)
   record(s,'开始模型审稿','已核对引用，开始审核草稿')
   review=model('audit',{'goal':s['pending'],'questions':questions,'facts':{k:sources[k] for k in refs},'draft':draft,'scope':'只审本次补充说明。检查引用是否回答问题，禁止扩大适用范围。'})
   if review.get('ok') is not True:
    record(s,'需核对补充说明',' '.join(str(x) for x in (review.get('findings') or []))[:500])
   else:
    blocks=copy.deepcopy(s['versions'][-1]['blocks'])
    previous=blocks[3][1].strip()
    if previous and not s.get('originalArt'):
     blocks[3][1]=previous+'\n'+block[1]
    else:
     blocks[3]=block
    make_version(s,blocks,'根据商家补充资料生成说明')
    s['pending']=None
    record(s,'提交草稿','补充说明已通过复核，等待商家确认。')
  s.setdefault('modelCalls',[]).extend(getattr(model,'calls',[]))
  return
 if s.get('originalArt') and s['mode']=='sample':
  blocks=copy.deepcopy(s['versions'][-1]['blocks'])
  blocks[3]=['选购说明',material.strip()]
  make_version(s,blocks,'根据商家填写的说明生成待定位稿')
  s['pending']=None
  return
 prev=s['pending'];s['pending']=None
 if s['mode']=='sample' and not fit_evidence(s):
  s['pending']=prev;record(s,'继续等待','补充内容尚不足以回答尺寸或指定机型问题。');return
 s['intent']='revise';s['focus']=s['focus'] or [prev];action(s,'\n'.join(s['focus']),material)
def live(s,extra=''):
 from agent_loop import run_agent, OpenAIModel
 model=OpenAIModel()
 run_agent(s,model,extra)
 s.setdefault('modelCalls',[]).extend(getattr(model,'calls',[]))
