"""Validate screenshot geometry and the merchant-approved presentation layer."""
import base64
import math
import re
import engine

INSTRUCTIONS = """同时识别商家自制的商品详情长图正文，包括正文中的品牌故事、参数、商品展示和洗护等。
在 layout 返回 {keep:布尔值,top:0到100,bottom:0到100,blocked:[{x,y,w,h,label}],font:"sans或serif",size:正文字号相对于图片宽度的百分比,color:"#六位色值",weight:400或500或600}。
坐标百分比相对于整张输入图。top 和 bottom 为保留正文的上下边界。纯平台商品摘要、尺码助手、评价、推荐、价格说明等 keep=false；
混合截图必须裁掉正文之前或之后的区域，包括平台操作栏。纯原始长图可保留全部。仅在保留区内部，把挡住原内容的浮层如试穿按钮或返回顶部按钮圈入 blocked；
不要推测被遮挡内容。字体取本品正文风格，无法确定用 sans、3、#242424、400。"""

def percent(value):
    if type(value) not in (int, float) or not math.isfinite(value) or not 0 <= value <= 100:
        raise ValueError('坐标应为 0 至 100 的百分数')
    return value

def style(data):
    if not isinstance(data, dict):
        data = {}
    result = {'font':data.get('font') if data.get('font') in ('sans','serif') else 'sans',
              'size':max(1.5,min(8,percent(data.get('size',3)))),
              'weight':data.get('weight') if data.get('weight') in (400,500,600,700) else 400,
              'color':data.get('color') if re.fullmatch(r'#[\da-fA-F]{6}',str(data.get('color'))) else '#242424'}
    font = data.get('file')
    if font:
        if not isinstance(font,str) or len(font)>7000000:
            raise ValueError('请上传小于 5 MB 的字体文件')
        binary=base64.b64decode(font,validate=True)
        if binary[:4] not in (b'OTTO',b'\x00\x01\x00\x00') or len(binary)>5000000:
            raise ValueError('请选择有效的 TTF 或 OTF 字体文件')
        result.update(file=font,name=str(data.get('name','品牌字体'))[:100])
    return result

def bounds(data):
    if not isinstance(data,dict) or type(data.get('keep')) is not bool:
        raise ValueError('未取得可靠的正文边界，请人工核对')
    top,bottom=percent(data.get('top',0)),percent(data.get('bottom',100))
    if not data['keep'] and top>=bottom: top,bottom=0,100
    if top>=bottom: raise ValueError('正文结束位置应在起点下方')
    issues=[]
    for box in data.get('blocked',[])[:12]:
        x,y,w,h=[percent(box[k]) for k in ('x','y','w','h')]
        if w and h and y<bottom and y+h>top:
            issues.append(dict(x=x,y=y,w=min(w,100-x),h=min(h,100-y),label=str(box.get('label','浮层遮挡'))[:80]))
    return dict(keep=data['keep'],top=top,bottom=bottom,blocked=issues)

def suggestion(data):
    try:
        return dict(bounds(data),style=style(data))
    except (KeyError,TypeError,ValueError):
        return None

def apply(state,body):
    op=body['op']
    originals=state['originalImages']
    if op=='restore_scan':
        from agent_loop import OpenAIModel
        index=body['index']
        if type(index)!=int or not 0<=index<len(originals):raise ValueError('截图编号无效')
        model=OpenAIModel()
        result=model('geometry',{'page':index+1,'all_pages':len(originals)},originals[index])
        plan=suggestion(result.get('layout'))
        if plan is None:raise ValueError('未识别出边界，请重试或手动调整')
        state.setdefault('geometry',[None]*len(originals))[index]=plan
        state.setdefault('modelCalls',[]).extend(model.calls)
        return
    if op in ('restore_save','restore_draft'):
        rows=body['rows']
        if not isinstance(rows,list) or len(rows)!=len(originals):
            raise ValueError('正文段数与原图不符')
        draft=[]
        for row in rows:
            item=bounds(row)
            item.update(newFrame=row.get('newFrame') is True,checked=row.get('checked') is True,style=style(row.get('style')))
            if row.get('replacement'):
                engine.start('upload',row['replacement'],'','','model')
                item['replacement']=row['replacement']
            draft.append(item)
        state['restoreDraft']=draft
        if op=='restore_draft':return
    if op=='restore_style':
        state['noteStyle']=style(body['style'])
    elif op=='restore_save':
        segments=body['segments']
        if not isinstance(segments,list) or not 1<=len(segments)<=len(originals):
            raise ValueError('请至少保留一段详情正文')
        prior=-1
        for segment in segments:
            i=segment['source']
            if type(i)!=int or not prior<i<len(originals):raise ValueError('正文顺序错误')
            prior=i
            if percent(segment['top'])>=percent(segment['bottom']):raise ValueError('裁切范围无效')
            engine.start('upload',segment['image'],'','','model')
        state['cleanSegments']=segments
        state['restoreRequired']=False
        if 'noteStyle' not in state: state['noteStyle']=style(body.get('style'))
        engine.record(state,'确认详情长图',f'从 {len(originals)} 张截图保留 {len(segments)} 段正文')
    else:raise ValueError('未知还原操作')
    state['approval']=None
