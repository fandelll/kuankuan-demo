"""Model-backed intake for existing merchant pages."""
from collections import Counter
import restoration


def read_pages(state, model):
    pages = []
    for page, image in enumerate(state['originalImages'], 1):
        result = model('page', {'page': page}, image)
        state.setdefault('geometry',[]).append(restoration.suggestion(result.get('layout')))
        sections = result.get('sections')
        if not isinstance(sections, list) or len(sections) > 40:
            raise ValueError('截图识别结果格式错误，请重试')
        lines = []
        for section in sections:
            text, y = section['text'], section['y']
            if not isinstance(text, str) or not text.strip() or len(text) > 400 or type(y) not in (int, float) or not 0 <= y <= 100:
                raise ValueError('截图文字或位置格式错误，请重试')
            state['facts'].append(f'截图 {page}：{text}')
            lines.append({'text': text, 'y': y, 'eid': f'E{len(state["facts"])}'})
        pages.append(lines)
        if state['name'] == '未命名商品' and isinstance(result.get('name'), str) and result['name'].strip():
            state['name'] = result['name'].strip()[:120]
    state['screenText'] = pages



def read_artwork(state,model,tiles):
    if not tiles:
        return read_pages(state,model)
    images=state['originalImages']
    if not isinstance(tiles,list) or len(tiles)>150:
        raise ValueError('长图分段过多，请分批导入')
    by_page=[[] for image in images]
    from engine import start
    for tile in tiles:
        page=tile['page']
        if type(page)!=int or not 0<=page<len(images):
            raise ValueError('识别分段页码无效')
        top,bottom=restoration.percent(tile['top']),restoration.percent(tile['bottom'])
        if bottom<=top:raise ValueError('识别分段范围无效')
        start('upload',tile['image'],'','','model')
        by_page[page].append((top,bottom,tile['image']))
    state['screenText']=[]
    state['geometry']=[]
    for page,parts in enumerate(by_page):
        lines=[]
        layout=None
        for top,bottom,image in parts or [(0,100,images[page])]:
            part={'originalImages':[image],'name':state['name'],'facts':[]}
            read_pages(part,model)
            if part['geometry'][0] and layout is None:layout=part['geometry'][0]
            if state['name']=='未命名商品':state['name']=part['name']
            for line in part['screenText'][0]:
                y=top+(bottom-top)*line['y']/100
                if any(old['text']==line['text'] and abs(old['y']-y)<1 for old in lines):
                    continue
                state['facts'].append(f'原图 {page+1}：'+line['text'])
                lines.append(dict(text=line['text'],y=y,eid='E'+str(len(state['facts']))))
        state['geometry'].append(layout)
        state['screenText'].append(lines)


def asks_measurement_method(question):
    return any(term in question for term in (
        '怎么量', '怎么测', '如何量', '如何测', '量法', '测量方式', '测量方法',
        '平铺量', '铺平量', '绕一圈', '量一圈', '单面宽', '半围还是', '半胸围还是',
    ))


def describes_measurement(evidence):
    return any(term in evidence for term in (
        '平铺', '铺平', '单面宽', '半胸围', '半围', '整圈', '全围', '绕一圈',
        '一周测量', '腋下直量', '两侧腋下', '周长', '起量', '量至', '测至',
    ))


def classify(state, raw, model):
    if not isinstance(raw, str) or len(raw) > 60000:
        raise ValueError('每批最多 60000 字，请拆分表格')
    counts = Counter(line.strip() for line in raw.splitlines() if line.strip())
    if not counts or len(counts) > 300:
        raise ValueError('每批可整理 1 至 300 个不同问题')
    facts = {f'E{i}': fact for i, fact in enumerate(state['facts'], 1)}
    groups = [[], [], [], []]
    questions = list(counts)
    for start in range(0, len(questions), 25):
        batch = questions[start:start + 25]
        rows = model('classify', {
            'questions': batch, 'facts': facts,
            'topic_instruction':'每个 rows 项增加 topic，简短描述同一商品的同一具体疑问。同义问法使用完全相同的 topic；尺码、数值、适用条件或疑问不同须分开。尽可能沿用前批已有的同义主题。频次由程序统计。',
            'page_evidence_ids':[line.get('eid') for page in state.get('screenText',[]) for line in page],
            'page_note':next((b[1] for b in state['versions'][-1]['blocks'][3:4]),''),
            'source_guidance':'以上页内编号和已发布或当前稿说明可证明页面已答。其他资料可用于补写。原始导入的规格块可能包含商家私下补充，不足以证明原图已答。',
            'previous_topics':list(dict.fromkeys(r['topic'] for group in groups for r in group)), 'current_page': state['versions'][-1]['blocks'],
            'classification_guidance': '先区分买家询问的是数值、测量方法、条件还是个人体验。只有原文回答所问的具体事项才归1。若商品资料只写数值而缺所问的量法，请归0待核实，引用相关段落。'
        }).get('rows')
        if not isinstance(rows, list) or len(rows) != len(batch):
            raise ValueError('咨询分类不完整，请重试')
        seen = set()
        for row in rows:
            i, group = row['i'], row['group']
            eid = row.get('eid', '')
            if type(i) is not int or not 0 <= i < len(batch) or i in seen or type(group) is not int or group not in range(4):
                raise ValueError('咨询编号或分类无效，请重试')
            seen.add(i)
            if eid and eid not in facts:
                raise ValueError('咨询定位引用了不存在的依据')
            if group == 1 and not eid:
                group = 3
            requires_page_proof = group == 1 and bool(state.get('originalImages'))
            if requires_page_proof:
                ids = {line.get('eid') for page in state.get('screenText', []) for line in page}
                note = next((b[1] for b in state['versions'][-1]['blocks'][3:4]),'')
                if eid not in ids and (not facts.get(eid) or facts[eid].removeprefix('商家补充：') not in note):
                    group = 0
            q = batch[i]
            if group == 1 and asks_measurement_method(q) and not describes_measurement(facts[eid]):
                group = 0
            groups[group].append({'q': q, 'count': counts[q], 'eid': eid, 'topic':row.get('topic','').strip()[:160] if isinstance(row.get('topic'),str) and row['topic'].strip() else q})
    return groups

def merchant_measurement_reply(text):
    """Accept an affirmative method; leave ambiguous questions pending."""
    import re
    if re.search(r'还是|或者|可能|大概|好像|不知道|不确定|没说|[?？]',text):
        return False
    flat=r'平铺|铺平|摊平|摊开|铺开|平放|单面(?:宽|量)?|半胸围|半围|两(?:侧|边)腋下|(?:左|一侧)腋下.{0,10}(?:右|另一侧)腋下'
    around=r'整圈|全围|周长|一周测量|(?:绕|围|量)(?:着|了|衣服|衣身|胸部|胸口|胸围|身体|软尺|一共|整整|整个)*一(?:整)?[周圈]|一整圈'
    methods=set()
    for part in re.split(r'[，,。；;]|而是',text):
        if re.search(r'不是|并非|没有|未按|不按|不算',part):continue
        for key,pattern in [('flat',flat),('around',around)]:
            if re.search(pattern,part):methods.add(key)
        if not methods and describes_measurement(part):methods.add('method')
    return len(methods)==1
