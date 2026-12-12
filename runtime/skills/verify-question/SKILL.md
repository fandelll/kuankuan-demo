---
name: verify-product-question
description: 核对单个商品疑问，区分原页已答、内部资料可补写和仍需商家确认。
---
入口为 skills.verify.verify(topic, questions, pools, call, log, plan)。pools 分为 read_page 和 read_material，均以本款证据编号映射原文。questions 放同一规格、同一意图的问法。通用动作循环由模型根据本轮观察选择来源和验证动作，最多六次。核对事实的完整性后才允许返回 covered 或 ready。waiting 保留给商家的原问题。引用包含原文，方便独立复查。其他商品和同行参考不能作为事实。
验收：原页只有数值，买家问量法，应继续查资料。内部说明明确量法，可出稿。原页已有同一说明，保留原页。调用者负责隔离商品、持久化状态以及商家后续回复。
