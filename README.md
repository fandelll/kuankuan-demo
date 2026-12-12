# 款款 AI · 商品详情页修订

[打开在线案例](https://fandelll.github.io/kuankuan-demo/)

上传商品页和买家咨询，核对本款资料，审核并导出修订长图。在线版沿用本地界面与 Python 样例逻辑。首次操作时浏览器从 jsDelivr 加载 Pyodide，处理在本机浏览器内完成。进入「查看效果样例」，在对照图下点击「用这组素材试试」即可载入开衫案例。网页使用本地规则，不调用付费模型。

## 本地连接真实模型

下载仓库 ZIP 并解压，进入项目目录。使用 Python 3.9 或更新版本运行：

```bash
python3 runtime/app.py --live
```

按终端提示输入自己的 OpenAI API Key，再通过首页的原页上传表单选择自己的素材。省略 --live 可以运行免 Key 的本地案例。模型请求发送至 OpenAI；费用归该 Key 所属项目。仓库包含模拟开衫咨询、商品页素材和折叠手冲壶验证案例，在线展示图片经过压缩。

## 验证

```bash
python3 examples/kettle/check.py
python3 examples/kettle/check.py --live
```

第一条验证本地规则，第二条使用真实模型。runtime/skills 存放证据核对与文案修订技能。在线版用 web/bridge.js 将接口请求转发给浏览器工作线程，以 IndexedDB 保存当前浏览器的任务。
