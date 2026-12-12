import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
import app
import engine
import intake

class IntakeTests(unittest.TestCase):
    def test_import_classify_and_suspend(self):
        calls = []
        def model(role, context, image=None):
            calls.append(role)
            if role == 'page':
                return {'name':'针织开衫', 'sections':[{'text':'本款衣长 68 cm', 'y':45}]}
            if role == 'classify':
                return {'rows':[{'i':0,'group':1,'eid':'E1'}, {'i':1,'group':0,'eid':'E1'}]}
            if role == 'plan':
                return {'steps':['核对试穿资料']}
            return {'action':'ask','arg':{'question':'有这款的试穿记录吗？'}}
        with tempfile.TemporaryDirectory() as folder, patch.object(app,'DB',Path(folder)/'test.db'), patch('app.OpenAIModel',return_value=model), patch('agent_loop.OpenAIModel',return_value=model):
            s = app.change({'op':'import','mode':'model','name':'未命名商品','images':[engine.sample_image('pack','base')]})
            def act(op, **fields):
                return app.change(dict(fields,op=op,id=s['id'],revision=s['revision']))
            self.assertEqual(s['name'],'针织开衫')
            self.assertEqual(s['screenText'][0][0]['eid'],'E1')
            s = act('classify',questions='衣长多少？\n衣长多少？\n穿上宽松吗？')
            self.assertEqual(s['groups'][1][0]['count'],2)
            s = act('revise',questions='穿上宽松吗？')
            self.assertTrue(s['pending'])
            self.assertEqual(len(s['versions']),1)
            self.assertEqual(calls,['page','classify','plan','act'])

    def test_bad_classification(self):
        state={'facts':[], 'versions':[{'blocks':[]}]}
        with self.assertRaises(ValueError):
            intake.classify(state,'问题',lambda *args:{'rows':[{'i':0,'group':1,'eid':'E999'}]})
