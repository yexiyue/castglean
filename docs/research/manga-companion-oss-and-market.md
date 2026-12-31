# 漫画伴读：同类开源项目与市场前景（2026-12）

日期：2026-12-31。背景：用户要为漫画伴读选视觉模型（见[漫画伴读的视觉模型调研](manga-vision-models.md)），并要求查清两件事——网上有没有人做过同样的东西、市场前景如何。本文承接[有声漫画调研](audio-comics.md)（2026-11-06 的需求与供给快照），补上逐个核实过的开源项目清单、商业竞品、2026 年的市场数字与前景判断。未做任何用户访谈或产品实测，不改变「未排期、spike 先行」的状态。

数据口径与核实等级：

- **【一手】** GitHub 仓库元数据（星数、创建与最近推送日期、许可证，经已登录的 `gh api` 读取）与 README 原文；财联社、36氪/DataEye 报告原文；CastReader、Ezytoon 官网页面原文。
- **【页面摘要】** 抓取工具对页面的摘要（Ezytoon 定价细节、Yomite Voice、awesome-manyu 分区）。
- **【二手】** 仅见于搜索摘要：艾媒的长音频与有声书数字、抖音与快手的漫剧分账政策、日本 ボイスコミック 与全球漫画/有声书规模、Toonsutra 融资。引用前需回源。
- **【推断】** 本文对「为什么没人做成」的解释是推断，没有直接证据。

## 结论

1. **想法不新，做的人不少，但没有一个人做成。** 本次检索到直接同类的开源项目约 25 个，除研究模型 magi（485★）与解说视频工具 Aniflow（208★）外全部低于 90★，其中十余个是 0–3★，且多数建于 2026 年下半年。和你设想最接近的是 mangaloud（Android 上朗读气泡、随语音滚动高亮、每条气泡返回说话人与语气）和 Tolkium/manga-reader（气泡检测器 + 本机 Qwen3-VL + Kokoro，随滚动朗读），两者都是 1★ 以下、两三个月大的个人作品。
2. **「漫画 + 配音」的需求在爆发，但爆发的是内容，不是工具。** DataEye 口径下 2026 年国内 AI 剧/漫剧市场预计 400 亿元（同比 +138%）；红果免费漫剧 2025-10 上线，到 2026-05 月活近 4000 万、月人均单日使用 90.7 分钟。开发者的注意力也在制作侧：开源漫剧制作工具 Toonflow 有 25,943★，awesome-manyu 收录了 347 个制作类项目。
3. **个人伴读工具是小众利基。** 直接竞品是平台免费提供的专业配音漫剧（红果）、一批免费的开源小项目，以及少量独立商业产品（Ezytoon、Yomite Voice、CastReader）。没有任何官方漫画应用内置朗读功能（【二手】，属于未检索到而非证伪）。
4. **需求长期存在，且有四个稳定的驱动。** r/manga、r/LearnJapanese、r/mangapiracy 从 2019 年到 2026 年反复出现「有没有能把漫画读给我听的 app」这类帖子，回答始终是「自己 OCR 再贴进 TTS」；视障者无法访问漫画是各国研究项目的共同出发点；通勤、健身、眼睛累是用例；日本的 ボイスコミック 已是集英社的常规内容品类，韩国的音频剧被公认为「只有顶级 IP 才做得起」的二级市场。
5. **为什么没人做成，我的推断有四条：** 说话人归属到 2026 年云端模型才够用（见视觉模型调研）；用户自带的漫画多为盗版扫描，商业产品不敢碰，于是只剩开源 hobby 项目；个人工具付费意愿低，而同样的管线在制作侧有平台分账；伴读式需要一个完整的漫画阅读器，对独立开发者太重。
6. **对 TaleTwill 的判断：** 作为「个人收听」工具的延伸功能值得做——本地优先正好规避版权与隐私问题，多角色 casting 与 TaleChime 是现成能力；作为独立商业产品前景有限；若要商业化，面向版权方的「低成本音频剧」比面向 C 端更有逻辑，但那是另一个产品，不在当前定位内。

## 一、同类开源项目

按形态分组。星数与日期取自 2026-12-31 的 GitHub 元数据。

### A. 伴读 / 朗读（与「伴读式」同形）

