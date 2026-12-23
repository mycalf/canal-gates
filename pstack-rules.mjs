// pstack 能力匹配表 —— 插件级通用层，与项目/预设无关：pstack 是所有项目都要遵守的开发约束。
// always = 每条提示词都注入全文的必用原则；rules = 提示词正则命中就追加注入对应能力全文（label 进面板 ⓘ 说明）。
// 预设可以用自己的 pstack 字段覆盖这张表（几乎不需要）。
export const PSTACK = {
  "always": [
    "principle-redesign-from-first-principles",
    "principle-attack-the-premise",
    "principle-subtract-before-you-add",
    "principle-laziness-protocol",
    "principle-model-the-domain",
    "principle-foundational-thinking",
    "principle-type-system-discipline",
    "principle-boundary-discipline",
    "principle-minimize-reader-load",
    "principle-encode-lessons-in-structure",
    "principle-prove-it-works",
    "principle-sequence-verifiable-units"
  ],
  "rules": [
    {
      "label": "设计 / 架构 / 重构 / 新增功能",
      "pattern": "设计|架构|方案|重构|重写|迁移|(?<!不要)(?<!不)新增|实现|新功能|\\b(design|architect\\w*|refactor|rewrite|migrat\\w*|implement)\\b",
      "skills": [
        "architect",
        "principle-exhaust-the-design-space"
      ]
    },
    {
      "label": "大改动 / 多步 / 规划",
      "pattern": "大改|复杂|多步|分阶段|整体|规划|路线|\\b(plan|roadmap|multi-step|phase)\\b",
      "skills": [
        "figure-it-out",
        "principle-outcome-oriented-execution"
      ]
    },
    {
      "label": "修 bug / 报错 / 调试",
      "pattern": "\\bbug\\b|报错|失败|不对|错了|异常|调试|崩|修复|修一下|\\b(fix|debug|broken|fail\\w*|error|crash)\\b",
      "skills": [
        "principle-fix-root-causes",
        "principle-attack-the-premise"
      ]
    },
    {
      "label": "反复犯错 / 再次纠正",
      "pattern": "又错|又犯|又来|又一次|又没|又把|再次|第三次|重复|总是|再犯|反复|\\b(again|keeps?|repeat\\w*)\\b",
      "skills": [
        "correct",
        "principle-encode-lessons-in-structure"
      ]
    },
    {
      "label": "审查 / 精简 / 清理",
      "pattern": "审查|精简|简化|清理(?!\\s*(?:/|~|\\.|缓存))|质量|代码评审|\\b(review\\w*|simplif\\w*|cleanup|audit)\\b",
      "skills": [
        "no-prose",
        "principle-subtract-before-you-add",
        "principle-laziness-protocol"
      ]
    },
    {
      "label": "并发 / 竞态 / 幂等",
      "pattern": "并发|竞态|锁|事务|幂等|\\b(concurren\\w*|race|lock|idempot\\w*)\\b",
      "skills": [
        "principle-separate-before-serializing-shared-state",
        "principle-make-operations-idempotent"
      ]
    },
    {
      "label": "性能 / 压测 / 测量",
      "pattern": "性能|压测|测速|太慢|变慢|benchmark|\\b(perf(?:ormance)?|latency|throughput)\\b",
      "skills": [
        "benchmark-checklist",
        "principle-explain-the-number"
      ]
    },
    {
      "label": "影响面 / 会破坏别的",
      "pattern": "影响面|会破坏|波及|回归|blast",
      "skills": [
        "blast-radius"
      ]
    },
    {
      "label": "测试 / 验证 / 验收",
      "pattern": "测试|验证|验收|\\b(test\\w*|verif\\w*)\\b",
      "skills": [
        "principle-test-behavior-not-implementation",
        "principle-prove-it-works"
      ]
    },
    {
      "label": "上下文太长 / 压缩",
      "pattern": "上下文(?!菜单)|太长|压缩|\\b(context(?! menu\\b)|compact\\w*)\\b",
      "skills": [
        "principle-guard-the-context-window"
      ]
    },
    {
      "label": "文档 / 说明写作",
      "pattern": "文档|README|写说明|\\b(docs?|writing)\\b",
      "skills": [
        "technical-writing",
        "principle-minimize-reader-load"
      ]
    },
    {
      "label": "并行 / 子代理分发",
      "pattern": "并行(?:子代理|任务|开发|审查|探索)|子代理|分发|\\b(swarm|parallel|fan.?out)\\b",
      "skills": [
        "swarm"
      ]
    },
    {
      "label": "说人话 / 别用术语",
      "pattern": "bro\\b|说人话|用?大白话(?:说|讲|解释|讲一下)?|通俗(?:点|一点|一点说|地)?(?:说|讲|解释)|别用术语|不要(?:用|说)术语|不要术语|用人话|讲得(?:通俗|简单)?易懂|通俗易懂(?:地)?(?:讲|说|解释)?|\\b(?:plain english|plain words|in plain language|no jargon)\\b",
      "skills": [
        "bro"
      ]
    },
    {
      "label": "用你自己的话复述目标",
      "pattern": "in-your-own-words\\b|用你自己的话|用自己的话(?:复述|重述|说|讲|概括|总结)?|(?:复述|重述|概括|总结)(?:一下)?(?:我(?:的)?|刚才(?:的)?)?(?:目标|需求|意图|问题|想要什么)|你(?:觉得|认为|理解)(?:我|我的)(?:目标|需求|问题|意图)|(?:先|请)?说说你理解的(?:我的)?(?:目标|需求|问题|意图)|我(?:到底)?(?:想要|想解决)什么|你(?:的)?理解(?:对|正确)吗|\\b(?:restate|rephrase)\\b.{0,30}\\b(?:my|the user'?s|what I)\\b|\\bin your own words\\b",
      "skills": [
        "in-your-own-words"
      ]
    },
    {
      "label": "说人话回顾本轮进展",
      "pattern": "\\bketchup\\b(?!-video)|(?:同步|汇报|更新|总结|梳理)(?:一下)?(?:当前|目前|现在)?(?:的)?(?:进展|进度|现状)|现在(?:做到|进展到|到)哪(?:儿|里)?(?:了)?|(?:刚才|刚刚|这轮|这一轮|这段时间)(?:都)?(?:改|做|干|完成|发生)(?:了)?(?:些)?什么|(?:刚才|这轮)(?:的)?改动(?:有哪些|是什么)|(?:跟我)?(?:说|讲)说(?:刚才|这轮)?(?:都)?(?:改了|发生了什么|做了什么)|用(?:大白话|简单的话|人话).{0,10}(?:回顾|总结|汇报|说说)(?:一下)?(?:刚才|这轮|进展)|把(?:刚才|这轮).{0,10}(?:变化|改动|进展).{0,12}(?:说清楚|讲明白|回顾|总结|列出来)|\\b(?:what changed|where (?:are|do) we stand|status update)\\b",
      "skills": [
        "ketchup"
      ]
    },
    {
      "label": "Ketchup 短视频回顾",
      "pattern": "ketchup-video\\b|\\bketchup[- ]video\\b|\\b(?:subtitled )?video (?:recap|catch[- ]?up)\\b|\\bcatch me up (?:in|with) a video\\b|\\bvideo (?:of )?(?:what happened|the progress)\\b|(?:做|生成|制作|渲染|剪|来)(?:一个|个|段|条|成)*(?:带字幕的?|有字幕的?)(?:短视频|视频)|(?:做|生成|制作|渲染|剪|来)(?:一个|个|段|条|成)*(?:短视频|视频).{0,12}(?:回顾|总结|汇报|讲讲|说说)|(?:做|生成|制作|渲染|剪|来)(?:一个|个|段|条|成)*(?:回顾|总结|汇报)(?:这轮|刚才|本次|进展)?.{0,20}视频|(?:带字幕的?|有字幕的?)(?:短视频|视频)|(?:用|以|通过)(?:短视频|视频)(?:来)?(?:回顾|总结|汇报|讲|说)|(?:回顾|总结|汇报|讲讲|说说).{0,12}(?:短视频|视频)",
      "skills": [
        "ketchup-video"
      ]
    },
    {
      "label": "对抗审查 / 找盲点 / 压力测试",
      "pattern": "\\binterrogate\\b|对抗(?:性)?(?:审查|评审|测试|评估)|红队(?:审查|测试|演练)?|(?:找|挖|挑)(?:出|到|一?下)?(?:盲点|漏洞|弱点|毛病)|挑刺|找茬|压力测试|(?:挑战|质疑|拷问|刁难)(?:一下)?(?:这个|一下)?(?:设计|方案|代码|实现|改动|假设)|(?:把这个|把方案|把代码|把设计).{0,10}(?:撕开|撕碎|拆穿|拆解|往死里挑)|别留情面.{0,12}(?:挑|找|审|批)|往死里(?:审|挑|测)|\\b(?:adversarial review|multi[- ]model review|challenge this|stress[- ]test (?:this|the|my)|find blind spots?|tear (?:this|it) apart)\\b",
      "skills": [
        "interrogate"
      ]
    },
    {
      "label": "讲清工作原理 / 分层归属",
      "pattern": "(?:是)?怎么(?:工作|运行|运转|跑起来|跑|走|流转|串起来|实现|实现的)(?:的)?|(?:如何|怎样)(?:工作|运行|运转|运作)(?:的)?|工作原理|运行(?:流程|机制|原理)|(?:代码|模块|系统|流程|链路)(?:是)?(?:怎么|如何)(?:跑|走|流转|串起来)|(?:应该|该|适合)(?:放|归|待|留)(?:在)?哪(?:里|儿|一层|一层里|个包|个模块|个目录|个文件|个层)?|(?:放到|放在)哪(?:里|儿|一层|个包|个模块|个目录|个文件|个层)?|(?:哪(?:个)?|什么)(?:包|模块|层|目录|文件)(?:负责|拥有|管|承载|实现)|(?:是|属于)(?:哪|什么)(?:一)?层|代码走查|(?:带我|帮我|给我)(?:过|走|看)一遍(?:这个)?(?:代码|实现|流程|链路)|(?:走查|过一遍|走一遍)(?:这个)?(?:代码|实现|流程|链路)|(?:讲解|梳理|说说|讲讲)(?:一下)?(?:这个)?(?:模块|子系统|流程|代码|实现|逻辑)(?:的)?(?:结构|调用链|数据流|运行流程)|\\bhow (?:does|do) .{1,80} (?:work|run|fit together)\\b|\\bhow .{1,50} works\\b|\\b(?:code )?walkthrough\\b|\\bwhere should (?:this|it|that) (?:live|go|be placed)\\b|\\bwhich (?:package|module|layer) owns\\b|\\bis (?:this|it|that) the right (?:layer|place|package|module)\\b|\\b(?:explain|describe) (?:the )?(?:runtime )?(?:flow|architecture|layering|ownership) of\\b",
      "skills": [
        "how"
      ]
    },
    {
      "label": "为什么这样设计 / 决策依据",
      "pattern": "为什么|为啥|为何|\\bwhy\\b|设计(?:理由|动机|决策|取舍|考量)|(?:当初|当时)(?:为什么|为何|怎么想)|决策(?:依据|背景|原因|记录)|设计(?:上)?的取舍|权衡(?:是什么|过)?|\\brationale\\b|\\bdesign (?:reasoning|rationale|tradeoffs?)\\b|\\bpostmortem\\b|事后复盘|故障复盘|回归分析|\\bregression\\b",
      "skills": [
        "why"
      ]
    },
    {
      "label": "教我 / 讲明白",
      "pattern": "教我|教我理解|教教我|给我(?:讲讲|讲明白|讲清楚|讲透|科普)|帮我(?:理解|弄懂|搞懂|捋清|理清)|让我(?:真正)?(?:理解|明白|搞懂|弄懂)|使我(?:理解|明白)|从头(?:讲讲|讲解|讲起|说起)|通俗(?:地)?(?:讲|解释|说明)|大白话(?:讲|解释|说明)|讲明白|讲清楚|讲透|科普一下|(?:解释|说明)(?:一下)?得(?:通俗|明白|清楚)|我想(?:搞懂|弄明白|理解)|\\bteach me\\b|\\bhelp me (?:really )?understand\\b|\\bexplain (?:this|it|that|the (?:change|subsystem|code|design)) (?:to me|plainly|simply|clearly)\\b|\\b(?:walk me through|explain)\\b.{0,40}\\b(?:how|why)\\b|\\bI want to understand\\b",
      "skills": [
        "teach"
      ]
    },
    {
      "label": "TDD / 先写失败测试",
      "pattern": "\\bTDD\\b|测试驱动(?:开发)?|先写测试|先(?:写|补)(?:一个|个)?(?:会)?(?:失败|挂掉?)的?(?:回归)?测试|失败测试|红绿(?:重构)?|回归测试|写(?:一个|个)?(?:能)?(?:复现|重现)(?:这个)?[bB]ug的测试|\\b(?:tdd|test[- ]driven(?: development)?|failing test|regression test|red[- ]green(?:[- ]refactor)?|write (?:a |the )?(?:failing )?test first)\\b|\\b(?:reproduce|repro).{0,12}\\btest\\b",
      "skills": [
        "tdd"
      ]
    },
    {
      "label": "TypeScript 类型最佳实践",
      "pattern": "TypeScript|typescript|\\btsconfig(?:\\.json)?\\b|\\.tsx?\\b|\\bTSX?\\b|类型体操|\\btype[- ]level (?:programming|types?)\\b|\\b(?:ts|tsx) (?:type|interface|generic|enum|file|code)\\b",
      "skills": [
        "typescript-best-practices"
      ]
    },
    {
      "label": "去 AI 味 / 文案润色",
      "pattern": "(?:去|去掉|去除|删掉|消掉)(?:一下|掉)?\\s*(?:AI|ai)?\\s*味|AI\\s*(?:味|腔|腔调|套话)(?:太|很|有点)?(?:重|浓|多)?|(?:去|去掉|去除|删掉)(?:一下)?(?:AI|ai)?(?:套话|腔调|腔|机械感|机器味|模板腔|废话)|说人话.{0,12}(?:写|改|文案|回复|润色)|润色(?:一下)?(?:文案|文字|回复|说明|报告|段落|邮件)?|精修(?:一下)?(?:文案|文字)|改写(?:得|成)?(?:更)?(?:自然|像人|通顺|不像AI)|(?:写|说)得像AI|太像AI|\\bunslop\\b|\\bAI (?:tells|slop|voice|speak)\\b|\\b(?:cut|remove) (?:the )?(?:AI |AI-)?(?:slop|fluff|tells)\\b|\\bsound (?:more )?(?:human|natural)\\b",
      "skills": [
        "unslop"
      ]
    },
    {
      "label": "清理代码注释",
      "pattern": "(?:清理|删(?:掉)?|删除|去掉|去除|精简|检查|审查|审计|清掉)(?:一下)?(?:\\s*.{0,12})?注释|注释(?:太|有点|很)?(?:多|啰嗦|冗余|过时|废话多)|代码(?:里|中)?(?:的)?注释(?:清理|审查|精简|检查)|注释(?:清理|审查|精简|检查|审计)|\\bno[- ]comments?\\b|\\bcomment sicko\\b|\\b(?:remove|delete|clean up|prune|audit|check|trim) (?:the |all |code |unnecessary |redundant )*comments\\b|\\btoo many comments\\b|\\bdead comments?\\b",
      "skills": [
        "no-comments"
      ]
    },
    {
      "label": "方案竞技场 / 多候选对比",
      "pattern": "arena\\b|\\barena this\\b|\\bthrow (?:it|this) in(?:to)? the arena\\b|\\b(?:multi[- ]candidate|parallel candidates|best of N)\\b|竞技场|(?:多|几个|多个)(?:个)?(?:候选|方案|版本|实现).{0,10}(?:对比|并行|并跑|PK|pk|竞标|择优|赛马|比赛|竞争)|(?:多方案|方案)(?:对比|并跑|竞标|择优|赛马|PK)|(?:并行|同时)(?:生成|做|试|产出|跑|写)(?:几个|多个|N\\s*个|多套)?(?:候选|方案|版本|实现)|(?:让|叫|把)(?:几个|多个|不同)?(?:候选|方案|版本|实现).{0,12}(?:PK|pk|比一比|比拼|竞争|打架|赛马)|[0-9一二两三四五六七八九十]+个(?:候选|方案|版本|实现).{0,12}(?:PK|pk|对比|择优|赛马|比一比|竞争)|赛马(?:选|挑|择优)?|丢进(?:竞技场|擂台)|擂台(?:赛|PK|pk)?|平行(?:试|做|写)(?:几个|多个|两三个)?(?:版本|方案|候选)",
      "skills": [
        "arena"
      ]
    },
    {
      "label": "把我的风格固化成 skill",
      "pattern": "\\bautomate me\\b|\\b(?:create|update|refresh) my .{0,24}skill\\b|\\b(?:capture|turn) my (?:preferences|working style|preferences or working style).{0,40}(?:into a|to a|into)? ?skill\\b|\\b(?:my|personal) [-a-z0-9_]*mode skill\\b|\\bmy (?:preferences|working style)\\b.{0,30}\\b(?:skill|agent)\\b|把我(?:的)?(?:工作|开发|做事|编码)?(?:习惯|偏好|风格|工作方式|工作流)(?:都)?(?:变成|做成|沉淀成|写成|固化(?:成|到)?|整理成|记录成)(?:一个|个)?\\s*(?:技能|skill|模式|规则|习惯)|自动化我的?(?:工作|开发|做事)?(?:习惯|偏好|风格|流程|工作方式)|(?:把|让)(?:你|agent|AI|助手)(?:以后|今后|都)?(?:按照|照着|遵循|学会)(?:我|我的)(?:的)?(?:习惯|偏好|风格|做法|工作方式)(?:来)?(?:做事|工作|干活|办事)?|记住我的?(?:工作|开发|做事)?(?:习惯|偏好|风格)|我的\\s*[-a-z0-9_]*mode\\s*skill|生(?:成|成)我(?:的)?(?:专属)?(?:风格|习惯)?\\s*skill",
      "skills": [
        "automate-me"
      ]
    },
    {
      "label": "可逆改动直接推进 / 别停问我",
      "pattern": "不用(?:停下来)?问我|别问我|不要问我|别等我(?:确认|回复|回答|指示)?|不要?等我(?:确认|回复|回答|指示)?|不用(?:等|等我)?确认|无需(?:等我)?确认|不需要确认|你(?:自己)?(?:决定|看着办|定)(?:就行|就好|吧|了)?|自行(?:决定|判断|推进|处理)|(?:先|直接)(?:做了|干|推进|动手)再说|做完再(?:说|给我看|汇报)|可逆(?:的)?(?:操作|改动|工作|事情|变更).{0,12}(?:直接|先)?(?:做|改|推进|动手)|(?:要不要|该不该).{0,24}(?:你(?:来)?决定|直接(?:做|上|推进)|先做|自行)|不用(?:征求|求|等).{0,8}(?:同意|批准|确认|指示)|\\b(?:should I do (?:X|this|it)|don'?t (?:ask|wait)|proceed without (?:asking|confirmation)|make the call|decide yourself|bias (?:to|toward) action|ask for forgiveness, not permission)\\b",
      "skills": [
        "principle-never-block-on-the-human"
      ]
    },
    {
      "label": "体验优先 / 功能取舍",
      "pattern": "用户体验|交互体验|操作体验|体验(?:优先|第一|为王|更好|打磨|优化|至上)|打磨(?:一下)?(?:用户|交互|操作)?体验|(?:产品|功能|需求|范围)(?:上)?(?:做减法|取舍|优先级|裁剪|排序)|功能取舍|(?:砍掉?|删掉?|去掉?)(?:一些|哪些|多余|不必要)?功能|少而精|(?:先|做个|做一版|做)(?:可交互的?|可点击的?|HTML)?原型(?:验证|对比|看看|试试|来选|来定)?|用户(?:会)?(?:更喜欢|喜欢|觉得好用|体验)|让人(?:觉得)?(?:好用|惊艳|舒服|眼前一亮)|这个功能(?:要不要|该不该|值不值得)做|(?:先|优先)做哪(?:个|些)功能|\\b(?:UX|user experience|user delight|experience first|feature scope|product tradeoffs?|ship fewer|fewer polished features|product polish)\\b",
      "skills": [
        "principle-experience-first"
      ]
    },
    {
      "label": "迁移调用方并删除旧 API",
      "pattern": "\\bmigrate (?:all )?(?:the )?(?:existing |old )?callers?\\b|\\bdelete (?:the )?(?:old|legacy) (?:apis?|interfaces?|methods?|implementations?|code)\\b|\\b(?:don'?t|do not|no) (?:keep|preserve|maintain) (?:a )?compat(?:ibility)? (?:layer|shim)\\b|\\bremove (?:the )?compat(?:ibility)? (?:layer|shim)\\b|\\bno compatibility layers?\\b|(?:把|将)?(?:旧|老|原有|原来)的?(?:接口|API|api|方法|实现|调用方|调用者).{0,24}(?:迁移|迁到|迁至|切到|切到新|换成|改成新|全部改成|统一改成|删掉|删除|移除|下线)|(?:迁移|切换|改造|更新|迁走)(?:所有|全部|旧的?)?的?调用(?:方|者|点).{0,24}(?:新(?:的)?)?(?:接口|API|api|方法|实现|版本)|(?:删掉|删除|移除|下线|清掉)\\s*(?:旧的?|老旧的?|原来的?)\\s*(?:接口|API|api|方法|实现|兼容(?:层|代码)?)|(?:不要|别|不)(?:保留|留|维护)\\s*(?:兼容层|兼容代码|向后兼容|旧(?:的)?(?:接口|API|api|实现))|(?:新旧|两套)(?:接口|API|api|实现|版本).{0,10}(?:并存|同时存在)",
      "skills": [
        "principle-migrate-callers-then-delete-legacy-apis"
      ]
    },
    {
      "label": "先造工具 / 脚本批量做",
      "pattern": "\\bbuild the lever\\b|\\bcodemod\\b|\\bcode mod\\b|\\b(?:codegen|code generator)\\b|\\b(?:rerunnable|repeatable|re-?runnable) (?:check|script|tool|verifier)\\b|\\b(?:write|build|make|create) (?:a |an )?(?:small |tiny )?(?:script|tool|generator|check|linter) (?:to|that) (?:batch|bulk|automate|prove|check|generate|migrate|refactor)\\b|\\b(?:instead of|rather than) (?:doing (?:it|them|this) )?by hand\\b|\\b(?:batch|bulk)[- ](?:edit|replace|rename|migrate|update|fix|check)\\b|\\b(?:do it|apply it) (?:with|via) (?:a )?script\\b|批量(?:修改|改|替换|迁移|处理|检查|生成|重构|修复|改名)|(?:批量|自动)(?:改|处理|检查|生成|迁移|替换).{0,18}(?:脚本|工具|程序|codemod|生成器|检查器)|(?:写|做|建|搭|整)(?:一个|个)?(?:小)?(?:脚本|工具|codemod|生成器|检查器|校验器).{0,24}(?:批量|自动|可重复|重跑|检查|生成|改|迁移|替换|证明|验证)|(?:用|靠)(?:脚本|工具|生成器|codemod).{0,18}(?:批量|代替手工|不用手工|替代手工|可重复|统一改)|(?:别|不要|不用)(?:手工|手动|一个个|逐个|一个一个)(?:地)?(?:改|修|做|写|处理)|(?:可重复|能重跑|可重跑|可以重跑)(?:运行)?的?(?:脚本|检查|工具|验证|程序)|(?:造|做|写)(?:一个)?(?:能)?(?:重复运行|帮我们反复做)的?(?:工具|脚本)|(?:把|将)重复(?:工作|劳动|操作)(?:交给|做成|写成)(?:脚本|工具|自动化)",
      "skills": [
        "principle-build-the-lever"
      ]
    },
    {
      "label": "用专家术语重写问题",
      "pattern": "\\breframe\\b|(?:该|应该|可以|到底)?用(?:什么|哪些|啥)(?:样的)?(?:专业|准确|专家|行业|学术)?(?:术语|词汇|概念|行话)(?:来)?(?:描述|说|称呼|命名|表达|叫)?|(?:专业|行业|学术|工程|领域)(?:术语|词汇|行话).{0,14}(?:怎么|如何|该|叫|称呼|描述|命名|表达)|(?:给|帮)(?:我)?(?:一些|几个|列举|列出)?(?:专家|专业|准确|靠谱)(?:会?用?的?)?(?:术语|词汇|词|概念)|(?:有|是)(?:什么|啥|哪些)(?:专业|准确|行业)?的?(?:术语|叫法|说法|行话)(?:能|可以)?(?:描述|形容|命名|表达|称呼)?|(?:专家|行家|高手)(?:会)?(?:怎么|如何)(?:称呼|叫|说|描述|命名)|从(?:其他|别的|邻近|相邻|不同)领域(?:借|找|引进|学)(?:些)?(?:词|术语|概念|词汇)|(?:把|将)(?:我的|这个|这段)?(?:问题|描述|需求|项目|想法|困惑)(?:用|换成|改写|重述|重新描述|换一个框架).{0,20}(?:术语|词汇|语言|概念|描述)|(?:用|借)(?:其他|别的|邻近|相邻)领域的?(?:词|术语|概念|框架)(?:来)?(?:重写|改写|描述|重新描述)|(?:专家|专业)会怎么称呼(?:这个)?(?:问题|东西|项目|需求)|\\bexpert (?:words|terms|vocabulary|language)\\b|\\b(?:what|which) (?:do|would|should) experts? (?:call|say|name)\\b|\\b(?:name|label) (?:this|the) (?:problem|pattern|shape)\\b|\\brewrite (?:my|the|our) (?:description|problem|idea) with (?:new )?terms\\b|\\bborrow words\\b",
      "skills": [
        "reframe"
      ]
    },
    {
      "label": "加深而非加大任务 / 改写提示词",
      "pattern": "sharpen\\b|\\bsharpen (?:this|the|my|our) (?:task|prompt|request|brief)\\b|\\bdeeper,? not bigger\\b|\\bnot bigger,? but deeper\\b|\\bdeepen (?:this|the|my|our) (?:task|prompt|request)\\b|(?:把|将|让)?(?:这个|我的|这段|当前)?(?:任务|需求|提示词|prompt|问题)(?:改写|改得|重写|重写成|打磨成|打磨得|深化|加深|写得|变成|挖|做)?(?:得|成|为)?(?:更|更加)?(?:有深度|深入|深刻|深一点)|(?:加深|深化)(?:一下)?(?:这个|我的|这段)?(?:任务|需求|提示词|prompt|问题)|(?:改写|重写|打磨)(?:一下)?(?:这个|我的|这段)?(?:任务|需求|提示词|prompt|问题).{0,16}(?:更深|更有深度|更深刻|更深入|更有洞见)|别(?:把范围)?(?:变|做|扩)大.{0,8}(?:要|而是|，|,)?(?:挖|做|变)?得更?深|更深不是更大|不是更大而是更深|深度优先.{0,8}(?:任务|需求|提示词|prompt)|让(?:这个)?(?:任务|需求|提示词|问题)更(?:有深度|深入|深刻)",
      "skills": [
        "sharpen"
      ]
    },
    {
      "label": "留下可审查的决策日志",
      "pattern": "show-me-your-work\\b|\\bshow me your work\\b|\\bdecision (?:trail|log|record|journal)\\b|\\b(?:keep|leave|maintain) a (?:reviewable |canonical )?(?:decision |work )?(?:trail|log|record)\\b|\\bTSV (?:log|trail|file)\\b.{0,30}\\bdecision\\b|(?:展示|秀|晒|给我看|亮出)(?:一下)?(?:你的)?(?:工作|决策|思考|排查|推理)(?:过程|轨迹|记录|日志)|(?:输出|给出|保留|记录|维护|建立|留下)(?:一份|一个)?(?:你的)?(?:可审查的?|可复核的?|可追溯的?)?(?:决策|工作|选择|判断)(?:轨迹|过程|记录|日志|表|清单|依据)|(?:每个|每一个)?(?:决策|决定|选择).{0,10}(?:记一条|记下来|留记录|留个记录|写成\\s*TSV|记录(?:下来|清楚)?|都要有(?:记录|证据))|决策(?:轨迹|日志|记录表?)|工作轨迹|可审查的?决策|长期运行.{0,12}(?:留|记录|决策)|\\bunattended\\b.{0,24}\\b(?:log|trail|record)\\b",
      "skills": [
        "show-me-your-work"
      ]
    },
    {
      "label": "回顾之前工作 / 恢复上下文",
      "pattern": "recall\\b|\\brecall my work\\b|\\brecall (?:on|this|the) (?:work|session|thread|context)\\b|(?:回顾|回想|回忆|梳理|总结)(?:一下)?(?:我)?(?:最近|之前|上次|上一轮)?(?:的)?(?:工作|进展|上下文|状态|记录|做到哪|干了什么)|(?:我)?(?:之前|上次|最近)(?:都)?(?:做到|干到|写到|搞到|进行到)(?:了)?哪(?:儿|里)?(?:了)?|(?:我)?(?:之前|最近|上次)(?:都)?(?:做|干|写|搞)(?:过|了)(?:些)?什么|(?:恢复|接续|衔接|继续)(?:一下)?(?:上次|之前|原来|先前)?的?(?:上下文|工作|任务|进度|会话)|接(?:着|上)上次|从上次(?:继续|接着|中断处)|(?:继续|接着)(?:之前|上次|上回)(?:的)?(?:工作|任务|进度|会话)|\\b(?:where did I leave off|what have I been working on|what was I working on|catch me up|pick up where I left off|resume (?:work|from where)|restore (?:context|session)|recall)\\b",
      "skills": [
        "recall"
      ]
    },
    {
      "label": "反思对话 / 把教训沉淀进 skill",
      "pattern": "\\breflect\\b|\\bmine (?:the|this|our) (?:transcript|conversation|chat|session)\\b|(?:反思|复盘)(?:一下)?(?:这(?:次|段)?|刚才的?|本次)?(?:对话|会话|聊天|过程|交互)(?:中|里)?|从(?:这(?:次|段)?|刚才的?|本次)?(?:对话|会话|聊天|过程)(?:中|里)?(?:提炼|总结|吸取|挖掘|提取|复盘)|把(?:这次|刚才|本次)?(?:对话|会话)?的?(?:教训|经验(?:教训)?|发现|纠正)(?:沉淀|固化|写|转)(?:到|进|成)\\s*(?:现有(?:的)?|相关(?:的)?)?(?:skill|技能|规则|文档)|(?:沉淀|固化)(?:一下)?(?:这次|刚才|本次)?(?:的)?(?:教训|经验|发现).{0,16}(?:skill|技能|规则)|更新(?:一下)?(?:相关|现有)?的?skill.{0,16}(?:避免|防止|不再)再犯|(?:这次)?(?:会话|对话)里(?:什么|哪些).{0,12}(?:值得|可以)(?:沉淀|留下|复用)|\\bwhat (?:did we learn|have we learned|is worth learning)\\b|\\bdurable learnings?\\b|\\bturn this into a skill\\b",
      "skills": [
        "reflect"
      ]
    },
    {
      "label": "配置 pstack 模型 / 推理预算",
      "pattern": "setup-pstack\\b|\\bsetup[- ]pstack\\b|\\b(?:setup|configure|config|change|update) (?:the )?pstack(?:'s)? (?:models?|model choices?|budget|reasoning budget)\\b|\\bpstack (?:models?|model choices?|budget|reasoning budget)\\b|\\bpstack['’]s (?:models?|budget)\\b|(?:配置|设置|修改|更改|换|调整)(?:一下)?\\s*(?:pstack|poteto)(?:的|各角色|每个角色|按角色|里|模型|预算|推理|\\s){0,20}(?:模型|预算|推理|model|budget)|(?:pstack|poteto)\\s*(?:的|各角色|按角色)?\\s*(?:模型|模型选择|推理模型|预算|推理预算|model|budget)(?:配置|设置|选择|怎么改|换成)?|(?:给|为)?(?:pstack|poteto)(?:的)?(?:各角色|每个角色|角色|子代理).{0,12}(?:模型|预算|model|budget)|推理预算|\\breasoning budget\\b|\\bmodel (?:choice|selection|budget)s? for pstack\\b",
      "skills": [
        "setup-pstack"
      ]
    },
    {
      "label": "pstack 帮助 / 该选哪个 skill",
      "pattern": "poteto-help\\b|\\bpoteto[- ]help\\b|\\bpoteto help\\b|(?:pstack|poteto).{0,16}(?:怎么用|如何使用|怎么使用|怎么选|如何选|该选|该用哪|帮助|是什么|有哪些|入门|怎么开始|适合什么|指路|怎么上手|该看哪个)|(?:该|应该|推荐|要|到底)(?:选|用|看)哪(?:个|一个|张)?\\s*(?:skill|技能|玩法|playbook|原则|principle|pstack 技能)|帮我(?:选|挑|推荐)(?:一个|个)?(?:适合的?)?(?:skill|技能|playbook|原则|pstack)|(?:pstack|poteto).{0,10}(?:的)?(?:帮助|使用说明|入门|指南|速查)|\\bwhich (?:skill|playbook|principle) (?:should|do|to|fits?)\\b|\\bpstack (?:help|faq|basics|guide|overview)\\b|\\bhow (?:do I |to |can I )?(?:use|pick|choose) (?:a |the )?(?:pstack )?(?:skill|playbook|principle)\\b|\\bwhat is pstack\\b",
      "skills": [
        "poteto-help"
      ]
    },
    {
      "label": "状态机图 / TLA+ / Lean 4",
      "pattern": "statechart\\b|\\bstatecharts?\\b|\\bTLA\\+?\\b|\\bTLC\\b|\\bLean\\s*[34]?\\b|\\bmodel[- ]check(?:er|ing)?\\b|\\b(?:proof tree|lemma graph|shortest (?:bug|counterexample) path)\\b|(?:画|绘制|生成|渲染|可视化|输出)(?:一下|一个|这个)?(?:系统的?|这个)?(?:状态机|状态转移|TLA\\+?|Lean).{0,10}(?:图|状态图|Mermaid)?|(?:状态机|状态转移).{0,10}(?:图|可视化|形式化|模型检查|验证|检查|TLC|TLA)|形式化(?:验证|检查|模型).{0,12}(?:状态机|TLA\\+?|Lean|状态转移)|(?:证明树|引理图|反例路径|最短错误路径|状态机图)",
      "skills": [
        "statechart"
      ]
    },
    {
      "label": "生成项目验证 skill 驱动真实应用",
      "pattern": "create-verification-skill\\b|\\bcreate[- ]verification[- ]skill\\b|\\bmake a control skill\\b|\\b(?:create|build|generate|write) (?:a |an )?(?:project[- ]local )?(?:verification|control|verify) skill\\b|\\bproject[- ]local verification skill\\b|\\bno scripted way to (?:prove|verify|drive|test)\\b|(?:生成|创建|写|做|搭)(?:一个|一份|个)?(?:项目(?:本地|级|内)?的?)?(?<!形式化)(?:验证|verification)\\s*(?:技能|skill|能力)|(?:给|为)(?:这个)?(?:项目|仓库|repo|应用|app).{0,14}(?:生成|创建|写|做|配|搭)(?:一个|一份|个)?(?:项目(?:本地|级|内)?的?)?(?<!形式化)(?:验证|verification)\\s*(?:技能|skill|控制技能)|(?:生成|创建|写|做|搭)(?:一个|一份|个)?.{0,18}(?:能|可)?(?:真实|实际)?(?:驱动|操作|验证|证明).{0,12}(?:应用|app|UI|CLI|服务|页面).{0,10}(?:的)?(?<!形式化)(?:验证|verification)\\s*(?:技能|skill)|(?:没有|缺少|缺).{0,14}(?:脚本化|自动化|可重复)的?方式.{0,18}(?:验证|证明|驱动|测试)(?:真实)?(?:应用|app|UI|CLI|服务|行为)|(?:像|按)用户(?:一样|那样)?(?:的(?:方式)?)?(?:驱动|操作|用)(?:真实)?(?:应用|app|UI|CLI|服务).{0,18}(?:skill|技能|验证)|\\b(?:drive|exercise) (?:the|your) (?:real )?app\\b.{0,30}\\b(?:skill|verification)\\b",
      "skills": [
        "create-verification-skill"
      ]
    },
    {
      "label": "检查形式化验证模型与代码同步",
      "pattern": "maintain-formal-verification-skill\\b|\\bmaintain[- ]formal[- ]verification[- ]skill\\b|\\bis the (?:formal )?model still (?:true|valid|accurate|sound) (?:to|for|of) the code\\b|\\b(?:formal verification|model|proof) (?:drift|stale|out of date|out of sync)\\b|\\b(?:update|sync|refresh|maintain) (?:the )?(?:formal |TLA\\+? |Lean )?(?:model|proof|verification)\\b.{0,24}\\b(?:code|changes?|commits?)\\b|(?:模型|形式化验证|证明).{0,14}(?:还|是否).{0,10}(?:成立|真实|有效|一致|同步|对得上|过时|漂移|准确)|(?:形式化验证|模型|证明).{0,18}(?:过时|漂移|失同步|与代码不一致|跟不上(?:代码)?|没跟上(?:代码)?|失效)|\\b(?:formal verification|model|proof)\\b.{0,12}\\b(?:still )?(?:true|valid|consistent|in sync)\\b.{0,12}\\bcode\\b|(?:更新|同步|维护|修正)(?:一下)?\\s*(?:形式化验证|TLA\\+?|Lean\\s*[34]?|TLC).{0,14}(?:模型|证明|验证|skill|技能)|(?:代码|重构|合并).{0,18}(?:后|之后).{0,14}(?:重跑|重新跑|检查|更新|同步).{0,14}(?:形式化验证|模型|证明|不变量|性质)|(?:检查|验证|重跑)(?:一下)?\\s*(?:TLA\\+?|Lean\\s*[34]?|形式化)\\s*(?:的)?\\s*(?:模型|证明|不变量|性质).{0,14}(?:是否|和|与)?\\s*(?:还)?(?:和|与)?\\s*代码",
      "skills": [
        "maintain-formal-verification-skill"
      ]
    },
    {
      "label": "维护验证 skill 与功能地图",
      "pattern": "maintain-verification-skill\\b|\\bmaintain[- ]verification[- ]skill\\b|\\baudit (?:the |our |a )?(?:verify|verification) (?:skill|map)\\b|\\b(?:verification skill|feature map)\\b.{0,20}\\b(?:drift|stale|out of date|rots?|lies?|wrong|honest)\\b|(?:验证\\s*(?:技能|skill)|verify(?:-\\w+)?\\s*skill|feature\\s*map|功能地图).{0,20}(?:过期|过时|失真|漂移|不一致|维护|审查|审计|检查|同步|对不上|还准吗|准不准|准确|靠谱)|(?:定期|周期性地?|做一次)(?:维护|审查|审计|检查|同步)(?:一下)?(?:项目(?:的)?)?(?:验证\\s*(?:技能|skill)|feature\\s*map|功能地图|verify(?:-\\w+)?\\s*skill)|(?:审查|审计|检查|维护|同步)(?:一下)?(?:项目(?:的)?)?(?:验证\\s*(?:技能|skill)|verify(?:-\\w+)?\\s*skill|feature\\s*map|功能地图)|(?:每个|所有)功能(?:都)?(?:真实|实际)?(?:跑|验|走)一遍.{0,20}(?:验证|skill|地图|feature)",
      "skills": [
        "maintain-verification-skill"
      ]
    },
    {
      "label": "Bot UI / webhook 唤醒面板",
      "pattern": "make-bot-ui\\b|\\b(?:bot|webhook) (?:ui|dashboard|page|button|panel)\\b|\\b(?:wake|trigger|notify|call) (?:up )?(?:a |the |my )?(?:grok )?bot\\b.{0,40}\\b(?:webhook|ui|page|button|dashboard|panel)\\b|\\b(?:webhook|sender key|webhook sender key)\\b.{0,30}\\b(?:bot|grok|ui|page|button|dashboard)\\b|(?:做|建|写|搭|生成)(?:一个|个|一套)?(?:能|可以)?(?:点击|按一下|点一下|按下按钮)?(?:就)?(?:唤醒|叫醒|触发|通知|调用)\\s*(?:我的)?\\s*(?:Grok\\s*)?[Bb]ot|(?:给|为)(?:我的)?(?:机器人|[Bb]ot|Grok\\s*[Bb]ot)(?:做|建|写|搭)(?:一个|个)?(?:页面|网?页|按钮|面板|仪表盘|UI)|(?:做|建|写|搭)(?:一个|个)?(?:网?页|页面|按钮|面板|仪表盘|UI).{0,40}(?:唤醒|叫醒|触发|通知|调用)\\s*(?:Grok\\s*)?(?:机器人|[Bb]ot)|(?:唤醒|叫醒|触发|通知)\\s*(?:Grok\\s*)?(?:机器人|[Bb]ot).{0,20}(?:webhook|网页面板|页面|按钮|仪表盘)|\\bwebhook (?:sender )?key\\b|发送(?:方)?(?:密钥|key)|\\bTailscale\\b.{0,24}(?:暴露|发布|托管|UI|page|dashboard|panel|expose|serve)",
      "skills": [
        "make-bot-ui"
      ]
    },
    {
      "label": "生成形式化验证 skill / 证明不变量",
      "pattern": "create-formal-verification-skill\\b|\\bcreate[- ]formal[- ]verification[- ]skill\\b|\\b(?:formal verification|formal methods?) (?:skill|setup|check|proof)\\b|\\bmodel[- ]check (?:this|the|my) (?:race|state machine|parser|invariant|code)\\b|\\bprove (?:this|the|an?) (?:invariant|property|race freedom)\\b|(?:生成|创建|做|写|搭)(?:一个|一份|个)?(?:项目(?:本地|级|内)?的?)?形式化验证(?:的)?\\s*(?:skill|技能|能力)?|形式化验证.{0,14}(?:skill|技能|不变量|竞态|状态机|解析器|重试|并发|unsafe|不安全代码)|(?:证明|验证)(?:一下)?(?:这个|该|这些)?(?:不变量|竞态|无竞态|状态机的?正确性|解析器的?正确性|重试逻辑|无数据竞争)|(?:用|借助)\\s*(?:TLA\\+?|Lean\\s*[34]?|TLC|模型检查(?:器)?|model checker)\\s*(?:来)?(?:证明|验证)(?:一下)?(?:这个|该)?(?:不变量|性质|正确性|竞态|无竞态|属性)|(?:并发|重试|状态机|解析器|unsafe|不安全代码).{0,16}(?:需要|应该|用)(?:比测试|更强|形式化)",
      "skills": [
        "create-formal-verification-skill"
      ]
    },
    {
      "label": "坚持 poteto 风格干活",
      "pattern": "poteto-mode\\b|\\bpoteto[- ]mode\\b|\\bpoteto (?:style|mode|way)\\b|\\b(?:work|act|respond) in poteto(?:'s)? (?:style|mode)\\b|(?:用|按|以|照|按着)\\s*poteto(?:\\s*的)?(?:\\s*风格|\\s*方式|\\s*模式|\\s*做法|\\s*来)?|poteto\\s*(?:风格|模式|方式|做法)|像\\s*poteto\\s*一样|\\bpoteto[- ]style\\b",
      "skills": [
        "poteto-mode"
      ]
    }
  ]
}
