# 模板库（提示词模板）功能设计

> 状态：已实现（2026-11-14；M1/M2 核心 + M4 部分；M3 双方档案 UI 未接）　｜　日期：2026-11-14　｜　基线：灵犀 v1.1.1 / DB schema v7
> 目标版本：v1.2（已落 schema v7）　｜　范围：新增「模板库」模块；现有模块行为保持兼容
> 关联文档：[启动中心设计](launcher-feature-design.md)（文档结构参照）、[P0 任务说明](p0-task-brief.md)（验收口径参照）
> 原型：[prompt-template-demo.html](prompt-template-demo.html)（纯静态演示，不接应用）

![模板库 · 填写页（交互原型）](prompt-template-demo.png)

---

## 0. 结论（TL;DR）

1. **有高度相似的开源项目，但没有一个能直接满足你的场景。** 最接近的是 [PromptHub](https://github.com/legeling/PromptHub)（Electron + SQLite、变量模板、复制时替换、版本历史），其次是 [prompt-maker-studio](https://github.com/chrysogonus/prompt-maker-studio)（分区 + `{{变量}}` + 版本对比）和 Cherry Studio 的提示词管理（`${变量}` + Tab 跳转）。它们解决“存 / 管 / 复制”，都不解决“合同条款复用 + 业务字段 + 标准合同骨架”。
2. **建议做成「模板库」而不是“提示词记事本”。** 核心闭环是：选模板 → 填 3~8 个业务字段 → 预览 → 一键复制 → 粘贴给任意 AI。默认界面是**表单**，不是长文本编辑器；编辑器是低频的“改模板”入口。
3. **合同场景的关键不是变量，是片段库。** 把“违约责任 / 保密 / 争议解决 / 验收 / 解除”等做成可复用、可统一升级的**条款片段**，模板用 `{{> clause_xxx}}` 引用，才能真正做到“标准合同”；否则只是把一段长提示词存起来。
4. **不调用模型（v1）。** 复制粘贴模式模型无关、零 Key、零网络、零费用，也符合现有“本地优先”定位。真要做“软件内直接生成”，放到 v2，并复用 `safeStorage` 加密存 Key，而不是新增一套明文配置。
5. **工作量：MVP 约 6~8 人日，合同专项再加 3 人日，增强（版本/导入导出/热键）再加 2~3 人日。** 具体分期见 §10。

---

## 1. 需求理解

### 1.1 你的原话拆解

> “工作时涉及到固定的模板生成，例如项目谈好了，准备拟合同，需要有一份模板。但是不是传统的模板，是提示词模板，我可以在软件内部修改提示词的部分内容，然后直接复制发给 AI，可以直接生成一份标准的合同。”

拆成四件事：

| # | 要解决的问题 | 产品含义 |
|---|---|---|
| 1 | 固定场景反复出现（拟合同、报价、方案、纪要……） | 需要**模板库**，按业务分类、可搜索、可收藏 |
| 2 | 不是 Word 模板，是提示词模板 | 产出物是**一段可直接发给 AI 的文本**，不是 `.docx` |
| 3 | 每次只改“部分内容” | 需要**变量**与**表单**，而不是每次改整段提示词 |
| 4 | 生成“标准合同” | 需要**标准骨架 + 条款片段 + 输出约束 + 合规提示**，不只是变量替换 |

### 1.2 典型动作链（合同的例子）

1. 项目谈好，打开灵犀 → `Ctrl+Shift+P` 直达模板库。
2. 选「销售合同生成」→ 表单已带上次的值（甲方、我方公司、付款方式）。
3. 改 5 个字段：乙方、标的、金额、期限、是否含保密条款。
4. `Ctrl+Enter` 复制 → 粘贴到 DeepSeek / ChatGPT / Claude。
5. AI 输出合同草稿 → 人工审阅、微调、定稿。
6. 下次同样流程，模板和条款都不用重写；改一条条款，所有引用它的合同模板同时生效。

### 1.3 现有做法为什么不够

| 现有做法 | 问题 |
|---|---|
| 把提示词存进剪贴板收藏 | 能存不能“填”；每次仍要手工改多处；容易漏改 |
| 把提示词放 Word / 记事本 | 找不到、版本混乱、改坏了无法回滚 |
| 每次重新写提示词 | 质量不稳定；条款表述不一致；重复劳动 |
| 直接用 AI 的“自定义指令” | 受平台限制；不能按项目切换；不能沉淀条款库 |

### 1.4 边界（本模块不做什么）

- **不生成合同文件**（Word/PDF 排版、签章、比对）——这是文档装配问题，未来可接 `docxtemplater`，不是本期。
- **不做合同审查 / 风险识别**——需要法律规则库或模型，本期只做“起草提示词”。
- **不做云端同步、多人协作、模板市场**——本地优先；分享用文件导入导出。
- **不替代律师**——输出物是草稿，模板内置免责提示。

---

## 2. 开源调研

### 2.1 总体结论

按相关度分三组：

- **A. 提示词管理 / 模板库**：直接同类，功能可借鉴，但都偏“通用 prompt 管理”，没有合同业务字段与条款库。
- **B. 文档装配 / 引导式表单**：不是提示词工具，但“问卷 → 变量 → 产出”的交互模型非常适合合同，值得借。
- **C. 法律 / 合同 AI 资源**：提供条款分类、法律提示词写法、合规模板，可作为内容源。

**没有任何一个项目同时具备：本地桌面端 + 变量表单 + 条款片段库 + 一键复制给 AI + 合同业务字段。** 这就是本模块的差异化空间。

### 2.2 对照表（A：提示词管理）

| 项目 | 形态 / 技术栈 | 许可证 | 可借鉴 | 不适合直接用的原因 |
|---|---|---|---|---|
| [PromptHub](https://github.com/legeling/PromptHub)（约 1.8k★） | Electron + React + Tailwind + SQLite，本地优先 | **AGPL-3.0** | 变量 `{{variable}}` 复制时替换；文件夹/标签；版本历史、对比、回滚；全文搜索；备份/WebDAV | 代码不能并入闭源项目；是独立 App，不融入灵犀工作流；无条款片段 |
| [prompt-maker-studio](https://github.com/chrysogonus/prompt-maker-studio) | FastAPI + Next.js，自托管 | Apache-2.0 | “粘贴一段 prompt → AI 拆成分区模板”；分区 + `{{变量}}`；版本对比/恢复；填完复制 | 需要服务端与浏览器；面向开发者；无业务字段类型 |
| [Cherry Studio](https://github.com/CherryHQ/cherry-studio)（约 53k★） | Electron + React，AI 客户端 | **AGPL-3.0** | 提示词管理用 `${变量}`，**Tab 在变量间跳转**；全局快捷短语；提示词可排序 | 是完整 AI 客户端，体量太大；AGPL；变量是纯文本替换，无类型/校验 |
| [prompts.chat](https://github.com/f/awesome-chatgpt-prompts)（原 awesome-chatgpt-prompts，约 177k★） | Next.js 站点 + 公共提示词库 | 仓库标 NOASSERTION（内容另有声明） | `${变量:默认值}` 语法；**先填表、再编译、最后复制**的流程；公共库的导入格式 | 以“公开分享”为中心，不是本地工作台；无版本/片段 |
| [prompt-registry](https://github.com/cognitioncommons/prompt-registry) | Python 库 + CLI，YAML 存储 | **无 LICENSE**（默认版权保留） | 变量校验（render 前检查必填）；YAML 作为可读存储；版本目录 | 无 UI；Jinja2 对非技术用户过重；许可证不明，代码不可复用 |
| [cuebit](https://pypi.org/project/cuebit/) | Python，本地优先 registry + Streamlit | 见 PyPI | 版本历史/血缘、别名、标签、变量自动检测与校验、版本 diff | 面向工程团队；无可编辑表单；无可视化模板编辑 |
| [Pezzo](https://github.com/pezzolabs/pezzo)（约 3.3k★） | TS 服务端 + Postgres | Apache-2.0 | “草稿 → 发布”版本模型；即时部署；调用观测；Playground | 面向团队与服务端，个人桌面用不上；运维成本高 |
| [Langfuse](https://github.com/langfuse/langfuse)（约 37k★） | TS 服务端 | 核心 MIT，企业目录另授权（GitHub 标 NOASSERTION） | **版本 + 标签**（production/staging）管理；Prompt Playground；缓存 | 观测平台，模板管理只是附属；过重 |
| [promptfoo](https://github.com/promptfoo/promptfoo)（约 27k★） | Node CLI | MIT | 用测试用例评估模板版本（未来可做“哪版生成效果好”） | 命令行/工程向，无编辑 UI；不是本模块依赖 |

### 2.3 对照表（B：文档装配 / 引导式表单）

| 项目 | 形态 | 许可证 | 可借鉴 | 边界 |
|---|---|---|---|---|
| [docassemble](https://github.com/jhpyle/docassemble)（约 1k★） | Python Web，问卷式文档装配 | MIT | **“只问需要的字段”**：变量有依赖、必填、默认值；问卷可以分步；答案可保存复用 | 产出是文档不是提示词；Python 服务端；交互偏重 |
| [docxtemplater](https://github.com/open-xml-templating/docxtemplater)（约 3.6k★） | JS 库，docx/pptx/xlsx 模板 | 核心 MIT，部分模块商业授权 | 模板占位符 + 条件 + 循环的成熟语义；未来“AI 产出 → Word 定稿”可用 | 本期不需要；商业模块有授权成本 |
| [DocuSeal](https://github.com/docusealco/docuseal)（约 19k★） | Rails，PDF 表单与签署 | **AGPL-3.0** | 字段类型（文本/日期/复选/下拉/签名）与“模板 + 字段”数据模型 | 是签署产品，不是提示词；AGPL |

### 2.4 对照表（C：法律 / 合同 AI 资源）

| 项目 | 内容 | 许可证 | 用法 |
|---|---|---|---|
| [LangGPT](https://github.com/langgptai/LangGPT)（约 12.7k★） | 结构化提示词框架：Role / Profile / Goals / Constraints / Skills / Rules / Workflow / Initialization | Apache-2.0 | 作为「合同模板骨架」和「模板体检」规则的依据 |
| [UltimateLegalAILibrary](https://github.com/AndriusPetrenas/UltimateLegalAILibrary) | 法律系统提示、提示模板、RAG 工作流合集 | 仓库标 NOASSERTION | 只做内容灵感；质量与许可需逐条确认，不直接分发 |
| [CUAD](https://github.com/TheAtticusProject/cuad) | 合同条款分类数据集（NeurIPS 2021） | 仓库无 LICENSE | 借条款分类法（管辖、终止、赔偿、保密、知识产权、不可抗力……）设计片段分类；不复制数据 |
| [OpenContracts](https://github.com/Open-Source-Legal/OpenContracts)（约 1.5k★） | 合同/文档分析、标注、RAG | MIT | 条款体系与“合同结构化”思路；不是生成工具 |
| 商业参照（不涉及代码） | HotDocs / Contract Express / 法大大 / 契约锁 / e签宝 | — | “模板 + 字段 + 条款库”的产品形态早已被验证；差异在“提示词”而非“合同文件” |

### 2.5 从开源项目学到的 7 个设计点

1. **变量必须有“表单态”**（PromptHub、prompts.chat、Cherry Studio）：用户不该为了改 3 个词去读 2000 字。
2. **复制前编译**（prompts.chat）：占位符必须在复制瞬间被替换干净，不能让 `{{}}` 漏给 AI。
3. **Tab 在变量间跳转**（Cherry Studio）：比鼠标点选快，是高频操作的廉价优化。
4. **版本历史 + 对比 + 回滚**（PromptHub、prompt-maker-studio、cuebit）：提示词是“会迭代的代码”，改坏了要能回去。
5. **“粘贴一段话 → 自动结构化”**（prompt-maker-studio）：降低第一次建模板的门槛，适合把现有提示词迁进来。
6. **引导式问卷**（docassemble）：只问缺失字段、支持默认值与依赖，是合同场景最贴切的交互模型。
7. **结构化框架**（LangGPT）：标准合同提示词应有固定骨架，而不是一段散文；这也让“模板体检”有规则可依。

### 2.6 许可证提醒（重要）

本项目 `package.json` 为 `UNLICENSED`（闭源、保留所有权利）。因此：

- **AGPL-3.0**（PromptHub、Cherry Studio、DocuSeal）：**不可复制代码、样式文件或组件**；只能参考交互与信息架构，并自行独立实现。分发桌面软件同样触发 AGPL 的源码提供义务，别赌。
- **Apache-2.0 / MIT**：可复用代码，但需保留版权与许可声明；建议仍然“只借思路、自己写”，避免引入外部维护负担。
- **无 LICENSE**（prompt-registry、CUAD）：默认版权保留，**不要复制代码/数据**。
- 本文不构成法律意见；真要复用，逐仓库核对 `LICENSE` 与第三方依赖。

### 2.7 差异化定位

| 维度 | PromptHub 等 | 灵犀模板库 |
|---|---|---|
| 定位 | 通用 prompt 资产管理 | **业务模板工作台**（合同/报价/方案/纪要） |
| 输入 | 文本变量 | **业务字段**：甲方/乙方、金额（自动大写）、日期、条款勾选 |
| 复用单位 | 整条 prompt | **整条模板 + 条款片段**（改一处，全部生效） |
| 输出 | 复制文本 | 复制文本 + 字数/token 估算 + 未填提醒 + 剪贴板联动 |
| 分发 | 云同步/市场 | 本地文件导入导出（JSON/Markdown） |
| 生态 | 独立 App | 与剪贴板、收藏、任务追踪、消息中心同一工作台 |

---

## 3. 方案选择

### 3.1 三种做法

| 方案 | 做法 | 优点 | 缺点 | 结论 |
|---|---|---|---|---|
| A. 轻量收藏 | 在剪贴板收藏里加“变量替换” | 1~2 天，复用现成 | 没有分类/版本/片段；合同场景不够；收藏与模板语义混淆 | 否 |
| B. 文档模板引擎 | 接 docxtemplater，直接产 Word | 产出正式文件 | 不是“提示词”；排版/签章是另一个产品；本期需求不匹配 | 否（未来） |
| C. 内置 AI 客户端 | 软件内选模型、直接生成 | 体验最顺 | 要 Key、网络、费用、流式、错误处理；违背“复制给 AI”的轻模式 | 否（v2 可选） |
| **D. 本地模板工作台** | 模板 + 变量表单 + 片段库 + 复制 | 模型无关、零成本、可沉淀、与现有工作流贴合 | 需要自研渲染/编辑/版本 | **是** |

### 3.2 为什么 D 是对的

- **模型无关**：用户可能用 DeepSeek、Kimi、豆包、ChatGPT、Claude、通义；复制粘贴是唯一全兼容的方式。
- **零信任成本**：不存 API Key，不产生调用费用，不担心服务商变更。
- **可沉淀**：模板、条款、字段默认值都是资产；越用越快。
- **与灵犀一致**：本地优先、常驻秒开、快捷键直达；不需要新开一个 App。
- **可渐进**：先复制，后接模型；先合同，后报价/方案；数据结构不用推翻。

### 3.3 与现有模块的关系

| 模块 | 关系 | 本期 |
|---|---|---|
| 剪贴板 | 复制结果进入剪贴板历史（可关）；可从历史“存为模板” | 是（联动） |
| 收藏 | 模板可收藏；收藏内容可“转为模板” | M2 |
| 任务追踪 | 任务可带模板 id，生成时把任务标题/客户带入变量 | 否（v1.3 机会） |
| 消息中心 | 收到线索后用报价模板生成回复 | 否（v1.3 机会） |
| 密码本 | v2 存模型 API Key（复用加密能力） | 否 |
| 启动中心 | 无直接关系 | 否 |
| 设置 | 新增热键、复制行为、个人档案 | 是 |

---

## 4. 产品设计

### 4.1 命名与入口

- 功能名：**模板库**；副标题/说明用“提示词模板”，避免和 Word 模板混淆。
- 侧栏位置：`工作台` 分组，放在「启动中心」之后（第 6 项）。
- 图标：`📝`（与现有 emoji 风格一致）。
- 代码命名：`prompt`；IPC 前缀 `prompt:`；表前缀 `prompt_`；页面组件 `PanelPrompts.vue`。
- 全局热键：`Ctrl+Shift+P`（P = Prompt），打开控制板并直达模板库；可在设置页改键。

### 4.2 信息架构

```
模板库
├─ 左：分类（CategoryNav 复用）
│   ├─ 全部模板（虚拟筛选，不落库）
│   ├─ 我的模板（默认分类，不可删）
│   ├─ 合同
│   ├─ 办公
│   ├─ 通用
│   └─ ＋新建分类
├─ 中：模板列表
│   ├─ 搜索框（标题/描述/正文/标签）
│   ├─ 标签筛选 + 仅收藏
│   └─ 行：标题 / 描述 / 变量数 / 标签 / 最近使用
└─ 右：模板详情
    ├─ 头：标题、分类、标签、版本徽标、收藏、更多（复制/导出/删除）
    ├─ 页签：填写 | 预览 | 编辑 | 历史
    ├─ 填写：按 group 分组的字段表单
    ├─ 预览：渲染结果（值高亮、未填标记）
    ├─ 编辑：全屏编辑器 + 变量面板 + 体检
    └─ 历史：版本列表、对比、恢复、标记好用
```

### 4.3 页面布局（1200×760 窗口）

```
┌ 216 ┬──────────────────────────────────────────────────────────────┐
│ 灵犀 │ 模板库                                    Ctrl+Shift+P 直达   │
│      ├────────┬──────────────┬──────────────────────────────────────┤
│ 剪贴板│ 分类    │ 🔍 搜索…      │ 销售合同生成            ★  ⋯        │
│ 密码本│ 全部 12 │ ＋新建模板    │ 合同 · 11 变量 · v3 · 今天用过       │
│ 消息  │ 合同  8 │──────────────│ [填写] [预览] [编辑] [历史]          │
│ 任务  │ 办公  3 │ 销售合同生成  │                                      │
│ 启动  │ 通用  1 │ 11 变量 ★    │ 合同类型  [销售合同 ▾]               │
│ 模板库│        │ 服务合同生成  │ 甲方      [________________] *       │
│      │        │ 8 变量       │ 乙方      [________________] *       │
│ 设置  │        │ NDA 保密协议  │ 标的      [________________] *       │
│      │        │ 5 变量       │ 金额      [ 100000 ] 元              │
│      │        │ 会议纪要      │           大写：壹拾万元整（自动）    │
│      │        │ 6 变量       │ 期限      [2026-11-20] ~ [2027-05-19]│
│      │        │              │ □ 含保密条款  □ 含知识产权条款        │
│      │        │              │                                      │
│      │        │              │ 未填 1 项 · 约 1,240 字 · 约 900 tokens│
│      │        │              │                 [预览] [复制 Ctrl+↵]  │
└──────┴────────┴──────────────┴──────────────────────────────────────┘
```

- 左分类 168px（`CategoryNav` 现成）；中列表 260px；右详情自适应（≈ 520px）。
- 960 最小宽度下：列表可折叠为图标/下拉；详情优先。
- 编辑页签使用**全屏模态**（覆盖控制板内容区），避免 520px 宽写长文。

### 4.4 使用流程（高频路径）

1. 进入模板库 → 默认选中「全部模板」，列表按“收藏 → 最近使用 → 更新时间”排序。
2. 选中模板 → 默认「填写」页签；自动聚焦第一个空必填项。
3. 字段值来源优先级：**上次填写值 > 模板默认值 > 内联默认值 > 空**。
4. 填写时实时显示“未填 N 项”；不阻断复制（有些模板故意留空让 AI 追问）。
5. `Ctrl+Enter` 或点「复制」→ 渲染 → 写剪贴板 → toast：`已复制 1,284 字 · 6 个变量`。
6. 复制成功后可点 toast 里的「查看剪贴板」跳转（可选）。

> 列表行 hover 提供「快速复制」：仅当模板无变量、或所有变量都有默认值时出现；否则必须进入填写页，避免把上次值误当成本次输入。
>
> 预览页支持「临时编辑」：在渲染结果上直接改，只影响本次复制，不写回模板。一次性的措辞调整不应污染模板，也不该逼用户去「编辑」页改源文。

### 4.5 编辑流程（低频路径）

1. 「编辑」→ 全屏编辑器：左侧源码，右侧变量清单。
2. 输入 `{{` 触发变量名建议；工具栏：插入变量 / 插入片段 / 插入骨架 / 格式化。
3. 保存时自动解析变量：新增变量补默认元数据；删除变量保留元数据但标灰（可一键清理）。
4. 保存前体检：语法错误阻断保存；建议类问题只提示。
5. 保存成功 → 生成新版本（内容无变化则跳过）→ 回到「填写」。

### 4.6 状态与空态

| 状态 | 表现 |
|---|---|
| 首次进入 | 已预置 3 个内置模板 + 8 条条款片段；顶部一条“从示例开始”提示，可关闭 |
| 无模板 | 空态插画 + 「新建空白模板」「从剪贴板导入」「恢复内置模板」 |
| 搜索无结果 | “没有匹配的模板” + 清除筛选 |
| 变量全部有默认值 | 顶部显示“可直接复制”，复制按钮高亮 |
| 必填未填 | 字段红框 + 底部“未填 N 项”；复制时二次确认（可设置关闭） |
| 模板被删除 | 若在其他窗口打开，提示“模板已删除”，回到列表 |
| 语法错误 | 编辑页顶部红色条，定位到行；禁止保存，但保留草稿 |
| 临时编辑 | 预览页变为可编辑文本框；复制取当前文本；返回/恢复放弃改动，不落库 |

### 4.7 键盘

| 快捷键 | 作用 | 范围 |
|---|---|---|
| `Ctrl+Shift+P` | 打开控制板并进入模板库 | 全局（可改） |
| `Ctrl+F` / `/` | 聚焦搜索 | 模块内 |
| `↑` / `↓` | 列表上下选择 | 列表聚焦时 |
| `Ctrl+N` | 新建模板 | 模块内 |
| `Ctrl+S` | 保存（编辑态） | 编辑态 |
| `Ctrl+Enter` | 复制渲染结果 | 模块内 |
| `Tab` / `Shift+Tab` | 表单字段间移动；编辑器中跳到下一个变量 | 模块内 |
| `Esc` | 关闭全屏编辑器 / 清空搜索 | 模块内 |

> 说明：`Ctrl+Enter` 比 `Ctrl+C` 安全（不会和系统复制冲突）；复制按钮仍保留鼠标路径。

---

## 5. 模板语法与渲染

### 5.1 语法总表

| 语法 | 含义 | 示例 |
|---|---|---|
| `{{变量}}` | 变量占位 | `甲方：{{party_a}}` |
| `{{变量:默认值}}` | 带内联默认值（元数据没有 default 时采用） | `{{contract_type:销售合同}}` |
| `{{#if 变量}}…{{else}}…{{/if}}` | 条件块（真值：非空、非 `false`/`0`/`否`） | `{{#if has_confidentiality}}…{{/if}}` |
| `{{> 片段键}}` | 引入条款片段（可递归，深度 ≤ 3） | `{{> clause_breach}}` |
| `{{_today}}` 等 | 系统变量，自动填充，不进表单 | `签订日期：{{_today_cn}}` |
| `\{{` | 转义，输出字面量 `{{` | `示例：\{{name}}` |

**变量名规则**：中文、字母、数字、下划线，1~32 字符；不含空格与 `:|#/>`。例如 `party_a`、`甲方`、`amount_cn` 都合法。

**分隔符**：默认值分隔符同时接受半角 `:` 与全角 `：`（中文输入法下很常见），例如 `{{合同类型：销售合同}}` 与 `{{合同类型:销售合同}}` 等价；渲染后统一用解析出的值。

**为什么用 `{{}}` 而不是 `${}`**：

- 与 PromptHub、Langfuse、LangGPT 等生态一致，用户从网上抄模板时迁移成本低。
- `$` 在价格、代码、Shell 片段里太常见；`{{}}` 在自然语言与 JSON 示例里几乎不冲突。
- Cherry Studio 用 `${}` 也很好，但它是 AI 客户端内部格式；我们更需要“可复制、可分享、可读”。

### 5.2 渲染语义（关键决策）

| 情况 | 行为 | 理由 |
|---|---|---|
| 有值 | 原样替换，保留换行 | 不做 HTML 转义（输出是纯文本） |
| 空值 + 有默认值 | 用默认值 | 减少重复输入 |
| 空值 + 无默认值 | 默认替换为 `【待填写：甲方】` | 不让 `{{}}` 漏给 AI；AI 能理解“待填写”并追问 |
| 空值 + `empty_mode='keep'` | 保留 `{{甲方}}` | 给高级用户/AI 自动填参场景 |
| 空值 + `empty_mode='remove'` | 删除该占位 | 适合“整句可省略”的场景 |
| 条件为假 | 整块删除，并清理产生的连续空行 | 避免复制出一堆空行 |
| 片段不存在 | 渲染报错，阻断复制 | 静默失败会生成残缺合同，风险更高 |
| 片段循环引用 | 报错并指出环 | 防止无限递归 |

`empty_mode` 是**模板级**设置，默认 `placeholder`；在编辑页的高级设置里改。

### 5.3 变量类型

| 类型 | 表单控件 | 说明 | 渲染 |
|---|---|---|---|
| `text` | 单行输入 | 默认类型 | 原样 |
| `textarea` | 多行输入 | 地址、标的描述 | 原样（保留换行） |
| `select` | 下拉 | 合同类型、付款方式 | 取 label 或 value？**存 value，显示 label**；渲染 value |
| `date` | 日期选择 | 起止日期 | 默认 `YYYY-MM-DD`；可配 `date_cn` 派生 |
| `number` / `currency` | 数字输入 | 金额、数量 | 千分位可选；`currency` 自动生成大写 |
| `checkbox` | 勾选 | 是否含保密条款 | `true/false`，配合 `#if` |
| `entity` | 档案选择卡（M3） | 甲方/乙方 | 展开为多行文本 |
| `derived` | 只读 | 金额大写、日期中文 | 由 `derive` 规则计算，不存填写值 |

**变量元数据**（存 `variables_json`）：

```json
{
  "key": "amount",
  "label": "合同金额",
  "type": "currency",
  "required": true,
  "default": "",
  "placeholder": "不含税金额",
  "help": "单位：元；自动生成大写",
  "group": "交易信息",
  "sensitive": false,
  "options": []
}
```

派生变量：

```json
{
  "key": "amount_cn",
  "label": "金额大写",
  "type": "derived",
  "derive": { "from": "amount", "fn": "rmb" },
  "group": "交易信息"
}
```

内置 `fn`：`rmb`（人民币大写）、`date_cn`（2026年11月14日）、`upper`（英文大写，暂不用）、`trim`。**不做表达式、不做四则运算**：模板引擎一旦能算数，就要处理优先级、类型、错误，收益远小于风险。

### 5.4 片段（条款库）

片段是“二级模板”：

```sql
-- 片段示例
key: clause_breach
title: 违约责任
category: 合同条款
content: |
  违约责任：分别约定逾期付款、逾期交付、质量不合格三类情形的违约金计算方式；
  违约金上限不超过合同总价的 30%；明确损失赔偿范围与减损义务。
```

模板里：

```
{{#if has_breach}}
{{> clause_breach}}
{{/if}}
```

设计要点：

- **共享变量命名空间**：片段里的 `{{amount}}` 与主模板的 `{{amount}}` 是同一个值；同义变量自动复用，不要求用户填两遍。
- **片段可含变量**：如 `clause_confidentiality` 含 `{{confidential_years}}`；填表单时会自动出现在「片段变量」分组。
- **改一处，全部生效**：这是“标准合同”的关键；否则每个模板各存一份条款，迟早不一致。
- **类型只是分类**：`instruction`（给 AI 的起草要求）与 `verbatim`（要求原文纳入）不做渲染差异，靠内容自己写清楚；避免引擎复杂化。
- **删除保护**：片段被引用时，删除前提示“被 N 个模板引用”，可选“同时移除引用”（危险操作，二次确认）。

### 5.5 条件块

- 支持嵌套，但**建议不超过 2 层**；模板体检会对 >2 层给建议。
- `{{else}}` 可选；`{{/if}}` 必须匹配。
- 真值规则：`true`、非空字符串、非 `0` 数字为真；`false`、`0`、`否`、空为假。
- 不支持 `#each`（合同没有列表场景；报价明细未来可用“表格变量”单独设计）。

### 5.6 转义与冲突

| 场景 | 处理 |
|---|---|
| 提示词里要写 JSON 示例 `{"name": "x"}` | 单层 `{}` 不冲突，无需转义 |
| 要写 Handlebars 示例 `{{name}}` | 写成 `\{{name}}` |
| 要写 `{{` 字面量 | `\{{` |
| AI 输出里出现 `{{}}` | 与本引擎无关；复制的是输入，不是输出 |
| 模板里变量名重复 | 允许；共用同一个值 |
| 变量名与系统变量同名 | 禁止（`_` 前缀保留） |

**体检规则**（编辑页保存前）：

| 级别 | 规则 |
|---|---|
| 错误（阻断保存） | `{{#if}}` 未闭合；`{{> 片段}}` 不存在；片段循环引用；变量名为空/含非法字符；正文为空 |
| 警告（可保存） | 变量元数据未使用；必填变量无默认值；正文 > 6000 字（token 偏大）；条件嵌套 > 2 层；合同类模板缺少“违约责任/争议解决”关键词 |
| 提示 | 未设置输出格式；未写免责声明；变量数 > 12（考虑拆分模板） |

> “合同类模板缺少关键词”只对 `category=合同` 生效，且只提示不阻断——避免误伤 NDA 等特殊合同。

### 5.7 渲染管线

```
content + variables + values + snippets
  → tokenize（识别 \{{、{{#if}}、{{else}}、{{/if}}、{{> key}}、{{var:default}}）
  → build AST（条件块嵌套栈；未闭合报错）
  → expand snippets（深度优先，深度 ≤3，环检测）
  → collect variables（主模板 + 片段，去重；合并元数据）
  → resolve values（上次值 > 元数据默认 > 内联默认 > 空）
  → render（替换、条件裁剪、清理空行）
  → stats（字符数、CJK 数、估算 token、未填列表、使用的片段）
```

- 纯函数，放 `src/shared/prompts/template.ts`，主进程与渲染进程共用。
- 复杂度 O(n)；单次渲染 < 5ms（几千字），不需要 worker。
- **不做流式/增量渲染**：每次全量，逻辑简单、可测试。

### 5.8 字符与 token 估算

- 字符数：`[...text].length`（按 Unicode 码点，避免 emoji 算 2）。
- 估算 token：`ceil(CJK 字符数 × 1.5 + 非 CJK 字符数 ÷ 4)`，标注“粗估”，仅用于提醒，不承诺精确。
- 超过 8000 字给黄色提示“可能超出部分模型单次输入舒适区”。

---

## 6. 数据模型（schema v7）

### 6.1 SQL

```sql
-- 分类（默认分类「我的模板」不可删；「全部模板」是 UI 虚拟项，不落库）
CREATE TABLE IF NOT EXISTS prompt_categories (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT    NOT NULL UNIQUE,
  is_default INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

-- 模板
CREATE TABLE IF NOT EXISTS prompt_templates (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  title          TEXT    NOT NULL,
  description    TEXT,
  category_id    INTEGER REFERENCES prompt_categories (id) ON DELETE SET NULL,
  tags_json      TEXT    NOT NULL DEFAULT '[]',
  content        TEXT    NOT NULL,                 -- 含 {{变量}} / {{> 片段}}
  variables_json TEXT    NOT NULL DEFAULT '[]',    -- 变量元数据
  format         TEXT    NOT NULL DEFAULT 'markdown' CHECK (format IN ('markdown','text')),
  empty_mode     TEXT    NOT NULL DEFAULT 'placeholder'
                         CHECK (empty_mode IN ('placeholder','keep','remove')),
  is_favorite    INTEGER NOT NULL DEFAULT 0,
  sort_order     INTEGER NOT NULL DEFAULT 0,
  use_count      INTEGER NOT NULL DEFAULT 0,
  last_used_at   INTEGER,
  current_version INTEGER NOT NULL DEFAULT 1,
  source         TEXT    NOT NULL DEFAULT 'user'
                         CHECK (source IN ('builtin','user','imported')),
  builtin_key    TEXT    UNIQUE,                   -- 内置模板去重/重置用
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_prompt_cat  ON prompt_templates (category_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_prompt_used ON prompt_templates (is_favorite, last_used_at DESC);

-- 版本（保存时快照；内容 hash 相同则跳过）
CREATE TABLE IF NOT EXISTS prompt_template_versions (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  template_id    INTEGER NOT NULL REFERENCES prompt_templates (id) ON DELETE CASCADE,
  version        INTEGER NOT NULL,
  title          TEXT    NOT NULL,
  content        TEXT    NOT NULL,
  variables_json TEXT    NOT NULL DEFAULT '[]',
  format         TEXT    NOT NULL DEFAULT 'markdown',
  empty_mode     TEXT    NOT NULL DEFAULT 'placeholder',
  content_hash   TEXT    NOT NULL,
  note           TEXT,
  rating         INTEGER,                           -- 1~5，记录“哪版生成效果好”
  is_pinned      INTEGER NOT NULL DEFAULT 0,        -- 标记稳定版，不被清理
  created_at     INTEGER NOT NULL,
  UNIQUE (template_id, version)
);
CREATE INDEX IF NOT EXISTS idx_prompt_ver ON prompt_template_versions (template_id, version DESC);

-- 条款片段
CREATE TABLE IF NOT EXISTS prompt_snippets (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  key         TEXT    NOT NULL UNIQUE,             -- {{> key}} 引用名
  title       TEXT    NOT NULL,
  category    TEXT,
  content     TEXT    NOT NULL,
  tags_json   TEXT    NOT NULL DEFAULT '[]',
  builtin_key TEXT    UNIQUE,
  use_count   INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_prompt_snip_cat ON prompt_snippets (category, title);

-- 上次填写值（按模板；可全局关闭）
CREATE TABLE IF NOT EXISTS prompt_fill_state (
  template_id INTEGER PRIMARY KEY REFERENCES prompt_templates (id) ON DELETE CASCADE,
  values_json TEXT    NOT NULL,
  updated_at  INTEGER NOT NULL
);

-- 双方/客户档案（M3）
CREATE TABLE IF NOT EXISTS prompt_entities (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  kind        TEXT    NOT NULL CHECK (kind IN ('party','person','company')),
  name        TEXT    NOT NULL,
  fields_json TEXT    NOT NULL DEFAULT '{}',       -- 地址/法人/联系人/电话/开户行/账号
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
-- 说明：prompt_entities 在 v7 一次建好（空表无副作用），M3 再接入 UI，避免二次迁移。
```

### 6.2 迁移与种子

- `LATEST_SCHEMA_VERSION = 7`；`SCHEMA_SQL` 追加以上建表语句（幂等）。
- `migrate()` 增加 `if (current < 7) { database.exec(SCHEMA_SQL); seedPromptData(database); setSchemaVersion(database, '7') }`。
- 迁移前已有自动备份（`backupBeforeMigration`），无需额外逻辑。
- **种子数据**：
  - 默认分类「我的模板」（`is_default=1`，不可删）；「全部模板」由 UI 虚拟生成，不落库。
  - 3 个内置模板：销售合同生成、NDA 保密协议、会议纪要（`builtin_key` 唯一）。
  - 8 条条款片段：违约责任、保密、知识产权、不可抗力、争议解决、付款、验收、解除。
  - 种子只在 `builtin_key` 不存在时插入；用户改过的不覆盖；“恢复内置模板”按钮走显式 upsert。
- **回滚兼容**：旧版本（schema v6）打开 v7 库时，`current=7 > 6`，不会执行迁移；旧代码不查新表，可正常使用。新表数据保留，降级不丢。

### 6.3 版本策略

- **创建**时写入 v1 快照。
- **保存**时：标题/正文/变量/格式/空值策略任一变化 → `version = current_version + 1`，插入快照；无变化 → 不新增。
- **清理**：每模板保留最近 50 个版本；`is_pinned=1` 的永不清理；清理在保存后同步执行（单条 SQL）。
- **恢复**：把旧版本的正文/变量/格式/空值策略写入编辑器，保存后生成新版本（`note` 写“恢复自 v3”），**不做破坏性回滚**。
- **对比**：行级 diff（自实现 LCS，约 60 行；或引入 `diff` 包，MIT，体积小）。首版可只显示“新增/删除行数 + 并排文本”，不做词级 diff。
- **评分**：版本可打 1~5 星 + 备注“这版客户最容易接受”；用于个人经验沉淀（未来可接 promptfoo 做自动评估）。

### 6.4 搜索

- `LIKE '%kw%'` 覆盖 `title/description/content/tags_json`。
- **不用 FTS5**：SQLite 默认分词器不切中文，FTS5 对中文短语召回差；模板量级（几百条）下 `LIKE` 足够快（< 10ms）。
- 排序：`is_favorite DESC, COALESCE(last_used_at,0) DESC, updated_at DESC`。
- 标签：`tags_json` 存数组；筛选在 SQL 用 `tags_json LIKE '%"标签"%'`（简单可靠）；标签数量大时再抽关联表。

### 6.5 容量估算

| 数据 | 单条 | 数量级 | 占用 |
|---|---|---|---|
| 模板 | 2~10 KB | 200 | ~2 MB |
| 版本 | 2~10 KB | 200×20 | ~30 MB（上限 50/模板，实际远低） |
| 片段 | 0.5~2 KB | 50 | < 1 MB |
| 填写值 | < 2 KB | 200 | < 1 MB |

SQLite 完全无压力；版本清理后长期稳定在几 MB。

---

## 7. 合同场景专项设计

### 7.1 合同模板骨架

基于 LangGPT 的结构，但落到“起草合同”这个具体任务：

```
# 角色
你是一名有 10 年经验、专注{{contract_type}}的执业律师，熟悉《民法典》合同编及常见商业惯例。

# 任务
根据下方信息，起草一份条款完整、表述严谨、可直接进入法务审核的{{contract_type}}。

# 交易信息
- 甲方：{{party_a}}
- 乙方：{{party_b}}
- 合同标的：{{subject}}
- 合同金额：人民币 {{amount}} 元（大写：{{amount_cn}}）
- 履行期限：{{start_date}} 至 {{end_date}}
- 付款方式：{{payment_terms}}
- 签订地点：{{sign_place}}

# 条款要求
{{#if has_confidentiality}}
{{> clause_confidentiality}}
{{/if}}
{{> clause_breach}}
{{> clause_dispute}}
{{#if has_ip}}
{{> clause_ip}}
{{/if}}

# 输出要求
1. 使用规范法律用语，条款编号连续（第一条、第二条……）。
2. 输出 Markdown；每一条先写标题，再写正文。
3. 金额、日期、比例必须与上方信息一致；不得自行编造。
4. 信息不足时，在对应条款后用【待确认：…】标出，不要臆造。
5. 末尾附「风险提示」：列出 3 条签署前需重点确认的事项。

# 合规
- 不得生成违反法律、行政法规强制性规定的条款。
- 本内容为合同草稿，不构成法律意见；签署前应由执业律师审核。
```

要点：

- **信息不足时的行为**要写清楚（标 `【待确认】`，而不是编造）——这是合同场景最重要的约束。
- **输出格式**固定，便于人工审阅和后续转 Word。
- **免责声明**内置，但允许在模板里改；不隐藏、不强制。

### 7.2 条款片段库（内置 8 条）

| key | 标题 | 片段内容（给 AI 的起草要求） |
|---|---|---|
| `clause_breach` | 违约责任 | 分别约定逾期付款、逾期交付、质量不合格的违约金计算方式；上限建议不超过合同总价 30%（可由用户调整）；明确损失赔偿范围与减损义务 |
| `clause_confidentiality` | 保密 | 保密范围、例外情形、保密期限 `{{confidential_years}}` 年、违约救济；不含已公开信息 |
| `clause_ip` | 知识产权 | 成果归属、许可范围、第三方权利瑕疵担保、侵权责任承担 |
| `clause_force_majeure` | 不可抗力 | 定义、通知义务与期限、证明文件、持续超过 `{{fm_days}}` 日的解除权 |
| `clause_dispute` | 争议解决 | 协商前置、管辖法院/仲裁机构二选一、适用法律（中华人民共和国法律） |
| `clause_payment` | 付款 | 付款节点、发票类型与税率、逾期利息、账户信息 |
| `clause_acceptance` | 验收 | 验收标准、验收期限、异议处理、视为验收的条件 |
| `clause_termination` | 解除 | 约定解除情形、通知期、已完成工作的结算、善后义务 |

这些片段**不是合同条款原文**，而是“要求 AI 怎么写”的指令。若你想要“原文照搬”，在片段内容里写“请将以下条款原文纳入合同：……”即可，不需要引擎区分类型。

### 7.3 双方档案（M3）

合同里甲方/乙方信息重复率极高。设计：

- `prompt_entities` 存 `kind='party'`，字段：名称、统一社会信用代码、地址、法定代表人、联系人、电话、开户行、账号。
- 变量类型 `entity`：表单显示“选择档案 / 新建”，选中后渲染为多行：

```
名称：河北某某科技有限公司
地址：石家庄市……
法定代表人：张三
联系人：李四 138xxxx
```

- 变量元数据：`{ "key": "party_a", "type": "entity", "entityKind": "party" }`。
- 与任务追踪的客户字段未来可打通（任务里选客户 → 自动带出甲方）。
- **隐私**：档案只存本地；`sensitive` 字段（账号）不写入上次填写值，不写日志。

### 7.4 金额与日期

- `currency` 类型：输入数字，渲染 `100,000`（可选千分位）；派生 `amount_cn` 自动生成“壹拾万元整”。
- 大写算法见附录 B；必须单测：`0`、`0.5`、`100`、`1001`、`10010`、`100000000`、`123456789.01`、负数（报错/提示）。
- 日期：`date` 类型存 `YYYY-MM-DD`；派生 `_today_cn`、`date_cn` 输出“2026年11月14日”。
- 期限：两个日期字段 `start_date` / `end_date`；可加派生 `duration_days`（未来）。

### 7.5 合规与免责

- 内置模板末尾固定“本内容为合同草稿，不构成法律意见；签署前应由执业律师审核。”
- 设置项 `prompt.legal_disclaimer` 可改文案，但**默认开启**；关闭需在设置页明确勾选“我理解风险”。
- 模板体检对合同类模板提示“建议包含争议解决/违约责任”；不阻断。
- 不做“自动签署/自动发送”；复制后的去向由用户控制。

### 7.6 合同模板 lint（启发式，不装专家）

| 检查 | 触发 | 提示 |
|---|---|---|
| 缺争议解决 | `category=合同` 且正文无“争议/管辖/仲裁” | “建议加入争议解决条款片段” |
| 缺违约责任 | 无“违约/赔偿/逾期” | “建议加入违约责任片段” |
| 金额未用 `currency` | 有“金额”但变量类型是 text | “建议改为 currency，自动生成大写” |
| 日期未用 `date` | 有“日期/期限”但类型是 text | “建议改为 date，避免格式不一致” |
| 免责声明缺失 | 合同类且正文无“不构成法律意见” | “建议保留免责声明” |
| 信息不足行为未定义 | 正文无“待确认/不足” | “建议写明信息不足时如何处理” |

这些规则只做“提醒”，因为合同类型差异大，硬性规则会误伤。

### 7.7 完整示例（销售合同生成）

```
# 角色
你是一名有 10 年经验、专注{{contract_type:销售合同}}的执业律师……

# 交易信息
- 甲方（买方）：{{party_a}}
- 乙方（卖方）：{{party_b}}
- 标的：{{subject}}
- 金额：人民币 {{amount}} 元（大写：{{amount_cn}}）
- 付款方式：{{payment_terms:合同签订后 3 日内预付 30%，验收后 7 日内付清余款}}
- 履行期限：{{start_date}} 至 {{end_date}}

# 条款要求
{{> clause_payment}}
{{> clause_acceptance}}
{{#if has_confidentiality}}{{> clause_confidentiality}}{{/if}}
{{> clause_breach}}
{{> clause_dispute}}

# 输出要求
……
```

渲染后（节选）：

```
# 交易信息
- 甲方（买方）：河北某某科技有限公司
- 乙方（卖方）：北京某某信息技术有限公司
- 标的：企业知识库系统一套（含部署与一年运维）
- 金额：人民币 100000 元（大写：壹拾万元整）
- 付款方式：合同签订后 3 日内预付 30%，验收后 7 日内付清余款
- 履行期限：2026-11-20 至 2027-05-19
```

---

## 8. 技术架构

### 8.1 目录与文件

```
src/shared/prompts/
  types.ts          # PromptTemplate / PromptVariable / PromptSnippet / RenderResult
  template.ts       # tokenize / parse / render / lint / stats（纯函数，无 Electron 依赖）
  rmb.ts            # 人民币大写
  date.ts           # 日期格式化（本地时区）
src/main/prompts/
  seed.ts           # 内置模板与条款片段
  copy.ts           # 写剪贴板 + 可选跳过历史 + use_count
src/main/storage/
  promptRepo.ts     # 模板/分类/版本/填写值 CRUD
  promptSnippetRepo.ts
src/renderer/panel/views/
  PanelPrompts.vue
src/renderer/panel/components/prompts/
  TemplateList.vue
  TemplateFill.vue
  TemplatePreview.vue
  TemplateEditor.vue
  VariablePanel.vue
  SnippetPicker.vue
  VersionHistory.vue
  EntityPicker.vue      # M3
```

复用现有：`CategoryNav.vue`（分类）、`CategorySelect.vue`（片段分类/模板分类）、`ConfirmDialog.vue`（删除）、`useDragSort.ts`（列表拖拽排序）。

### 8.2 IPC 契约

统一 `{ ok, data?, error? }` 或直接返回数据（与现有模块保持一致：`launcher` 用 `{ok,data,error}`，`favorite` 直接返回）。建议模板库用**直接返回 + 抛错**，渲染层统一 catch，减少模板代码。

| 通道 | 入参 | 返回 | 说明 |
|---|---|---|---|
| `prompt:categories:list` | — | `PromptCategory[]` | 含 count |
| `prompt:categories:add/rename/remove` | `name` / `id,name` / `id` | — | 默认分类不可删 |
| `prompt:list` | `{categoryId?, keyword?, tag?, favoriteOnly?}` | `PromptTemplateSummary[]` | 不含 content，减传输 |
| `prompt:get` | `id` | `PromptTemplate` | 含 content/variables |
| `prompt:create` | `PromptInput` | `PromptTemplate` | 同时写 v1 |
| `prompt:update` | `id, PromptInput` | `PromptTemplate` | 变化才写版本 |
| `prompt:delete` | `id` | — | 级联版本/填写值 |
| `prompt:duplicate` | `id` | `PromptTemplate` | “另存为我的模板” |
| `prompt:reorder` | `categoryId, orderedIds` | — | 分类内排序 |
| `prompt:versions:list` | `templateId` | `PromptVersionSummary[]` | 不含 content |
| `prompt:versions:get` | `versionId` | `PromptVersion` | 对比/恢复用 |
| `prompt:versions:restore` | `versionId` | `PromptTemplate` | 生成新版本 |
| `prompt:versions:rate` | `versionId, rating, note` | — | 标记好用 |
| `prompt:fillState:get/save/clear` | `templateId` / `templateId, values` / `templateId` | `Record<string,string>` | 上次填写 |
| `prompt:snippets:list/save/delete` | — | `PromptSnippet[]` | 片段管理 |
| `prompt:copy` | `templateId, text, version` | `{ ok, charCount }` | 写剪贴板 + 计数 |
| `prompt:export` | `{ ids?, format: 'json'\|'md' }` | `{ path }` | 文件对话框 |
| `prompt:import` | `{ path }` | `{ imported, skipped, errors }` | JSON/Markdown |
| `prompt:seed:reset` | — | — | 恢复内置模板（保留用户模板） |

> 渲染不在 IPC 里做：`template.ts` 是共享纯函数，渲染层直接调用，避免每次输入都跨进程。主进程只在导出/复制时调用同一函数，保证结果一致。

### 8.3 主进程 / 渲染进程职责

| 层 | 职责 |
|---|---|
| 主进程 | SQLite CRUD、文件对话框导入导出、写剪贴板、剪贴板历史抑制、使用计数、种子/迁移 |
| preload | `window.promptApi` 白名单，不暴露任意 IPC |
| 渲染进程 | 列表/表单/预览/编辑器、纯函数渲染、键盘交互、toast |
| 共享 | 类型、渲染器、金额大写、日期格式化 |

### 8.4 复制与剪贴板历史

- 渲染层生成最终文本 → `prompt:copy` → 主进程 `clipboard.writeText`。
- **默认写入剪贴板历史**（与现有行为一致，且复制记录可回溯）；设置项 `prompt.copy_to_history=false` 时：
  - 主进程在写入前把 `hashText(text)` 加入一个 2 秒过期的抑制集合；
  - `clipboard/monitor.ts` 的 `handleText` 先查抑制集合，命中则跳过并移除。
  - 只影响“模板库主动复制”的那一次，不影响用户手动复制。
- 复制后 `use_count += 1`、`last_used_at = now`；版本可选记录。
- 复制前若存在语法错误（未闭合/片段缺失），**阻断**并提示；若只是必填未填，二次确认。

### 8.5 全局热键

- 扩展 `HotkeyKind = 'screenshot' | 'panel' | 'prompt'`；默认 `CommandOrControl+Shift+P`。
- 注册失败不阻断其他键（沿用现有逻辑）；设置页增加第三行录制。
- 处理器：`openPanel('prompts')`；`PanelTab` 增加 `'prompts'`，`PanelApp.vue` 增加页面与标题。
- 注意：`Ctrl+Shift+P` 可能被 VS Code 等占用（但全局键只在灵犀运行时生效；若注册失败，提示换键）。

### 8.6 设置项

| key | 默认 | 说明 |
|---|---|---|
| `hotkey.prompt` | `CommandOrControl+Shift+P` | 全局热键 |
| `prompt.remember_values` | `true` | 记住上次填写 |
| `prompt.copy_to_history` | `true` | 复制结果进入剪贴板历史 |
| `prompt.empty_mode` | `placeholder` | 空值默认行为（模板可覆盖） |
| `prompt.confirm_missing` | `true` | 必填未填时复制二次确认 |
| `prompt.profile_json` | `{}` | 我的信息（姓名/公司/电话/邮箱），用于 `{{_me}}` 等系统变量 |
| `prompt.legal_disclaimer` | 默认文案 | 合同免责声明 |

### 8.7 性能

- 列表查询不取 `content`，只取摘要字段；200 条内 < 10ms。
- 渲染纯函数，几千字 < 5ms；输入防抖 150ms。
- 版本清理在保存事务内完成；单模板最多 50 条。
- 不在渲染进程做全量搜索：搜索走 SQL，输入防抖 200ms。
- 启动时不做模板预热；面板首次进入时加载分类 + 列表。

### 8.8 安全与隐私

- **无网络请求**（v1）；`net` 模块不引入。
- 模板正文与填写值存 SQLite 明文，和剪贴板历史同级；**不要存身份证号、银行卡号等高度敏感信息**。
- 模板内容不写日志；复制内容不写日志（只记字数）。
- `sensitive` 变量（账号、身份证、手机号）不写入 `prompt_fill_state`，表单重进后为空并提示。
- 预览使用 Vue 文本插值，**禁止 `v-html`**；未来导出 HTML 时先转义。
- 导入 JSON 做 schema 校验；拒绝 `__proto__` 等原型污染键（`JSON.parse` 后逐字段白名单拷贝）。
- 片段 key 限制 `[a-z0-9_-]{1,64}`，防止路径/注入类问题。
- 免责声明默认开启；关闭需显式确认。

### 8.9 导入导出格式

**JSON（备份/迁移/分享，可回导）**：`.lxprompt.json`

```json
{
  "format": "lingxi.prompt/v1",
  "exportedAt": 1763136000000,
  "templates": [
    {
      "title": "销售合同生成",
      "description": "根据交易信息起草标准销售合同",
      "category": "合同",
      "tags": ["合同", "销售"],
      "format": "markdown",
      "emptyMode": "placeholder",
      "content": "# 角色\n……{{party_a}}……",
      "variables": [
        { "key": "party_a", "label": "甲方", "type": "text", "required": true, "group": "双方信息" }
      ]
    }
  ],
  "snippets": [
    { "key": "clause_breach", "title": "违约责任", "category": "合同条款", "content": "……" }
  ]
}
```

- 导入时逐字段白名单拷贝，拒绝 `__proto__` / `constructor` 等键；`format` 不匹配则拒绝。
- 分类不存在时自动创建（或落到「我的模板」，导入对话框让用户选）。
- `builtin_key` 不导出，避免用户模板覆盖内置模板。

**Markdown（只导出，便于阅读/粘贴）**：

```markdown
# 销售合同生成

> 分类：合同　｜　标签：合同、销售　｜　变量：party_a、party_b、amount……

<!-- 以下为模板正文，原样输出 content，保留 {{变量}} -->
（content）
```

Markdown 不做回导：正文可读、可直接粘贴到别的工具，但元数据（变量类型/必填/分组）不保证还原。要完整迁移用 JSON。

### 8.10 v2 模型直连的接口预留（本期不实现）

- **不复用现有「API 配置」页**：它是消息中心的 Webhook/轮询数据源，不是 LLM 供应商；混在一起会造成语义和安全边界混乱。
- 新增 `prompt.provider_json`（baseURL、model、temperature）与 `prompt.api_key_enc`；Key 用 Electron `safeStorage.encryptString`（Windows DPAPI）加密后存 `settings`，不写日志、不进导出。
- IPC：`prompt:run` 返回 `runId`；主进程用 `fetch` 流式读取，向渲染层推送 `prompt:run:chunk/done/error`；`prompt:run:cancel` 中止。
- 默认**不保存生成结果**；用户点「保存为文档」才落库（v2 新增 `prompt_runs` 表，schema v8）。
- 失败/超时/限流要有明确提示；不允许静默重试（避免重复计费）。
- 为什么放 v2：Key 管理、费用、模型差异、流式错误处理都是新风险；复制模式已经能完成 90% 的价值。

---

## 9. 非目标（本期明确不做）

1. Word/PDF 导出、排版、签章、合同比对。
2. 直接调用大模型、流式输出、多模型对比（v2 可选）。
3. 云端同步、多人协作、模板市场、分享链接。
4. 变量循环、表达式、正则替换、脚本钩子。
5. 合同审查、风险评分、法条检索。
6. 移动端/网页版。
7. 自动更新模板内容（内置模板只在版本升级时按 `builtin_key` 增量补，不覆盖用户修改）。

---

## 10. 分期计划

| 阶段 | 内容 | 估时 | 可独立验收 |
|---|---|---|---|
| **M1 核心闭环** | DB v7 + 分类/模板 CRUD + 列表/表单/预览 + 基础变量（text/textarea/select/date/currency）+ **条件块与片段渲染（含 8 条内置片段）** + 复制 + 3 个内置模板 + **保存时写版本快照（历史 UI 在 M4）** | 4~5 天 | 能选模板、填字段、复制出干净提示词；条款片段可引用；改坏后有数据可回 |
| **M2 效率** | 搜索/标签/收藏/排序 + 片段管理 UI + 上次填写 + 键盘 + 空值策略 + 剪贴板联动 | 2~3 天 | 条款可维护；改片段全局生效；键盘全流程 |
| **M3 合同专项** | 合同骨架 + 8 条条款 + 金额大写 + 双方档案 + lint + 免责声明 | 2~3 天 | 生成一份结构完整、金额正确的合同提示词 |
| **M4 增强** | 版本历史/对比/恢复/评分 + 导入导出 + 全局热键 + 设置页 | 2~3 天 | 改坏可回滚；可分享模板文件 |
| **M5 可选（v2）** | 模型直连生成（流式）、结果保存、从结果反推改进模板 | 3~5 天 | 不复制也能出稿 |

**建议节奏**：先做 M1+M2（约 6~8 天）给你自己用一周，确认“表单填写”是否真的比直接改文本快；再决定 M3/M4 的优先级。M5 在没验证模板质量前不要做。

---

## 11. 验收清单

### 11.1 功能

- [ ] 侧栏出现「模板库」，`Ctrl+Shift+P` 可直达；改键后生效，冲突回滚。
- [ ] 分类增删改（默认分类不可删）；模板增删改、复制、收藏、拖拽排序。
- [ ] 搜索标题/描述/正文/标签；标签筛选；仅收藏。
- [ ] 变量自动识别；新增/删除变量后元数据不丢；可手工改 label/type/required/default/group。
- [ ] 表单按 group 分组；必填校验；上次填写恢复；`sensitive` 不持久化。
- [ ] 预览正确替换；未填显示 `【待填写：xx】`；条件块裁剪；空行清理。
- [ ] 片段引用正确；改片段后所有模板立即生效；循环引用报错。
- [ ] 金额大写正确（含 0、角分、万/亿边界）；日期格式正确。
- [ ] 复制内容与预览一致；无 `{{}}` 残留；字数统计正确；`Ctrl+Enter` 可用。
- [ ] 复制进入剪贴板历史（默认）；关闭设置后不进入。
- [ ] 版本保存/对比/恢复/评分；最多 50 条；pinned 不清理。
- [ ] 导入/导出 JSON；导入非法文件有错误提示，不污染现有数据。
- [ ] 内置模板可“另存为”，不覆盖原模板；“恢复内置模板”只补缺失。

### 11.2 数据与兼容

- [ ] v6 → v7 迁移成功；迁移前自动备份存在；旧数据（剪贴板/收藏/密码本/任务/启动项）不受影响。
- [ ] v7 库用 v1.1.1 打开不崩溃、不丢新表数据（降级兼容）。
- [ ] 删除模板级联删除版本/填写值；删除分类后模板落到「未分类」（`ON DELETE SET NULL`，在「全部模板」可见）。
- [ ] 卸载/重装后模板仍在（数据目录不变）。

### 11.3 质量

- [ ] `npm run typecheck` 通过；`npm run build` 通过。
- [ ] 渲染器单测覆盖：变量、默认值、空值三策略、条件、片段、循环、转义、未闭合、金额大写。
- [ ] 手工冒烟：新建 → 填写 → 复制 → 粘贴到 3 个不同 AI 平台，格式不乱。
- [ ] 日志无模板正文、无客户敏感信息。

---

## 12. 风险与对策

| # | 风险 | 影响 | 对策 |
|---|---|---|---|
| 1 | 变量语法与用户粘贴的 JSON/代码冲突 | 渲染出错 | `\{{` 转义 + 体检提示；默认只识别 `{{}}`，单层 `{}` 不处理 |
| 2 | 用户改模板导致变量丢失/重名 | 表单缺字段 | 自动解析 + 保留孤儿元数据 + 版本历史 + 保存前体检 |
| 3 | 条款片段被改坏，影响所有模板 | 批量出错 | 片段保存也做校验；版本快照；“恢复内置片段”；删除前显示引用数 |
| 4 | 合同内容含客户敏感信息 | 隐私 | 本地存储；`sensitive` 不记忆；可关闭剪贴板记录；日志脱敏 |
| 5 | 复制出带 `{{}}` 的残句 | AI 生成质量差 | 空值默认 `【待填写】`；渲染后扫描残留并警告；阻断语法错误 |
| 6 | 模板越来越多找不到 | 弃用 | 分类 + 标签 + 搜索 + 收藏 + 最近使用；首页“最近 5 个” |
| 7 | 长文本编辑体验差 | 不愿改模板 | 全屏编辑器；变量面板；插入片段；后续可换 CodeMirror |
| 8 | 免责声明被用户关闭后产生法律纠纷 | 法律 | 默认开启；关闭需确认；关于页/README 写明“不构成法律意见” |
| 9 | 热键被占用 | 打不开 | 沿用现有冲突回滚；设置页提示换键 |
| 10 | 版本历史膨胀 | 库变大 | 50 条上限 + pinned 保护 + 保存时清理 |
| 11 | 内置模板质量参差 | 用户不信任 | 内置只放“结构 + 通用条款”，明确标注“需律师审核”；允许一键改 |

---

## 13. 待确认问题（按默认值可直接开工）

| # | 问题 | 我的建议（默认） | 影响 |
|---|---|---|---|
| 1 | 模块叫什么？「模板库」还是「提示词」？ | **模板库**（副标题“提示词模板”） | 导航/文案 |
| 2 | 只复制，还是也要软件内直接生成？ | **v1 只复制**；v2 再评估 | 范围/工期 |
| 3 | 变量语法 `{{}}` 还是 `${}`？ | **`{{}}`** | 兼容/迁移 |
| 4 | 是否需要“甲方/乙方档案”复用？ | **M3 做**；M1 先用文本字段 | 数据模型 |
| 5 | 是否需要 Word/PDF 产出？ | **本期不做** | 架构 |
| 6 | 模板是否要给同事/客户？ | **JSON 文件导入导出**，不做云 | 隐私/工期 |
| 7 | 复制是否进入剪贴板历史？ | **默认进入**，可在设置关闭 | 隐私 |
| 8 | 是否接受新增依赖（CodeMirror / diff）？ | **M1 不加**；diff 自实现，编辑器先用 textarea | 包体/工期 |

---

## 附录 A：变量元数据 Schema

```ts
type PromptVariableType =
  | 'text' | 'textarea' | 'select' | 'date'
  | 'number' | 'currency' | 'checkbox' | 'entity' | 'derived'

interface PromptVariable {
  key: string                 // 1~32，中文/字母/数字/下划线
  label: string               // 表单显示名
  type: PromptVariableType
  required?: boolean
  default?: string
  placeholder?: string
  help?: string
  group?: string              // 表单分组，默认“基本信息”
  sensitive?: boolean         // 不写入上次填写值
  options?: { label: string; value: string }[]  // select
  entityKind?: 'party' | 'person' | 'company'   // entity
  derive?: { from: string; fn: 'rmb' | 'date_cn' | 'upper' | 'trim' }
}
```

约束：

- `key` 唯一；`derived` 变量不可 `required`；`derive.from` 必须存在。
- 未在 `content` 中出现的变量标为“未使用”，保存时保留但表单不显示。
- 系统变量以 `_` 开头，禁止用户定义：`_today`、`_today_cn`、`_year`、`_month`、`_day`、`_me`、`_company`、`_weekday`。

## 附录 B：人民币大写算法

```
输入：数值 n（元，最多两位小数，0 ≤ n < 1e12）
1. 分离整数部分和小数部分；四舍五入到分。
2. 整数部分按 4 位一节分组（个、万、亿），从高到低转换：
   - 组内按 仟/佰/拾/个 转数字；
   - 连续的 0 合并为一个“零”，组尾的 0 不读；
   - 组间补“万/亿”，跨节补“零”（如 100000001 → 壹亿零壹元）。
3. 小数部分：角、分；都为 0 → “整”；角为 0 分不为 0 → “零X分”。
4. 负数/超范围 → 返回错误，不渲染。
```

测试用例：

| 输入 | 输出 |
|---|---|
| 0 | 零元整 |
| 0.5 | 伍角 |
| 100 | 壹佰元整 |
| 1001 | 壹仟零壹元整 |
| 10010 | 壹万零壹拾元整 |
| 100000000 | 壹亿元整 |
| 123456789.01 | 壹亿贰仟叁佰肆拾伍万陆仟柒佰捌拾玖元零壹分 |

## 附录 C：内置模板与片段清单

**模板（M1 预置 3 个）**

| 标题 | 分类 | 变量 | 说明 |
|---|---|---|---|
| 销售合同生成 | 合同 | contract_type, party_a, party_b, subject, amount, amount_cn, payment_terms, start_date, end_date, has_confidentiality, has_ip | 最完整的示例 |
| NDA 保密协议 | 合同 | party_a, party_b, purpose, confidential_years, start_date | 演示片段 + 条件 |
| 会议纪要 | 办公 | meeting_title, meeting_date, attendees, agenda, decisions, actions | 演示非合同场景 |

**片段（随内置模板一并预置 8 条）**：见 §7.2。

**“我的信息”系统变量**：`{{_me}}`（姓名）、`{{_company}}`（公司）、`{{_today_cn}}`；在设置页填写一次，所有模板可用。

## 附录 D：原型说明

- 文件：[prompt-template-demo.html](prompt-template-demo.html)（单文件、无依赖、无网络）。
- 覆盖交互：切换模板、填写表单、金额大写、条件条款、预览高亮、复制、编辑源码与变量清单联动、版本列表、未填提示。
- 数据为演示用假数据，不接 SQLite/IPC；仅用于需求沟通与视觉确认。
- 浏览器打开即可；建议窗口 1280×800 以上。

---

## 附：实现记录（2026-11-14）

- 代码：
  - `src/shared/prompts/`：类型、解析/渲染/体检、人民币大写、日期
  - `src/main/prompts/`：内置模板/片段种子、复制与系统变量、导入导出
  - `src/main/storage/promptRepo.ts`：分类/模板/版本/片段/填写缓存
  - `src/renderer/panel/views/PanelPrompts.vue`、`components/prompts/*`：列表、填写、预览、编辑器、片段库、历史
- DB：schema v6 → v7，迁移前自动备份；内置 3 个模板 + 8 条条款片段；dev 库实测迁移/seed 成功。
- 已实现：变量表单、条件块、片段引用、金额大写、预览高亮、临时编辑、Ctrl+Enter 复制、剪贴板历史抑制、版本快照/恢复/评分、JSON 导入导出、`Ctrl+Shift+P` 热键、设置页复制选项。
- 未实现（后续）：双方档案 UI（表已建）、版本 diff、列表拖拽排序、v2 模型直连。
- 验证：`npm run typecheck`、`npm run test:prompt`、`npm run build` 通过；Electron 实机启动、v6→v7 迁移、列表/填写/预览/复制/编辑器/片段/版本/分类/片段引用保护均做过 CDP 冒烟。

## 附：与现有设计文档的格式对齐

- 决策记录写在 §13，后续确认后回填“已确认（日期）”。
- 实现完成后，把本文状态改为“已实现（日期）”，并补“实际改动清单/偏差”一节（参照 `launcher-feature-design.md`）。
