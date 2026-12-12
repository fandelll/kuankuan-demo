---
name: revise-with-evidence
description: 为已经核实的单个购买疑问制作局部说明，检查引用、规格和适用条件，必要时根据反馈重写一次。
---
入口为 skills.revise.revise(state, item, call, log)。item 来自核对能力，包含 topic、questions、answer、citations 和 quotes。输出 drafted 和标题正文，或 blocked 与审稿意见。程序核对引用和数值，模型检查文字是否保留条件与例外。第一次核对失败时将上一稿和具体意见一起送回，第二次失败保留原文。由调用者按原图证据定位、排版并提交商家审核，skill 本身不会发布或修改源图。
验收：原文含外置电源条件，草稿只写续航数字时应返工；连续无法通过时不得提交。有其他问题等待补料时，本项仍可单独完成。