| 项目 | ★ | 创建 / 最近推送 | 许可 | 做法 |
| --- | ---: | --- | --- | --- |
| [Aarul5/mangaloud](https://github.com/Aarul5/mangaloud) | 0 | 2026-11-20 / 2026-12-23 | GPL-3.0 | Android 浏览器，打开漫画站章节后点「Read」。长条切成分辨率等分的重叠切片，每批四片送 Claude，返回每条气泡的文本、位置、类型、说话人、语气与强度；随语音滚动高亮；拟声词丢弃；结果缓存；自动下一话。带一份可编辑的「阅读指南」提示词，专门写怎么判断说话人与语气 |
| [Tolkium/manga-reader](https://github.com/Tolkium/manga-reader) | 1 | 2026-10 / 2026-10 | — | 浏览器扩展 + 本机服务：气泡检测器给精确框，Qwen3-VL（Ollama）逐框读文本与类型，Kokoro 发声；气泡完整进入视口时朗读；跳过拟声词、水印、汉化组署名；全本机 |
| pl146/manga-voice-reader | 1 | 2026-03 | — | Chrome 扩展，气泡检测 + OCR + TTS，macOS 本机 |
| HarukiToreda/Manga-Voice-Reader | 1 | 2026-08 | — | 随滚动朗读分格，页面 OCR + 本机神经 TTS，去重 |
| [tahmid-chowdhury/MangaVox](https://github.com/tahmid-chowdhury/MangaVox) | 1 | 2025-03 / 2025-04 | 无 | Web 应用，ElevenLabs + DeepSeek R1 + MangaDex，「每个角色不同声音」，README 自述早期开发，已停更 |
| IlhamXkyo/comic-voice-reader | 0 | 2026-12 | — | PyQt6 屏幕阅读器，滚动检测 + 去重 + Windows OCR/RapidOCR + SAPI/Edge-TTS |
| [VrajVyas11/AI_Manga_Reader](https://github.com/AI-Manga-Readers/AI_Manga_Reader) | 60（38 fork） | 2025-01 / 2026-12-30 | MIT | MangaDex 客户端，OCR + 翻译 + TTS 朗读，多语言 |

### B. 转音频 / 有声书（与「广播剧式」同形）

| 项目 | ★ | 创建 / 最近推送 | 许可 | 做法 |
| --- | ---: | --- | --- | --- |
| [L4N14KE4/ToonDub](https://github.com/L4N14KE4/ToonDub) | 0 | 2026-07 | — | Google Cloud Study Jam 2026 参赛作。Gemini 抽取说话人、台词、情绪，按角色配音成音频剧。动机写得很清楚：韩国网漫的音频剧是验证过的二级市场，但声优成本让只有顶级 IP 能做；视障者无法访问网漫；开车健身时「用耳朵看网漫」 |
| elClie/Manga-to-Speech | 0 | 2026-10 | — | 面向视障者，把漫画页转成叙述体散文 + 多音色 TTS |
| [Shaima-Almarzooqi/Accessible-Manga-Reader](https://github.com/Shaima-Almarzooqi/Accessible-Manga-Reader) | 2 | 2026-12 | — | Windows 应用，AI 视觉服务逐页读出「谁做了什么、谁说了什么、字幕与音效」，供屏幕阅读器；可导出 EPUB、Word、PDF、MP3；有「角色库」；默认 Gemini 4 Hydrogen，README 记录「GPT-6.1 Terra 与 GPT-6.2 Sol 准确率相当，Claude Opus 5.5 读得更好」 |
| [xiaoiver/comic-audiobook](https://github.com/xiaoiver/comic-audiobook) | 1 | 2026-09 | — | 中文项目。Codex 技能 + 脚本 + 提示词，把漫画 PDF/图片做成「角色音色一致、带情绪与音效」的有声书视频（Seed Audio TA2A） |
| darshanrao/sonokomi-manga-narration | 3 | 2025-10 | — | 按角色配音的漫画叙述平台 |
| iMrLopez/mangAI | 0（2 fork） | 2025-07 / 2025-11 | 无 | 英文漫画 → AI 音频叙事 |
| [Sayandeep1013/TomeVoice](https://github.com/Sayandeep1013/TomeVoice) | 28 | 2026-08 / 2026-12-16 | GPL-3.0 | 离线「任何书读出来」，支持漫画、EPUB、PDF、网文 |

### C. 解说视频 / 漫剧（管线同源，产出是视频）

| 项目 | ★ | 创建 / 最近推送 | 许可 | 做法 |
| --- | ---: | --- | --- | --- |
| [aashish254/Aniflow](https://github.com/aashish254/Aniflow) | 208 | 2026-09-25 / 2026-12-14 | MIT | 条漫解说视频自动工作室。视觉管线是 YOLOv8 + **Magi v2**（角色、说话人），多音色 TTS，视频合成——与你的管线几乎一致，只是输出为解说视频 |
| [pashpashpash/manga-reader](https://github.com/pashpashpash/manga-reader) | 86 | 2025-05 | — | 漫画单行本 PDF → GPT-4V 总结 → ElevenLabs 旁白 → 视频 |
| iEatNoodlez/RecapStudio / ManhwaForge / webtoon-to-video | 7 / 7 / 5 | 2026 | — | 检测分格 → 读文字 → 写解说 → TTS → 成片，均为本机运行 |

### D. 可直接复用的基础件

- **[ragavsachdeva/magi](https://github.com/ragavsachdeva/magi)**（485★，2024-01 / 2025-06，无许可证声明）：漫画专用的角色、文本块、分格检测，阅读顺序，说话人归属，全书角色命名。专用模型里的最强，需 A100 级 GPU，2025-06 后停更。**注意没有 LICENSE 文件**，复用代码前要先确认授权。
- **kha-white/manga-ocr**（2875★，GPL-3.0）、**mokuro**（1817★，GPL-3.0，浏览器内可选中文本的漫画阅读器）、**hamstu/kimochi-mangaocr**（Rust/Candle 移植，GPL-3.0）。
- **ogkalu/comic-text-and-bubble-detector**、**dmMaze/comic-text-detector**：气泡检测。
- **[HayaiApp/HayaiTTS](https://github.com/HayaiApp/HayaiTTS)**（130★，Kotlin）：Android 端侧神经 TTS，供带朗读的小说/漫画阅读器使用。
- **anezih/bubblezoom.koplugin**（44★）：KOReader 的气泡放大插件——电子墨水阅读器上也有人在解决「气泡看不清」。

### E. 带听书的阅读器（小说为主，漫画是附带）

Aminark/legado-ios（573★，离线听书、多人朗读、漫画）、ch6vip/novel-sound（2326★，「什锦铺」聚合小说、短剧、漫剧、听书、漫画，Flutter + Rust）、HnDK0/MiruTime（43★）、MintSolstice/LuminaRead（3★，自述「AI 伴读、神经听书」）、ciddwd/overlay-translator（1730★，屏幕翻译 + TTS）。国内「阅读」书源生态里听书是标配，「多人朗读」已是卖点，但漫画朗读在这些应用里都不是重点。

### 从这些项目里能直接拿走的经验

- **切条要有重叠**：mangaloud 和 Tolkium 都遇到长条漫画在图片边界被切断的气泡，前者用重叠切片，后者把跨图的半个气泡拼回去。
- **气泡坐标靠检测器，文本和类型靠 VLM**：Tolkium 的流水线最清楚——检测器给精确框，VLM 逐框读文本和类型，再决定读不读。这比让 VLM 报坐标可靠。
- **拟声词一律不读**：所有项目的共识。mangaloud 进一步把文本分成对话、想法、旁白、系统窗口（游戏数值）、反应音（咳嗽、尖叫）、拟声词六类，各有朗读策略。
- **说话人判断靠提示词 + 上下文**：mangaloud 的「阅读指南」写了三条线索——已知角色的长相、前几批已读的台词、气泡尾巴和台词里的称呼。这与 MangaParser 论文和 SSIC 的结论一致（见[视觉模型调研](manga-vision-models.md)）。
- **结果缓存**：一章只送一次云端，之后纯本机播放。成本和隐私都靠这一条。

## 二、商业产品

| 产品 | 形态 | 角色分声 | 价格 | 与本设想的关系 |
| --- | --- | --- | --- | --- |
| [Ezytoon](https://ezytoon.com/)（Athena Dev Tech，© 2026） | 浏览器端「audio manga」平台，逐格运镜朗读，带环境音与音效，可气泡内翻译 | **有**，整套角色配音或单叙述者 | 按页买：$2.99/50 页到 $34.99/1000 页，无订阅；自己文件前 4 页免费 | **最接近的竞品**。CBZ/ZIP/EPUB/文件夹，文件在本机解包；支持中日韩英；拒绝色情页；要求用户拥有版权。不公布用户数 |
| [Yomite Voice](https://yomite.app/en/use-cases/manga)（AityTech） | iOS / iPadOS / Mac / Android 阅读器，CBZ/CBT，端侧 Apple Live Text OCR | 无，单音色 | 每天免费 20 分钟，Premium 解锁翻译等 | 端侧、隐私，但只是「一个声音念字幕」 |
| [CastReader](https://castreader.com/blog/best-manga-readers-with-tts-2026) | TTS 阅读器 SaaS，桌面扩展可在 MANGA Plus、WEBTOON 网页做图片 OCR 朗读 | 无，自述「不含自动角色分配或有声书级演绎」 | 每天免费 20 分钟 AI 朗读，Pro 付费 | 覆盖网页正版源，但不做角色分声 |
| 红果免费漫剧（字节） | 平台内容，专业或 AI 配音的动态漫画 | 有 | 免费 + 广告 | **真正的替代品**：用户为什么要自己给扫描件配音，平台免费送专业配音 |
| ボイスコミック（集英社 Jump+ 频道等） | 平台内容，声优配音 | 有 | 免费（YouTube） | 需求证据，2026 年仍在出「ボイコミ総集編」【二手】 |
| Toonsutra（印度） | 平台内容，Gemini 驱动的沉浸音频「Cinematic Mode」 | 有 | 平台内 | 平台级实现，用户不能导入自己的漫画；累计融资约 590 万美元【二手】 |
| Bubboz（韩国）、漫播 / 猫耳（国内广播剧） | 平台内容 | 有 | 付费 | 付费音频剧的用户习惯已被验证 |

## 三、市场：需求侧

### 中国：漫剧与听书

- **AI 剧/漫剧**（DataEye《2026 上半年 AI 剧漫剧数据报告》，财联社 2026-07-27 转述）：前 5 个月市场规模 220 亿元，2026 年全年预计 400 亿元，同比 +138%；预计 2027 年初用户规模达 7 亿量级。
- **微短剧大盘**（DataEye《2026 上半年真人微短剧数据报告》，36氪发布）：2026 年微短剧与 AI 剧漫剧合计预计突破 1210 亿元；微短剧用户 8.51 亿，占网民 66.7%，近 4 个月新增 1.33 亿，报告归因于 AI 剧/漫剧内容的引入。
- **红果免费漫剧**：2025-10 上线，2026-05 月活接近 4000 万；上线次月月人均单日使用 70.9 分钟，2026-02 达 90.7 分钟。对照：红果免费短剧月活 3.57 亿、125 分钟。
- **监管**：2026-07《微短剧发展管理办法》正式发布，行业进入法治化监管。
- **长音频**【二手】：2025 年中国长音频市场约 337 亿元（艾媒）；有声阅读用户 6.17 亿、网络音频年度付费用户 1.88 亿（人民日报海外版 2026-09）。口径差异大，「声音经济」整体口径 2025 年为 6110 亿元。

### 日本、韩国、全球【二手】

- 日本：ボイスコミック 是集英社的常规内容品类，2026 年 Jump+ 频道仍在出年度总集编，被当作低成本测试 IP 与动画试水的手段；声优市场报告称 YouTube、TikTok、有声书、语音剧等「声音优先」内容需求大增；没有 ボイスコミック 单独的市场规模数字。2025 年日本动画产业 4.4491 万亿日元创历史新高。
- 韩国：ToonDub 的动机陈述——网漫音频剧是验证过的二级市场，但声优录制成本让只有顶级 IP 能做。
- 全球：漫画市场 2025 年 111.6 亿美元 → 2026 年 115.2 亿美元（Mordor）；有声书市场 2025 年 78.5 亿美元 → 2026 年 86.8 亿美元 → 2031 年 143.4 亿美元（Mordor）。

### 用户之声

Reddit 上可追溯到 2019 年的 r/manga 帖子「有没有网站或 app 能把漫画读给我」，到 r/LearnJapanese（2020）「有没有音频漫画这种东西」，再到 r/mangapiracy（2025–2026）「有没有免费的漫画朗读扩展」「有没有给大作漫画配音的阅读器」，结论始终是「这从来不存在，除非你把 TTS 算上」。用例集中在眼睛累、通勤、开车、视障。本次未统计帖子数量与互动量，只能作为定性证据。

## 四、市场：供给侧与经济性

### 创作者侧是平台巨头的战场【二手】

- 字节：即梦 / 小云雀「漫剧创作工具」上传 10–20 万字剧本后自动拆分剧情、批量生成角色与分镜、一键成片；剪映 Hub 打通「AI 生成 → 剪辑 → 抖音发布」。2026 年字节漫剧日 token 消耗突破 7000 万元，首次超过真人短剧。
- 快手：可灵 3.0（2026-02），6000 万创作者；2026-05 磁力引擎大会宣布 8 亿元分账 + 2 亿元孵化 + 10 亿流量扶持，漫剧广告消耗半年增长近 20 倍。
- 分账现实：抖音最高保底 360 万 + 20% 永久分账，但红果 2026-05 起全面取消 AI 短剧保底分账；普通团队每万次有效播放分账约 5–10 元；有中腰部创作者 12 集漫剧分账 19.64 元。2026 上半年抖音端新上线 AI 剧/漫剧 22.19 万部，播放破亿的 1055 部（约 0.48%）。
- 开源侧：Toonflow 25,943★；[awesome-manyu](https://github.com/TWO-ICE/awesome-manyu) 收录 347 个项目（2026-12-28），分一站式平台、编剧与 Agent Skills、生图与角色一致性、视频生成、配音与口型、漫画翻译与出海、合成剪辑。其中配音区全是通用 TTS（GPT-SoVITS、fish-speech、MOSS-TTSD、IndexTTS、VoiceStudio），**没有一个是「把已有漫画变成有声读物」的工具**。

### 个人工具侧

- 开源：约 25 个项目，全部 hobby 规模，无一形成社区。
- 商业：Ezytoon、Yomite Voice、CastReader 三个独立小产品，都不公布用户数；Ezytoon 是唯一做多角色配音的。
- 官方：没有出版社或平台的官方漫画应用内置朗读【二手，未检索到】。

## 五、前景判断

**需求是真的，而且在涨；但涨的是「看配音漫画」的内容消费，不是「给自己的漫画配音」的工具消费。**

| 维度 | 判断 | 依据 |
| --- | --- | --- |
| 需求存在性 | 强 | 400 亿元内容市场、红果漫剧 4000 万月活、日本 ボイスコミック 常态化、Reddit 十年重复请求 |
| 个人工具的市场规模 | 小 | 所有同类开源项目加起来不到 1000★；三个商业产品不公布用户数；平台免费内容是直接替代 |
| 竞争强度（个人工具） | 低，但对手是免费 | 开源小项目免费、红果免费，付费的只有 Ezytoon（按页几分钱） |
| 竞争强度（制作侧） | 极高，且头部效应残酷 | 即梦、可灵、剪映；0.48% 的作品播放破亿；分账 5–10 元/万次 |
| 技术可行性 | 2026 年才够用 | 说话人绑定云端 Flash 档 87%、旗舰 92%，本机约 72%（见视觉模型调研） |
| 与 TaleTwill 定位的契合 | 高 | 「个人收听、本地优先、用户自己的文件」正是开源 hobby 项目的定位，也是商业产品因版权不敢碰的地方 |

三个具体的判断：

1. **作为独立商业产品，不建议。** 用户画像被三面夹击：想看配音漫画的人去看红果（免费、专业配音、有动效）；想听自己扫描件的人用免费开源项目或自己拼；愿意付费的人极少，Ezytoon 的定价（约每页 3.5–6 美分）也说明它只能按用量收。
2. **作为 TaleTwill 的延伸功能，值得做。** 它和「个人收听」定位一致，与小说听书共享 casting、音色、合成、导出，多角色 casting 是所有 hobby 项目都没有做好的部分（它们多数只按说话人分配通用音色），而这正是 TaleChime 的强项。隐私优先是唯一能同时解决版权和隐私问题的形态。
3. **若想商业化，B 端比 C 端有逻辑。** ToonDub 的论点成立：中小漫画 IP 的音频剧因为声优成本做不了，而「漫画 → 多角色音频剧」的管线可以把成本压到接近零。客户是有版权的中小出版社、网漫工作室、有声剧平台（猫耳、漫播这类需要内容的平台）。但这是 B2B 产品，与 TaleTwill 的个人工具定位不同，只能作为后续选项。

## 六、建议

- 定位不变：个人收听工具的延伸功能，spike 先行（见[有声漫画调研](audio-comics.md)的 spike 方案与[视觉模型调研](manga-vision-models.md)的模型组合）。
- spike 时直接借鉴三样东西：Tolkium 的「检测器给框、VLM 读内容」分层，mangaloud 的六类文本分类与可编辑阅读指南，Aniflow 用 Magi v2 做说话人的做法（作为对照基线）。
- 差异化押在两处：多角色 casting 与音色一致性（TaleChime 现成），以及人工校正体验（所有同类项目都把说话人错误留给用户自己忍）。
- 不进制作侧：不与即梦、可灵、剪映、Toonflow 比，不做视频输出。
- 复用第三方代码前核许可证：magi 没有 LICENSE 文件，manga-ocr、mokuro、kimochi-mangaocr、mangaloud 都是 GPL-3.0。

## 未验证边界

- 三个商业产品（Ezytoon、Yomite Voice、CastReader）的收入、用户数、留存一概未知，「小众」是从定价方式和不公布数字推断的。
- 艾媒、Mordor、日韩与分账政策的数字都来自搜索摘要，未逐条回源；DataEye 与财联社的数字已回源。
- 「没有官方漫画应用内置朗读」是未检索到，不是证伪。
- 「为什么没人做成」的四条原因是推断；没有访谈任何用户，也没有量化 Reddit 的需求规模。
- B 端音频剧方向没有任何客户验证，只是从 ToonDub 的动机陈述与国内有声剧平台的付费习惯推出来的。

## 来源

- 开源项目元数据：GitHub API（2026-12-31），项目链接见正文表格
- 漫剧与微短剧：[财联社：2026 年国内 AI 剧漫剧市场规模将达 400 亿元](https://www.cls.cn/detail/2437394)、[36氪：DataEye 2026 上半年真人微短剧报告](https://m.36kr.com/p/3924831083435650)、[艾媒：2025 年中国长音频市场竞争格局](https://www.iimedia.cn/c400/107323.html)、[艾媒：2026 年中国有声书行业发展趋势](https://www.iimedia.cn/c400/118888.html)、[人民日报海外版](http://paper.people.com.cn/rmrbhwb/pc/content/202609/25/content_30183092.html)
- 商业产品：[Ezytoon](https://ezytoon.com/)、[Ezytoon 竞品指南](https://ezytoon.com/guides/best-apps-to-read-manga-with-voices)、[Yomite Voice](https://yomite.app/en/use-cases/manga)、[CastReader](https://castreader.com/blog/best-manga-readers-with-tts-2026)
- 日本与全球：[Jump+ 频道](https://www.youtube.com/@jumpplus_channel/videos)、[声優市場 2026](https://note.com/voicecamp_school/n/n2bdd15a66d8e)、[Mordor 漫画市场](https://www.mordorintelligence.com/ja/industry-reports/manga-market)、[Mordor 有声书](https://www.mordorintelligence.com/industry-reports/global-audiobook-market)
- 用户之声：[r/manga](https://www.reddit.com/r/manga/comments/btfbt6/anyone_here_know_of_a_website_or_app_i_can_use)、[r/LearnJapanese](https://www.reddit.com/r/LearnJapanese/comments/g1tx2o/is_there_such_a_thing_as_audiomanga_manga_read)、[r/mangapiracy](https://www.reddit.com/r/mangapiracy/comments/1s4p1wf/anyone_know_of_a_free_manga_read_aloud_extension)
- 制作侧生态：[awesome-manyu](https://github.com/TWO-ICE/awesome-manyu)、[Toonflow](https://github.com/HBAI-Ltd/Toonflow-app)
