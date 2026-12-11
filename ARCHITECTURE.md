# ARCHITECTURE — XDF Verbatim

> 现状架构，以当前工作区源码为准。2026-12-11 V16/V16b（东方听记接入、两源同构落盘）老师实机验收通过。2026-11-07 用户确认 V9 绑定找回录音、写回播放器去重已在真实 Obsidian 环境通过；不据此推定其他项目已验收或已发布新版本。

## 定位

会议流水线插件，两条转写来源并存：

1. **本地链路**：面板内录音 → 讯飞「录音文件转写大模型」（发言人分离）
2. **听记链路（2026-12-11 新增）**：从「东方听记」拉取录音（mp3）与云端发言人转写稿 → 落盘接入同一后续流程

两源汇入同一条后续链路：LLM 按页面约束整理《会议记录》《教研笔记》→ 面板预览确认后写回例会文件夹。

**职责边界（2026-11-05 修订）**：

| 范围 | 归属 | 内容 |
|---|---|---|
| 建档 / 记录 / 添加页面 | `xdf-base` | 三个 preset 留在 base；目录命名（`{fy}/{seasonFolderName}/{date} 第{n}次例会`）、frontmatter、空壳文件、模板渲染全部由 base 负责 |
| 录音 / 转写 / 整理 / 写回 | 本插件 | 面板录音 → 转写 → 整理 → 写回**已存在**的 md 文件 |
| `attachment/` 子目录 | 本插件 | base 暂无此能力，由本插件按需创建 |

本插件**不自建例会目录、不读写模板、不参与例会文件夹命名**。与 base 的唯一接触面是「一个已存在的文件路径 + 一段正文」，因此 base 调整目录格式时本插件无需跟着改。

## 目录结构（现状）

```
src/
  main.ts            ← 入口 + 编排：注册命令/面板/Ribbon；bindCurrentFile / startRecording /
                       stopRecording / transcribe / organize / writeToNote / clearPanel；
                       fetchTingjiList / selectTingji（听记导入）；PanelHost 实现
  types.ts           ← 跨模块接口契约（Binding / Session / Provider / Recorder / Settings），改动需同步各方；
                       Session 含 source（local / tingji）与 tingjiFileId
  settings.ts        ← 设置页：讯飞 appId/apiKey/apiSecret/timeout/poll、LLM baseUrl/key/model、东方听记 Token（密码框）
  session.ts         ← data.json 读写：mergeSettings 两层深合并、loadPersistedData、createEmptySession、describeState
  record/
    Recorder.ts      ← MeetingRecorder implements Recorder（webm/opus，pause/resume/abort）
  providers/
    xunfei.ts        ← 讯飞录音文件转写（HMAC-SHA1 签名 + upload/getResult 轮询），HttpAdapter 可注入
    tingji.ts        ← 听记宿主侧适配器：requestUrl 的 JSON / 二进制（arrayBuffer）实现注入给 TingjiClient
  tingji/            ← 东方听记客户端模块（2026-12-11 老师拍板）：**零 Obsidian 依赖、模块内不做文件 I/O**，
                       整目录可拷贝给后续插件复用；消费方只 import "./tingji"
    types.ts         ← TingjiSettings / 列表与详情 / 转写与下载类型 / TingjiError；通道凭证 appId+appSecret 常量
    signing.ts       ← buildGatewaySignHeaders / md5Hex 纯函数（HMAC-SHA1 网关加签，可单测）
    client.ts        ← TingjiClient：list / detail / getTranscript / getAudioDownloadInfo /
                       downloadAudioBinary / pollUntilReady；本地日期窗（formatLocalDate / buildLocalDateWindow）、
                       parseTranscriptData / renderTranscriptMarkdown
    index.ts         ← 唯一出口 barrel
  panel/
    MeetingPanel.ts  ← ItemView：绑定/录音/转写/整理/预览/写入/清零/从听记导入，ConfirmModal 二次确认
  llm/
    client.ts        ← NewAPI 兼容口（POST {baseUrl}/chat/completions，Bearer；返回 content＋truncated 标记）
    prompts.ts       ← PromptSpec 路由表（meeting / research）：systemRules 类型专属规则；V13 起无兜底章节
    organize.ts      ← buildOrganizeMessages / cleanModelOutput / organize（一次调用，返回 draft＋truncated）
  util/
    crypto.ts        ← sha256Hex、hmacSha1Base64、randomAlphaNumeric
    format.ts        ← formatDuration、recordedMs、sanitizeFileName、buildAudioBaseName
    vault.ts         ← ensureFolder、uniquePath、splitFrontmatter、insertPlayerAtBodyTop、appendMeetingLink（带 label）、writeTextFile（内容相同不写）
    audio-naming.ts  ← 两源统一命名与归属判定：buildSessionFileNamePlan、buildTranscriptPathForAudio、
                       isOwnedMp3Path / matchTranscriptBasename（isOwnedAudioPath 的 webm 语义未变）、
                       findLatestSessionFilePair（参数化找回公共函数）
    note-body.ts     ← 正文纯逻辑（零依赖）：播放器行识别（webm/mp3/m4a）、📝 逐字稿链接幂等插入、
                       stripLeadingPlayerAndLinks（整理输入剥离）、extractTranscriptText（md 去标题回填）
    session-guard.ts ← isImportBusy（上传/转写/整理/写入/录音中一票否决）、isTingjiSessionInFolder（活跃听记会话优先保护）
    transcript-sync.ts ← 转写稿落盘策略表（local 保存同步覆盖 / tingji 导入时渲染不回写）+ planTranscriptSync
```

