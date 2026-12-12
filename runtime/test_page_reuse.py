import unittest
from skills.session import saved_page_answer
from skills.verify import verify

class PageReuse(unittest.TestCase):
    def test_current_content_and_variant(self):
        b=['说明','从两端测量。']
        record=dict(questions=['A 款怎么量？'],block=b)
        state={'versions':[dict(n=2,approved=True,answeredQuestions=[record])]}
        self.assertEqual(saved_page_answer(state,['A 款怎么量?'],[b])['status'],'covered')
        self.assertIsNone(saved_page_answer(state,['B 款怎么量?'],[b]))
        self.assertIsNone(saved_page_answer(state,['A 款怎么量?'],[['说明','测量时折叠']]))
        self.assertIsNone(saved_page_answer({'versions':[]},['A 款怎么量?'],[b]))
    def test_private_source_selected_for_already_visible_method(self):
        method='打开支架，从底座量到顶端。'
        q='标称 18 厘米是如何测量的？'
        pools={'read_page':{'P1':'量法：'+method},'read_material':{'E5':'商家补充：测量方法；'+method}}
        actions=iter([dict(action='read_material'),dict(action='verify',sources=['E5'],answer='18 厘米的量法是'+method)])
        def call(role,ctx):
            if role=='topic_action':return next(actions)
            return dict(ok=True)
        result=verify('高度',[q],pools,call,lambda *a:None,[])
        self.assertEqual((result['status'],result['citations']),('covered',['P1']))
