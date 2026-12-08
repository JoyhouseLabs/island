ALTER TABLE content_items DROP CONSTRAINT content_items_kind_check;
ALTER TABLE content_items ADD CONSTRAINT content_items_kind_check
  CHECK (kind IN ('book', 'animal', 'place', 'card', 'lesson', 'adult-practice'));

-- Seed the first edition once. Subsequent edits and versions belong to the console.
WITH seeds AS (
  SELECT value AS definition FROM jsonb_array_elements($catalog$
[
 {
  "id": "practice-garden",
  "topic": "愿望与独处",
  "goals": [
   "照顾自己",
   "尝试新做法"
  ],
  "flowerMoveAt": "window",
  "story": {
   "version": 1,
   "title": "花房里的一把椅子",
   "synopsis": "去窗边坐坐，看看那盆花，或者给今天留一件自己想做的小事。",
   "entry": "start",
   "cast": [
    "cat"
   ],
   "nodes": [
    {
     "id": "start",
     "title": "窗边还有一把空椅子",
     "text": "花房门虚掩着，窗台上开了一盆小花。方方留了张字条：「我去浇园子了。椅子空着，你喜欢坐多久都行。」",
     "kind": "choice",
     "choices": [
      {
       "label": "坐在花旁边",
       "next": "sit"
      },
      {
       "label": "把花挪到窗边",
       "next": "window"
      },
      {
       "label": "去外面走走",
       "next": "walk"
      }
     ],
     "scene": "garden",
     "speaker": null
    },
    {
     "id": "sit",
     "title": "在这里待一会儿",
     "text": "椅背晒得微暖。远处偶尔传来水壶碰到石沿的声音。此刻没有人等你交一份东西。",
     "kind": "choice",
     "choices": [
      {
       "label": "留一件今天自己想做的事",
       "next": "wish"
      },
      {
       "label": "就坐到这里",
       "next": "quiet"
      }
     ],
     "scene": "garden",
     "speaker": null
    },
    {
     "id": "window",
     "title": "窗台多了一点颜色",
     "text": "你把花盆挪到窗前，退后两步。光照到叶尖，桌上也多出了一小块空地方。你想把这点空处留给什么？",
     "kind": "choice",
     "choices": [
      {
       "label": "想想今天的小愿望",
       "next": "wish"
      },
      {
       "label": "留着空处，今天就好",
       "next": "quiet"
      }
     ],
     "scene": "garden",
     "speaker": null
    },
    {
     "id": "wish",
     "title": "今天想把时间用在哪里",
     "text": "假如今天有一小段由你安排的时间，哪一件小事听起来合心意？",
     "kind": "choice",
     "choices": [
      {
       "label": "留二十分钟画画",
       "next": "draw"
      },
      {
       "label": "慢慢喝完一杯茶",
       "next": "tea"
      },
      {
       "label": "我心里有自己的打算",
       "next": "mine"
      }
     ],
     "scene": "garden",
     "speaker": null
    },
    {
     "id": "draw",
     "title": "把纸和笔摆出来",
     "text": "你可以先把纸和笔放在顺手的地方。今天想画的时候，那二十分钟就有了一个开头。",
     "kind": "ending",
     "choices": [],
     "scene": "garden",
     "speaker": null
    },
    {
     "id": "tea",
     "title": "给杯子腾个地方",
     "text": "你选了一块可以放茶杯的空处。等水温合适，就坐下来尝尝第一口。",
     "kind": "ending",
     "choices": [],
     "scene": "garden",
     "speaker": null
    },
    {
     "id": "mine",
     "title": "把打算留给自己",
     "text": "你把自己的打算记在心里。推门出去时，阳光刚好落在门槛上。",
     "kind": "ending",
     "choices": [],
     "scene": "garden",
     "speaker": null
    },
    {
     "id": "walk",
     "title": "沿花房走一圈",
     "text": "小路一头通向池塘，另一头能听见岛上的人声。你沿自己喜欢的方向走了一段。",
     "kind": "ending",
     "choices": [],
     "scene": "garden",
     "speaker": null
    },
    {
     "id": "quiet",
     "title": "这一会儿已经很好",
     "text": "你起身，把椅子推回窗边。下次经过，随时可以再进来坐坐。",
     "kind": "ending",
     "choices": [],
     "scene": "garden",
     "speaker": null
    }
   ]
  },
  "sortOrder": 10
 },
 {
  "id": "practice-music",
  "setting": "rehearsal",
  "topic": "创作与学习",
  "goals": [
   "尝试新做法",
   "照顾自己",
   "换位理解"
  ],
  "story": {
   "version": 1,
   "title": "合奏漏掉的一拍",
   "synopsis": "排练总在同一个地方停下来。拿起乐器，或站到领奏的位置，试一次不同的排法。",
   "entry": "start",
   "cast": [
    "cat"
   ],
   "nodes": [
    {
     "id": "start",
     "title": "这段曲子总在这里断开",
     "text": "书屋里三个人合奏一首新曲。每到换拍，新来的鼓手就慢半拍。离第一次小演出还有三天。你想从谁的位置试？",
     "kind": "choice",
     "choices": [
      {
       "label": "当第一次参加的鼓手",
       "next": "drummer"
      },
      {
       "label": "当带大家排练的领奏",
       "next": "leader"
      }
     ],
     "scene": "library",
     "speaker": null
    },
    {
     "id": "drummer",
     "title": "我听不清从哪里进来",
     "text": "你一个人时能打准，合起来却总错过信号。队友望着你，等你说下一遍怎么排。",
     "kind": "choice",
     "choices": [
      {
       "label": "请领奏在换拍时点一下头",
       "next": "cue"
      },
      {
       "label": "把这四拍放慢，试出错在哪里",
       "next": "slow"
      },
      {
       "label": "我累了，先歇一轮听大家弹",
       "next": "listen"
      }
     ],
     "scene": "library",
     "speaker": null
    },
    {
     "id": "leader",
     "title": "多练一遍，还是先停一下？",
     "text": "你很熟这段旋律，刚才也催过大家再来一次。鼓手却越打越轻。旁边的琴手说只剩十分钟，这一轮由你带。",
     "kind": "choice",
     "choices": [
      {
       "label": "问鼓手希望得到什么信号",
       "next": "cue"
      },
      {
       "label": "邀请大家拆出四拍一起放慢",
       "next": "slow"
      },
      {
       "label": "轮换位置，听鼓手怎样听这段",
       "next": "listen"
      }
     ],
     "scene": "library",
     "speaker": null
    },
    {
     "id": "cue",
     "title": "这一次大家一起进来了",
     "text": "领奏抬了一下头，鼓点和琴声落在一起。再往后两小节，琴手也抬头找信号。大家约好，下次先商量哪里需要看见彼此。",
     "kind": "ending",
     "choices": [],
     "scene": "library",
     "speaker": null
    },
    {
     "id": "slow",
     "title": "慢下来，才听见空拍",
     "text": "曲子里有一拍原本就该空着。你们先用手掌把节奏拍清楚，再拿起乐器。这十分钟只练完了四拍，却知道了下一次从哪里开始。",
     "kind": "ending",
     "choices": [],
     "scene": "library",
     "speaker": null
    },
    {
     "id": "listen",
     "title": "换个位置听到的声音不同",
     "text": "原来鼓旁边根本听不清轻声的琴。换座以后，三个人提出把椅子排成半圆。今天还没合完整，明天有了一个值得试的摆法。",
     "kind": "ending",
     "choices": [],
     "scene": "library",
     "speaker": null
    }
   ]
  },
  "sortOrder": 20
 },
 {
  "id": "practice-order",
  "topic": "商业与劳动",
  "goals": [
   "权衡取舍",
   "开口协商"
  ],
  "setting": "workshop",
  "sheets": {
   "saturday": {
    "title": "这次的练习账单",
    "rows": [],
    "bill": {
     "income": 14,
     "materials": 6,
     "hours": 2,
     "rate": 4
    }
   },
   "simple": {
    "title": "这次的练习账单",
    "rows": [],
    "bill": {
     "income": 10,
     "materials": 6,
     "hours": 1,
     "rate": 4
    }
   },
   "gift": {
    "title": "这次的练习账单",
    "rows": [],
    "bill": {
     "income": 0,
     "materials": 6,
     "hours": 2,
     "rate": 4
    }
   },
   "decline": {
    "title": "这次的练习账单",
    "rows": [],
    "bill": {
     "income": 0,
     "materials": 0,
     "hours": 0,
     "rate": 4
    }
   }
  },
  "story": {
   "version": 1,
   "title": "集市的第一张订单",
   "synopsis": "朋友出十枚练习币订一盏灯。你会怎样给自己的时间开价？",
   "entry": "start",
   "cast": [
    "cat"
   ],
   "nodes": [
    {
     "id": "start",
     "title": "有人看中了你的灯",
     "text": "傍晚收摊时，老朋友阿禾指着你做的灯说：「我带了十枚，明早能取吗？」今晚你原本给自己留了两个小时。",
     "kind": "choice",
     "choices": [
      {
       "label": "问问他拿灯做什么",
       "next": "purpose"
      },
      {
       "label": "先算材料和时间",
       "next": "offer"
      }
     ],
     "scene": "library",
     "speaker": null
    },
    {
     "id": "purpose",
     "title": "他要的是晨读的光",
     "text": "「妹妹明天要用它读书。她喜欢你刻的叶纹，不过我们最需要的是一盏能照亮书页的灯。」阿禾把灯挪到书旁，试了试高度。",
     "kind": "dialogue",
     "choices": [
      {
       "label": "看看可以怎么做",
       "next": "offer"
      }
     ],
     "scene": "library",
     "speaker": null
    },
    {
     "id": "offer",
     "title": "把时间也摆上桌",
     "text": "材料要 {{saturday.materials}} 枚。刻叶纹要做 {{saturday.hours}} 小时，素面灯只要 {{simple.hours}} 小时。你平常给自己的工时定每小时 {{saturday.rate}} 枚。阿禾等你开口。",
     "kind": "choice",
     "choices": [
      {
       "label": "叶纹灯报 {{saturday.income}} 枚",
       "next": "counter"
      },
      {
       "label": "提议做 {{simple.income}} 枚的素面灯",
       "next": "simple"
      },
      {
       "label": "我想把这盏灯当礼物",
       "next": "gift"
      },
      {
       "label": "这次先不接单",
       "next": "decline"
      }
     ],
     "scene": "library",
     "speaker": null
    },
    {
     "id": "counter",
     "title": "朋友也有自己的账",
     "text": "阿禾数了数口袋：「明早我只有十枚。如果周六交货，我能把钱凑齐。」晚两天，他妹妹得先借一盏灯。你今晚可以腾出来。",
     "kind": "choice",
     "choices": [
      {
       "label": "约定周六交叶纹灯",
       "next": "saturday"
      },
      {
       "label": "改做明早能取的素面灯",
       "next": "simple"
      },
      {
       "label": "让他先去别处看看",
       "next": "decline"
      }
     ],
     "scene": "library",
     "speaker": null
    },
    {
     "id": "saturday",
     "title": "周六的约定",
     "text": "阿禾带着约好的钱来取灯。你兑现了刻叶纹的承诺，他妹妹也把临时借的灯还了。那两个小时，你用在了周五下午。",
     "kind": "ending",
     "choices": [],
     "scene": "library",
     "speaker": null
    },
    {
     "id": "simple",
     "title": "第二天，素面灯亮了",
     "text": "妹妹把书摊在灯下。阿禾按约付了钱，你也留下了今晚的另一个小时。你们约好，如果以后再刻花纹，就另外商量。",
     "kind": "ending",
     "choices": [],
     "scene": "library",
     "speaker": null
    },
    {
     "id": "gift",
     "title": "一份说清楚的礼物",
     "text": "你说「这回算我送她的，等搬家时记得请我喝杯茶」。阿禾收下了。第二天你把灯交给他，材料和昨晚的两个小时由你承担。",
     "kind": "ending",
     "choices": [],
     "scene": "library",
     "speaker": null
    },
    {
     "id": "decline",
     "title": "这一晚留给自己",
     "text": "阿禾去隔壁问到一盏现成的灯。你们打了招呼，各自收摊。你没有接下交货的承诺，今晚仍可以照原来的安排过。",
     "kind": "ending",
     "choices": [],
     "scene": "library",
     "speaker": null
    }
   ]
  },
  "sortOrder": 30
 },
 {
  "id": "practice-family",
  "topic": "原生家庭与边界",
  "goals": [
   "换位理解",
   "开口协商",
   "照顾自己"
  ],
  "setting": "kitchen",
  "story": {
   "version": 1,
   "title": "饭桌旁的一通电话",
   "synopsis": "周六早有安排，家里又希望你回去。听听他们需要什么，试着回应。",
   "entry": "start",
   "cast": [
    "cat"
   ],
   "nodes": [
    {
     "id": "start",
     "title": "「周六能回来一趟吗？」",
     "text": "晚饭时妈妈打来电话：「周六家里换柜子，你回来帮一天吧。」你和久未见面的朋友已经买好了下午的车票。",
     "kind": "choice",
     "choices": [
      {
       "label": "先问几点最需要人",
       "next": "need"
      },
      {
       "label": "告诉她下午已经有约",
       "next": "time"
      }
     ],
     "scene": "home",
     "speaker": null
    },
    {
     "id": "need",
     "title": "师傅要来两次",
     "text": "早上要有人把旧书挪开，下午只需有人在家签收。妈妈说：「过去都是一家人一起弄，我其实也想你回来吃顿饭。」",
     "kind": "choice",
     "choices": [
      {
       "label": "上午搬书，午饭后走",
       "next": "morning"
      },
      {
       "label": "去一整天，先跟朋友商量",
       "next": "allDay"
      },
      {
       "label": "另约吃饭，请师傅协助搬书",
       "next": "anotherDay"
      }
     ],
     "scene": "home",
     "speaker": null
    },
    {
     "id": "time",
     "title": "她有点失望",
     "text": "「你回来的次数越来越少了。」电话里安静了一会儿。你仍然可以问清具体的事，也可以把这次能给的帮助说清楚。",
     "kind": "choice",
     "choices": [
      {
       "label": "我想知道你最需要哪一段",
       "next": "need"
      },
      {
       "label": "这次不回，约下周吃饭",
       "next": "anotherDay"
      }
     ],
     "scene": "home",
     "speaker": null
    },
    {
     "id": "morning",
     "title": "周六中午，你按时起身",
     "text": "旧书搬好了，妈妈多装了一盒菜给你带走。她还希望你多待一会儿，下午留下签收的是她。你赶上了和朋友约好的那班车。",
     "kind": "ending",
     "choices": [],
     "scene": "home",
     "speaker": null
    },
    {
     "id": "allDay",
     "title": "朋友也重新作了安排",
     "text": "朋友愿意改期，但原来的车票收了退票费。你们说好由你承担，下次见面的日子也定了下来。周六你和妈妈一起收拾了书柜。",
     "kind": "ending",
     "choices": [],
     "scene": "home",
     "speaker": null
    },
    {
     "id": "anotherDay",
     "title": "两顿饭有了各自的日子",
     "text": "妈妈找师傅谈好了搬书的费用。周六你去了原来的约会，下周你们约在她喜欢的馆子吃饭。她仍有点遗憾，也确实盼着那顿饭。",
     "kind": "ending",
     "choices": [],
     "scene": "home",
     "speaker": null
    }
   ]
  },
  "sortOrder": 40
 },
 {
  "id": "practice-bench",
  "setting": "model",
  "topic": "社区与公共空间",
  "goals": [
   "换位理解",
   "开口协商",
   "承担与补救"
  ],
  "story": {
   "version": 1,
   "title": "长椅该放在哪里",
   "synopsis": "池塘和坡道之间只够添一张长椅。换一个人的位置，看看同一条路。",
   "entry": "start",
   "cast": [
    "cat"
   ],
   "nodes": [
    {
     "id": "start",
     "title": "一张长椅，两处空地",
     "text": "岛上要添一张长椅。池塘边能看鱼，坡道中间适合歇脚。你可以站在常走这条路的人身边，也可以替大家安排这次试放。",
     "kind": "choice",
     "choices": [
      {
       "label": "当每天要在坡上歇脚的居民",
       "next": "walker"
      },
      {
       "label": "当负责摆放的志愿者",
       "next": "organizer"
      }
     ],
     "scene": "island",
     "speaker": null
    },
    {
     "id": "walker",
     "title": "每天走的那段坡",
     "text": "你提着东西走到半坡，总得停下来。你喜欢看鱼的地方，却很少有力气走到那里。碰上摆椅子的志愿者，你想怎么开口？",
     "kind": "choice",
     "choices": [
      {
       "label": "请他提着篮子陪我走一段",
       "next": "walk"
      },
      {
       "label": "提议先放一周，听两边的人怎么说",
       "next": "trial"
      }
     ],
     "scene": "island",
     "speaker": null
    },
    {
     "id": "organizer",
     "title": "投票的人都来齐了吗？",
     "text": "来看样椅的人大多从池塘过来，都喜欢把它放水边。有人捎来一句话：「每天最累的那几个人，今天恰好没走到这儿。」",
     "kind": "choice",
     "choices": [
      {
       "label": "去坡上听听没到场的人",
       "next": "walk"
      },
      {
       "label": "先试放，再约人来挪一次",
       "next": "trial"
      },
      {
       "label": "先按到场意见摆，留下改动的机会",
       "next": "move"
      }
     ],
     "scene": "island",
     "speaker": null
    },
    {
     "id": "walk",
     "title": "走到一半，你们停了下来",
     "text": "篮子的分量让这段路变长了。你们把椅子试放在半坡，下周请爱看鱼的人也来看看。池塘边仍缺座位，下次议事时还要有人替他们开口。",
     "kind": "ending",
     "choices": [],
     "scene": "island",
     "speaker": null
    },
    {
     "id": "trial",
     "title": "试坐的人带来了新线索",
     "text": "半坡的位置有人休息，但靠路中央会挡推车。你们把椅子挪到坡边，请一位推车的人再走一遍。试放多花了一趟工夫，也让原先没发言的人用上了它。",
     "kind": "ending",
     "choices": [],
     "scene": "island",
     "speaker": null
    },
    {
     "id": "move",
     "title": "椅子摆好了，意见还在来",
     "text": "池塘边坐满了人，也有人写下「我走不到那里」。你们需要决定，谁负责回应和下一次搬动。",
     "kind": "choice",
     "choices": [
      {
       "label": "我约投诉的人一起走走",
       "next": "walk"
      },
      {
       "label": "约好周末再试另一个位置",
       "next": "trial"
      }
     ],
     "scene": "island",
     "speaker": null
    }
   ]
  },
  "sortOrder": 50
 },
 {
  "id": "practice-rain",
  "topic": "道德与责任",
  "goals": [
   "权衡取舍",
   "换位理解",
   "承担与补救"
  ],
  "setting": "evening",
  "story": {
   "version": 1,
   "title": "雨夜借灯",
   "synopsis": "你答应今晚归还一盏灯，雨里又有人需要照明。你的选择会影响谁？",
   "entry": "start",
   "cast": [
    "cat"
   ],
   "nodes": [
    {
     "id": "start",
     "title": "码头上只有一盏灯",
     "text": "你借了守门人阿芦的灯，说好八点还。七点五十，有位送货人请你把灯借给他，他要沿湿滑的小路走十分钟。",
     "kind": "choice",
     "choices": [
      {
       "label": "先问阿芦今晚怎样用灯",
       "next": "ask"
      },
      {
       "label": "把灯交给送货人",
       "next": "late"
      },
      {
       "label": "陪他到有屋檐的路口",
       "next": "together"
      }
     ],
     "scene": "island",
     "speaker": null
    },
    {
     "id": "ask",
     "title": "阿芦正等着查船绳",
     "text": "「八点我要提灯巡一圈。送货人要是能等，巡完可以一起走。」送货人看了看表，说晚到的话得先给收货人捎个口信。",
     "kind": "choice",
     "choices": [
      {
       "label": "帮忙捎信，一起等巡完",
       "next": "wait"
      },
      {
       "label": "先陪他走一段，再赶回来",
       "next": "together"
      }
     ],
     "scene": "island",
     "speaker": null
    },
    {
     "id": "late",
     "title": "八点十分，灯才回来",
     "text": "送货人安全回来时，阿芦刚摸黑查完第一条船绳，第二条还没查。他把这件事告诉你，等你回应。",
     "kind": "choice",
     "choices": [
      {
       "label": "说明经过，接手余下的巡查",
       "next": "repair"
      },
      {
       "label": "道歉，约好下次先问过他",
       "next": "apology"
      }
     ],
     "scene": "island",
     "speaker": null
    },
    {
     "id": "wait",
     "title": "第二天，三个人都有话说",
     "text": "阿芦按时查完了船绳。收货人因为收到了口信，多等了一刻钟。送货人说下次会早些检查自己的灯。",
     "kind": "ending",
     "choices": [],
     "scene": "island",
     "speaker": null
    },
    {
     "id": "together",
     "title": "在有灯光的地方分开",
     "text": "你举灯陪送货人到路口。他自己选了绕远但有屋檐的街，你则按约把灯还给阿芦。第二天再见，他说多走的那段路比想象中长。",
     "kind": "ending",
     "choices": [],
     "scene": "island",
     "speaker": null
    },
    {
     "id": "repair",
     "title": "一起查完剩下的船绳",
     "text": "阿芦接过灯，带你看还没查的地方。巡完时比往常晚了些。他收下你的帮忙，也请你下次先和他商量。",
     "kind": "ending",
     "choices": [],
     "scene": "island",
     "speaker": null
    },
    {
     "id": "apology",
     "title": "留下一个可以兑现的约定",
     "text": "阿芦自己查完了剩下的船绳。第二天你再去见他，他给你留了值班处的号码，约好以后赶不及归还时先打个电话。",
     "kind": "ending",
     "choices": [],
     "scene": "island",
     "speaker": null
    }
   ]
  },
  "sortOrder": 60
 }
]
$catalog$::jsonb)
), inserted AS (
  INSERT INTO content_items(id, kind, status, latest_version, definition)
  SELECT definition->>'id', 'adult-practice', 'published', 1, definition FROM seeds
  RETURNING id, definition
)
INSERT INTO content_versions(item_id, version, definition) SELECT id, 1, definition FROM inserted;