## 数据流

```
本地录音线（讯飞）：
绑定页面（当前笔记 → 确认 会议记录 / 教研笔记 → 校验例会文件夹）   ← 仅面板内存
  ↓
录音（MediaRecorder → Blob）
  ↓ 落盘 attachment/{YYYY-MM-DD} {类型}.webm + 绑定页面顶部插 ![[音频]] + 首页 📂 追加 - [[音频|🎧 会议录音]]
转写（讯飞 upload → orderId → 轮询 getResult）→ transcript（面板可编辑）
  ↓ 转写完成与防抖编辑保存 → 覆盖落盘 attachment/{YYYY-MM-DD} {类型} 逐字稿.md + 正文幂等插 - [[…逐字稿.md|📝 转写逐字稿]]

听记导入线：
绑定页面 →「从听记导入」→ my-list（本地日期最近 7 天）→ 手动点选 fileId
  ↓ 轮询 detail 到 audioProcessStatus=2 → transcription + download/audio
落盘 attachment/：{YYYY-MM-DD} {类型}.mp3 + {…} 逐字稿.md + {…} 逐字稿.json（原始留档）
  ↓ 正文播放器 + 首页 📂 音频/逐字稿两条链接 + 正文 📝 逐字稿链接（幂等）

汇合：
整理（system: 通用风格规范＋类型专属规则，页面章节为唯一结构权威；user: transcript + 绑定页面正文去播放器/链接）→ draft（带截断标记）
  ↓
面板预览（可编辑）→ 用户点「确认写入」
  ↓
保留原 frontmatter、整体替换正文（播放器上移保留、📂/📝 链接幂等重建）→ 写回绑定页面
```

## 持久化

- 插件 `data.json`：`{ settings, session }`，每次状态变更即写；`session` 含 `audioPath` / `audioHash` / `orderId` / `signatureRandom` / `state` / `transcript` / `draft` / `error` / `source`（local / tingji，旧数据缺省 local）/ `tingjiFileId`（本地录音为 null）
- **跨重启不续轮询**：`orderId` 只在转写成功后落库，重启后重新点「转写」会重新上传音频（结果正确、只是重复消耗一次上传/转写）。用户已取消跨重启续轮询计划，此处仅保留当前行为说明
- **绑定关系（targetFile / meetingFolder / docType）不持久化**，重启即失效，仅作面板工作态；重启后转写/整理/写入需重新绑定页面
- **绑定即找回（两源统一，2026-12-11 老师实机确认）**：`bindCurrentFile()` 调 `restoreSessionFromBinding()`，走 `findLatestSessionFilePair(attachmentDir, files, displayName, formats)` 公共函数：输入 = 目录 + 页面名 + 可接受音频后缀集合（`SESSION_AUDIO_FORMATS`：webm→local、mp3→tingji），找最新「音频 + 逐字稿」对。逐字稿缺失时降级为仅找回音频（兼容历史无落盘 md 的旧数据，讯飞旧行为等价）。主流程**无 if(来源) 分叉**，新来源加一行格式即可。
- **统一落盘口径（2026-12-11 老师拍板，替代旧「不在 vault 生成中间文件」约定）**：两源转写稿一律落盘例会 `attachment/`，与录音同放、同名前缀：音频 `yyyy-MM-dd {displayName}.mp3/.webm`，逐字稿 `yyyy-MM-dd {displayName} 逐字稿.md`（讯飞=纯文本转写稿；听记=发言人 Markdown），听记另存原始 `… 逐字稿.json`。重名 uniquePath 空格序号。讯飞侧转写完成即写、面板编辑防抖保存**覆盖同一文件**；听记侧导入时写入、面板编辑不回写（保发言人格式，策略表 `transcript-sync.ts` 一行可改）。绑定页正文播放器下方幂等插 `- [[…逐字稿.md|📝 转写逐字稿]]`，首页 📂 挂音频+逐字稿两条链接。

## 实现约定与坑（勿回退）

