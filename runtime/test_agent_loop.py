"""Controller tests with injected model responses; no online inference is implied."""
import unittest
import agent_loop as A
import engine as E

def cmd(name,**args):return {'action':name,'arg':args}
class StandIn:
 def __init__(self):self.roles=[];self.actions=[]
 def __call__(self,role,c,image=None):
  self.roles.append(role)
  if role=='plan':
   if c['previous_plan'] and any(x['action']=='replan' for x in c['observations']):return {'steps':['依据缺失，先制作可核实页面并询问']}
   return {'steps':['检查需求与已有证据','交付']}
  if role=='vision':return {'visible':['有前袋的双肩包']}
  if role=='audit':return {'ok':True,'findings':['规格数字有本品资料支持']}
  used=[v['action'] for v in c['observations']]
  if c['questions'] and '发货' in c['questions'][0]:d=cmd('finish',reason='单笔订单问题，保留当前页')
  elif not c['current_page'] and 'inspect_image' not in used:d=cmd('inspect_image')
  elif 'read_facts' not in used:d=cmd('read_facts')
  elif not c['current_page'] and 'search' not in used:d=cmd('search',category='双肩包')
  elif not c['current_page'] and 'replan' not in used:d=cmd('replan',reason='缺少隔层实测，先出图文稿再补问')
  elif 'draft' not in used:
   d=cmd('draft',blocks=[['首屏','双肩包'],['收纳','拉链袋'],['参数','容量 15 L'],['选购','按实测尺寸选择' if c['new_evidence'] else '适配情况待确认']],citations=[['E1'],['E6'],['E3'],[]])
  elif not c['review_passed']:d=cmd('audit')
  elif 'complete' not in used:d=cmd('complete')
  elif c['current_page']:d=cmd('finish',reason='已按补充资料更新选购说明')
  else:d=cmd('ask',question='请提供隔层实测尺寸')
  self.actions.append(d['action']);return d
class Tests(unittest.TestCase):
 def test_create_replan_observe_resume(self):
  s=E.start('pack','','','说明电脑适配','model');m=StandIn();A.run_agent(s,m)
  self.assertIn('vision',m.roles);self.assertEqual(m.roles.count('plan'),2);self.assertTrue(s['pending']);self.assertEqual(len(s['versions']),1)
  old=s['versions'][-1]['blocks'];old[0][0]='运营手改标题';s['pending']=None;s['facts'].append('隔层净尺寸 32 cm');s['intent']='revise';m=StandIn();A.run_agent(s,m,'隔层净尺寸 32 cm')
  self.assertEqual(old[:3],s['versions'][-1]['blocks'][:3]);self.assertNotIn('vision',m.roles);self.assertNotIn('search',m.actions);self.assertIsNone(s['pending'])
 def test_order_no_change(self):
  s=E.start('pack','','','','model');E.make_version(s,E.seed_blocks(s),'首版');s['intent']='revise';s['focus']=['何时发货'];m=StandIn();A.run_agent(s,m)
  self.assertEqual(m.actions,['finish']);self.assertEqual(len(s['versions']),1)
 def test_budget(self):
  s=E.start('pack','','','','model')
  with self.assertRaisesRegex(ValueError,'行动预算'):A.run_agent(s,lambda role,c:{'steps':['检查']} if role=='plan' else cmd('finish',reason='提前结束'))
  self.assertFalse(s['versions'])
if __name__=='__main__':unittest.main()
