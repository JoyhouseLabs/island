-- Private editorial notes on the seeded reading units. Preserve local edits and editions.
WITH seed AS (SELECT $design${
  "opening": {
    "purpose": "把泛读愿望收窄到一件想解决的事。",
    "bridge": "带着自选问题进入材料来源的核对。",
    "practice": "写下一个问题，标出第一个想翻的小节。"
  },
  "read-sources": {
    "purpose": "分辨发言者、整理者和推荐者的声音。",
    "bridge": "接下来读推荐序时沿用同一套来源标记。",
    "practice": "在一条笔记后补上发言者、场合及页码。"
  },
  "foreword-choice": {
    "purpose": "看出推荐者如何用自己的经历理解本书。",
    "bridge": "把第一篇序的立场带到第二篇作对照。",
    "practice": "选一次自己的选择，写出它与推荐者经历的一个差别。"
  },
  "foreword-risk": {
    "purpose": "让读者说出判断背后的环境假设。",
    "bridge": "读序作者的人物印象时继续追问观察依据。",
    "practice": "写下一项旧判断，以及足以使它失效的变化。"
  },
  "prologue": {
    "purpose": "辨认亲眼所见和根据行为作出的推断。",
    "bridge": "下一段转向编者如何选择和整理这些材料。",
    "practice": "将一处人物评价改写为一项可观察的行为。"
  },
  "editors-note": {
    "purpose": "认识主题编排会改变读到一句话时的上下文。",
    "bridge": "下一段用时间线补充主题编排省去的先后顺序。",
    "practice": "挑一处摘录，记录还想知道的前情。"
  },
  "timeline": {
    "purpose": "学会把人物转折放回当时的处境。",
    "bridge": "先用年表定位，再读当事人的自述。",
    "practice": "从年表连起两个节点，单独列出一个尚待查证的推测。"
  },
  "autobiography": {
    "purpose": "理解成长环境与个人选择之间的关系。",
    "bridge": "进入财富章节时，保留这个人做选择的具体背景。",
    "practice": "写出一个曾改变自己学习习惯的环境条件。"
  },
  "wealth-map": {
    "purpose": "为章末回顾留下阅读前的判断。",
    "bridge": "下一段用产品的具体例子检验财富定义。",
    "practice": "各用一个例子解释收入、资产和地位。"
  },
  "wealth-creation": {
    "purpose": "观察一件产品如何在制作完成后继续被使用。",
    "bridge": "从产品的价值回到制作它的人擅长什么。",
    "practice": "画出一件熟悉产品从创造到重复使用的三个环节。"
  },
  "notice-ease": {
    "purpose": "从具体行为辨认可能的专长。",
    "bridge": "先形成自己的观察，第 43 页再用旁人的经验核对。",
    "practice": "回忆一件别人觉得难、自己却常主动重复的小事。"
  },
  "outside-view": {
    "purpose": "让自我评价有一个可以对照的外部视角。",
    "bridge": "接住第 40 页的自我观察，第 45 页把两种证据变成小实验。",
    "practice": "补全一个朋友找你帮忙的场景，写明对方请你具体做了什么。"
  },
  "practice-week": {
    "purpose": "把对专长的猜想变成一次低成本尝试。",
    "bridge": "用前两段积累的自我观察和他人反馈来定实验。",
    "practice": "为这周的一次试做选好时间、作品和回看标准。"
  },
  "long-games": {
    "purpose": "识别长期合作中信任带来的具体收益。",
    "bridge": "下一段追问合作出现偏差时由谁承担后果。",
    "practice": "回顾与同一个人两次合作，找出第二次省下的一步。"
  },
  "accountability": {
    "purpose": "把决定的权力和承担的后果放在一起看。",
    "bridge": "再用这张责任清单读所有权和收益。",
    "practice": "为自己能负责的一项结果列出所需权限。"
  },
  "ownership": {
    "purpose": "比较一次性报酬与持续权益各自带来的后果。",
    "bridge": "下一段考察同一项成果怎样服务更多人。",
    "practice": "用同一个作品举例，分别写出两种报酬方式的收益与风险。"
  },
  "leverage": {
    "purpose": "观察服务规模增长时，哪些投入需要跟着增加。",
    "bridge": "放大执行规模后，再读一次判断能带来多大影响。",
    "practice": "选一项重复工作，做一份别人可以直接使用的说明。"
  },
  "judgment-reward": {
    "purpose": "让读者看见单次判断会怎样影响重复执行。",
    "bridge": "下一段用同样的眼光检查时间分配。",
    "practice": "为一个常重复的决定补一条可提前核实的信息。"
  },
  "priorities": {
    "purpose": "给时间取舍找一个具体衡量依据。",
    "bridge": "把省出的时段带入下一段，找愿意主动投入的工作。",
    "practice": "调整一次明日安排，标明省下的时间用在哪里。"
  },
  "playful-work": {
    "purpose": "辨认即使无人督促也愿意持续的投入。",
    "bridge": "下一段观察持续投入如何增加遇到机会的可能。",
    "practice": "回看最近一次自发打磨，写下让你继续的那个细节。"
  },
  "luck": {
    "purpose": "分清一次机会中可准备的部分。",
    "bridge": "把主动准备与下一段的耐心等待联系起来。",
    "practice": "让一个作品被合适的人看见，并记下实际反馈。"
  },
  "patience": {
    "purpose": "为长期尝试设计能据以调整的观察点。",
    "bridge": "带着这些观察进入判断力章节。",
    "practice": "约定回看日期，分别写下继续与调整所需的证据。"
  },
  "judgment-map": {
    "purpose": "给全章选一个可以反复对照的真实决定。",
    "bridge": "下一段先记录决定之前的预期。",
    "practice": "为一个待定事项各列一条已知事实和待查信息。"
  },
  "judgment": {
    "purpose": "把决策时的依据保存下来，供结果出现后比较。",
    "bridge": "下一段检验这些理由中的概念是否足够清楚。",
    "practice": "行动前写下结果预期及其理由，事后再核对。"
  },
  "clear-thinking": {
    "purpose": "用能说清楚的实例检查自己是否理解概念。",
    "bridge": "留意下一段里哪些模糊表述与维护身份有关。",
    "practice": "向一个没读过这本书的人解释一个概念，记下卡住之处。"
  },
  "identity": {
    "purpose": "发现个人身份和立场怎样影响对证据的选择。",
    "bridge": "下一段把改变立场所需的证据变成决策检查。",
    "practice": "写下一条会使自己修改看法的证据。"
  },
  "decision-tools": {
    "purpose": "在决定前辨认难以撤销的后果。",
    "bridge": "再用不同心智模型审视保留下来的选项。",
    "practice": "设计一个可撤销的小试验，写明停止条件。"
  },
  "mental-models": {
    "purpose": "让不同解释对同一件事给出可检验的预测。",
    "bridge": "把解释里仍有的缺口带到下一段选书。",
    "practice": "用两个视角解释一次团队决定，各写一项遗漏。"
  },
  "reading": {
    "purpose": "让真实好奇心决定接下来要读哪一页。",
    "bridge": "合上判断力一章，下一章换用日常感受作观察材料。",
    "practice": "合上书复述刚读的一页，再找到需要重读的一处。"
  },
  "happiness-map": {
    "purpose": "给章末比较留下一次普通生活的记录。",
    "bridge": "下一段把这个时刻扩展成可以重复的观察。",
    "practice": "记录时间、当时做的事和片刻感受。"
  },
  "happiness-skill": {
    "purpose": "让幸福这个宽泛的词对应到日常经验。",
    "bridge": "下一段在同一场景里尝试改变一次回应。",
    "practice": "选定一个每天出现的场景，连续三次记下感受。"
  },
  "happiness-choice": {
    "purpose": "看见从第一反应到采取行动之间的余地。",
    "bridge": "实际选择回应前，下一段先觉察注意力落在哪里。",
    "practice": "把一次插曲写成事实、感受和两种可选回应。"
  },
  "present": {
    "purpose": "在走神或专注时辨认具体的感官线索。",
    "bridge": "下一段用这项觉察给不安找到原因。",
    "practice": "走路或吃饭时留意一个声音或触感，并记录它。"
  },
  "peace": {
    "purpose": "将模糊的不安还原为具体牵挂。",
    "bridge": "下一段追问牵挂中是否藏着对未来的条件。",
    "practice": "给一项牵挂配一个今天能做的动作。"
  },
  "desire": {
    "purpose": "看清一个愿望对当下生活提出的条件。",
    "bridge": "再与一次目标达成后的真实体验比较。",
    "practice": "写下追求某个愿望时推迟的一件小事。"
  },
  "success": {
    "purpose": "比较对成功的预期与成功发生后的感受。",
    "bridge": "下一段把这种比较转向对他人生活的想象。",
    "practice": "为一次成就各写下事前、当天和一个月后的感受。"
  },
  "envy": {
    "purpose": "从羡慕的画面里辨认自己真正在意的部分。",
    "bridge": "下一段把想尝试的部分缩成日常习惯。",
    "practice": "写下一项羡慕的好处，并注明看不到的成本。"
  },
  "happy-habits": {
    "purpose": "把幸福练习放进一个能重复发生的生活场景。",
    "bridge": "下一段处理练习后依然没有改变的处境。",
    "practice": "给一个小习惯安排具体触发点和回顾时间。"
  },
  "acceptance": {
    "purpose": "在承认现实之后找到仍能采取的动作。",
    "bridge": "带着可行动的部分进入下一章的个人选择。",
    "practice": "把一件不如意的事写成事实，再选一步可以做的事。"
  },
  "self-map": {
    "purpose": "将改变的愿望定位到一个自己能做主的场合。",
    "bridge": "下一段先检查想改变的角色是否出于自己的意愿。",
    "practice": "选一个日常场景，写下这次希望尝试的改变。"
  },
  "yourself": {
    "purpose": "分辨外界给自己的角色和自己愿意练习的角色。",
    "bridge": "下一段检查身体和日程能否支撑这种投入。",
    "practice": "为一个自愿承担的角色找一次实际投入的证据。"
  },
  "self-care": {
    "purpose": "意识到照顾自己也需要在日程里留出空间。",
    "bridge": "下一段从外在安排转到观察内心活动。",
    "practice": "在下周日历上圈出一段适合自己的休息时间。"
  },
  "meditation": {
    "purpose": "识别念头出现与跟随念头反应的区别。",
    "bridge": "把观察到的触发时刻带到下一段的行为调整。",
    "practice": "在安静时记下一个念头及紧接着的反应。"
  },
  "self-change": {
    "purpose": "把希望改变的行为拆到今日就能实行。",
    "bridge": "下一段把同样的拆分方法用在学习难题上。",
    "practice": "在习惯触发处放一个提醒，尝试一次替代动作。"
  },
  "self-growth": {
    "purpose": "识别阻碍继续学习的基础知识缺口。",
    "bridge": "下一段审视哪些外界要求占用了练习时间。",
    "practice": "用一个更基础的问题解释卡住的地方，再查一项材料。"
  },
  "freedom": {
    "purpose": "通过实际选择理解个人边界。",
    "bridge": "带着这次取舍进入哲学章，检查背后的价值判断。",
    "practice": "为一项不愿接受的请求试写一句尊重对方的回复。"
  },
  "philosophy-map": {
    "purpose": "让抽象的哲学问题有一个能修订的起点。",
    "bridge": "下一段从不同时间尺度重看同一答案。",
    "practice": "把自己暂时相信的一句话和一个可能反例写在一起。"
  },
  "meaning": {
    "purpose": "辨别同一个意义问题在不同尺度上的回答。",
    "bridge": "下一段把抽象回答落到一次价值取舍。",
    "practice": "从今天、一段关系、十年后三个尺度回答同一问题。"
  },
  "values": {
    "purpose": "让价值观落实到两件好事冲突时的选择。",
    "bridge": "下一段再检查这样的判断依赖经验还是信念。",
    "practice": "记下两条原则冲突的一次经历，以及当时保护了什么。"
  },
  "rational-buddhism": {
    "purpose": "分辨可体验的观察、信念和个人偏好。",
    "bridge": "回到当下，从能亲自验证的部分选一项行动。",
    "practice": "挑一句认同的话，写下你可以怎样检验其中一部分。"
  },
  "now": {
    "purpose": "让全章阅读指向一次今天能完成的尝试。",
    "bridge": "带着尝试后仍未回答的问题进入延伸阅读。",
    "practice": "为今天的一个小动作定下时间和地点。"
  },
  "bonus-map": {
    "purpose": "用已有笔记里的问题挑选延伸材料。",
    "bridge": "下一段在推荐书目里比较候选材料。",
    "practice": "写下一个尚无答案的问题和需要的证据类型。"
  },
  "books": {
    "purpose": "让书单上的选择服务于具体疑问。",
    "bridge": "除书籍外，下一段再试一种更适合这个问题的媒介。",
    "practice": "比较两本候选书的开头，留下更能回应疑问的一本。"
  },
  "other-media": {
    "purpose": "观察媒介差异怎样改变对同一问题的理解。",
    "bridge": "下一段检验高度压缩的公式省略了哪些信息。",
    "practice": "从非文字材料里找一项新线索，回书中核对。"
  },
  "life-formulas": {
    "purpose": "将简短公式拆解成含有前提的表达。",
    "bridge": "用同样的方法读下一段的个人原则。",
    "practice": "为一个公式里的每个词各举一个例子，再写一个反例。"
  },
  "principles": {
    "purpose": "给认同的原则补上适用条件。",
    "bridge": "下一段回到完整对话查找这些条件的线索。",
    "practice": "为同一条原则各举一个适用和需要调整的场景。"
  },
  "follow-up": {
    "purpose": "在原始材料中恢复出处、提问者及前后语境。",
    "bridge": "下一段关注帮助整理传播这些材料的人。",
    "practice": "对照一次访谈和书中整理，记录一处理解的变化。"
  },
  "credits": {
    "purpose": "看见一本整理型作品背后的不同贡献。",
    "bridge": "最后用参考资料检查一条关键笔记。",
    "practice": "挑一项贡献，说明它影响了自己怎样阅读这本书。"
  },
  "references": {
    "purpose": "完成从个人问题到原始依据的一次回查。",
    "bridge": "回到卷首的自选问题，为下一次阅读留下入口。",
    "practice": "修订第一条笔记，附上查到的来源和仍待验证的一点。"
  }
}$design$::jsonb AS data)
UPDATE content_items AS i
SET definition = jsonb_set(i.definition, '{readingDesign}', COALESCE((
  SELECT jsonb_object_agg(p->>'id', seed.data->(p->>'id'))
  FROM jsonb_array_elements(i.definition->'passages') AS p
  WHERE seed.data ? (p->>'id')
), '{}'::jsonb) || COALESCE(i.definition->'readingDesign', '{}'::jsonb)), updated_at=now()
FROM seed
WHERE i.id='naval-reading' AND i.kind='book' AND jsonb_typeof(i.definition->'passages')='array';