- 讯飞签名：HMAC-**SHA1**，key = APISecret **原始 UTF-8**（勿 base64 解码）；参数按 key 字典序、值 form 编码（空格→`+`）后 `&` 连接；空值不参与签名
- `signatureRandom` 16 位字母数字，上传生成、轮询全程复用；`dateTime` 为 `yyyy-MM-dd'T'HH:mm:ss±HHmm`（偏移无冒号）
- `language` 只能 `autodialect` / `autominor`，写 `autodetect` / `zh_cn` 会返回 `100020`
- 音频格式实测：**webm/opus 可直传**（服务端按内容识别），含 `ffmpeg -f webm -live 1` 生成的**无 Cues、Duration=N/A** 流式文件
- 录音 mimeType 固定 `audio/webm;codecs=opus`（Electron 实测：`audio/ogg;codecs=opus`、`audio/wav` 不被支持）
- 听记网关加签（移植自 `references/xdf-tingji-skill/src/gateway-sign.js`）：`sign = Base64(HMAC-SHA1(appSecret, md5Hex(参数串) + nonce + timestamp))`；GET 参数串 = query 按 key 排序拼接（不做 URL encode），无 body 的 POST 用 `""`；请求头 = appId/nonce/timestamp/sign + `Authorization: Bearer <token>`。appId=`note_tingji` + appSecret 是**通道级凭证**（非用户个人密钥），允许硬编码进 `src/tingji/types.ts`；用户 Token 只存设置页，**严禁写入仓库/日志**
- 听记日期窗必须按**本地日期**算 `yyyy-MM-dd`：技能包 CLI 用 `toISOString()`（UTC）会漏掉北京时间当天清晨的录音（实测无日期返 0、显式当天返 1），不得照抄；已有反证单测锁定
- 听记转写结构：`data.sentences[]` = `speakerName / context / orderNo / sentenceStartMs / sentenceEndMs`，按 orderNo 排序渲染发言人 Markdown；标题一律取 `title`，禁用 `aiAudioTitle` 顶替；`audioProcessStatus` 非 2 不得拉原文
- HTTP 层统一走可注入的 `HttpAdapter`（默认 `requestUrl`，测试注入 Node fetch）；`requestUrl` **不支持 AbortSignal / 流式响应**；听记二进制下载用 `requestUrl` 的 `arrayBuffer`
- 播放器与链接写入的契约：`splitFrontmatter` 返回的 `frontmatter` **包含首尾 `---` 及尾换行**，拼回时直接 `${frontmatter}${newBody}`
- 播放器行识别兼容 webm / mp3 / m4a（`note-body.ts` 的 `PLAYER_LINE_RE`），写回时保留正文顶部播放器与 📝 逐字稿链接，其余正文整体被整理稿替换（覆盖风险由「面板预览 + 确认」兜底）；喂 LLM 的正文必须先经 `stripLeadingPlayerAndLinks` 剥离播放器行和 📝 链接行
- `stopRecording` 顺序：`createBinary` → **立即建 session 并落库** → 再插播放器/首页链接（后两步失败只提示，不把已保存音频标记成 error）
- 整理 prompt（V13/V14）：页面现有章节为唯一结构权威，无兜底章节；议题编号条目＋加粗标签；精简硬约束＝子点一行 ≤50 字、最多两层、每议题 ≤4 子点，保留白名单/过程黑名单，正反例校准；类型专属规则走 `PromptSpec.systemRules`（meeting 含无关录音过滤、分节口径、不记经过）
- 整理截断：client 读 `finish_reason`，`length` 时 main.ts Notice 提示疑似截断；不擅自设 `max_tokens`（模型上限未知，设错会直接 400）

## 依赖

- 运行时**不依赖** `xdf-base`：绑定靠当前打开文件及其父目录名，不读 base 设置、不读模板
- 模板与建档全部归 base（`src/xdf/templates/**/*.md` → `00.SYSTEM/xdf_base/templates/{build-in,customized}/`），本插件不引用
- frontmatter 键名（date / meeting_number / fiscal_year / section）被 ClassTracker、SQLite 消费，写入时**原样保留**，不新增不改名
- 录音参考 `references/Scuttlebutt/src/recorder.ts`（MIT，不入库）
- 独立 git 仓库，不依赖 base 的构建产物
- **Base 边界待办**：用户要求同一半年度例会目录下同日已有会议就不再新建；当前 Base 的同路径首页检查不等于同日防重复。由 Base 负责，本插件不增加建档逻辑（见 PENDING）。
- **实机验证范围**：用户已确认绑定找回录音、写回播放器去重通过；录音及面板其他完整验收项未在本次确认范围内。
- **取消限制**：本地停止等待不等于撤销讯飞任务。当前使用的官方大模型 API 未公开取消接口，也未说明断连免扣费或取消返额度，不能作此承诺。

## 构建

- esbuild → `dist/`（manifest/styles 一并拷入，三件套齐全）；tsc 仅类型检查
- 编译命令用 wsl 风格路径（工作区约定）
- 发布：推 `v*` tag → `.github/workflows/release.yml` 校验 package.json / manifest.json / tag 三处版本一致 → 自动构建发布，不手搓 Release
