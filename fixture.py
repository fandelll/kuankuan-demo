"""Simulated provider, used only with --self-test."""
def install(app):
    import agent_loop
    class Fixture:
        def __init__(self): self.calls=[]
        def __call__(self,role,ctx,image=None):
            from pathlib import Path
            import base64
            fact='使用标准纸架时，支持宽度为 18 至 42 毫米的标签纸。'
            if role=='page':
                lines=['型号：LP-4']
                if base64.b64decode(image.split(',')[1])==(Path(__file__).parent/'with.png').read_bytes():lines.append(fact)
                return dict(sections=[dict(text=line,y=i*10) for i,line in enumerate(lines)])
            ids=[k for k,v in ctx.get('facts',{}).items() if fact in v]
            if role=='classify':
                return dict(rows=[dict(i=i,group=2 if '订单' in q else int(any(k in ctx['page_evidence_ids'] for k in ids)),eid='' if '订单' in q or not ids else ids[0],topic='订单' if '订单' in q else '纸宽') for i,q in enumerate(ctx['questions'])])
            if role=='plan':return dict(steps=['核对兼容纸宽及适用条件'])
            if role=='topic_action':
                seen={k:v for o in ctx['observations'] for k,v in o.get('evidence',{}).items() if fact in v}
                if seen:return dict(action='verify',sources=[next(iter(seen))],answer=fact)
                for action in ('read_page','read_material'):
                    if action in ctx['available']:return dict(action=action)
                return dict(action='ask',question='请提供适用纸宽范围。')
            if role=='topic_check':return dict(ok=any(fact in v for v in ctx['facts'].values()))
            if role=='topic_write':return dict(title='适用纸宽',body=fact)
            if role=='evidence':return dict(items=[dict(topic=t,sources=ids,question='请提供适用纸宽范围。' if not ids else '') for t in ctx['topics']])
            if role=='reply_check':return dict(relevant=fact in ctx['reply'],reason='回复未说明适用纸宽。')
            if role=='audit':return dict(ok=True,findings=['与原文相符'])
            raise ValueError(role)
    app.OpenAIModel=agent_loop.OpenAIModel=Fixture
