# 导出契约

五件 md 是人读正本。主仓要按 bot 聚合花费、画 bot 图、读 bot 清单，不能靠正则解析散文——
正则解析是锚点法则的反例：锚点写错一位，读出来的就是另一张表。本章定一份机读出口：
导出物是派生件，不进仓、不改本体；字段只定本章第 2 节列出的那些，多一个不加。

## 1. 出口是什么

导出器 `tools/export.mjs` 读五件 md（三必备 `objects` `actions` `verify` + 二可选 `bots` `graph`），
按 `handbook/schema/tables.json` 定位表，吐一份 JSON。三句话定住它的位置：

| 性质 | 导出物 | 五件 md |
|---|---|---|
| 谁是正本 | 派生件，随时可重算 | 人读正本，改这里 |
| 进不进仓 | 不进，每次现场生成或落仓外 | 进 |
| 改不改本体 | 只读 | 改 |

没有导出物，主仓只能正则解析 md。失败形态：节标题改一个字、表格多一列、单元格多一个空格，
正则就静默读错——不报错，只是数变了。导出器把「读不出来」变成退出码 1，报哪一件哪一行。

## 2. 契约字段

只定这些字段。字段含义逐条写在「字段表」；字段集与字段名跨档不变（见「跨档不变」）。

### 字段表

| 字段 | 类型 | 含义 |
|---|---|---|
| domain | 字符串 | 一套本体一个域；本仓取仓根目录名 |
| contract_version | 字符串 | 恒 `"1"`；只有字段含义变才升，加字段不升 |
| meta.generated_at | 字符串 | ISO 8601；取 `--now`，未给取当前时刻 |
| meta.source_digest | 字符串 | 四件入 digest（`objects` `actions` `verify` 必备 + `bots` 可选，有件才入）；按文件名排序、将各件**内容字节**以 `\0` 拼接后取 sha256（不是先各求 sha256 再拼接）。`graph` 不入 digest |
| objects[] | 数组 | 每元素 `id · name · states[] · actions[]` |
| bots[] | 数组 | 每元素 `bot_id · name · object · actions[] · approver · owner · retired_at` |
| handoffs[] | 数组 | 每元素 `from · to · object · trigger` |
| criteria[] | 数组 | 每元素 `id · ref`；ref 只给 handbook 章号节号，不抄正文。本版恒 `[]`，无源表产出，留位不造数 |

键序固定按上表；数组按源表行序。三组数组的列含义：

| 数组 | 列 | 从哪来 |
|---|---|---|
| objects | id · name | 候选表「候选名称」一列，两处同值 |
| objects | states[] | 状态表里「对象」等于该 id 的「状态」 |
| objects | actions[] | 动作表里「作用对象」按最长候选名前缀匹配到该 id 的「动作」 |
| bots | bot_id · name | bot 表「bot_id」，两处同值；本件无独立名称列 |
| bots | object | bot 表「作用对象」 |
| bots | actions[] | bot 表「动作集合」按 `·` 拆 |
| bots | approver · owner | bot 表「权限面（谁有权批）」「责任人」 |
| bots | retired_at | 本版恒 `null`；源表无退役列，留位不造数 |
| handoffs | from · to | 交接表「bot_id」→「下游」各项；「无」跳过 |
| handoffs | object · trigger | from 的 object；trigger 固定 `handoff` |

交接只从「下游」列出边。「上游」列是下游列的逆矩阵，两列都出边会把同一条边记两次；
按节点出边计，一条链的边数恰好等于下游非「无」项的总数。

### 跨档不变

三档规模见 `11-runtime` 第 1 节：三份 md 全量读、按对象分节加目录、进库。三档下字段集与字段名不变，
只有数组长度变。失败形态：第二档给 `objects[]` 加一个 `section` 字段方便目录读——消费者按第一档写的解析器
不认这个键，静默丢数据。要加字段，加在 `contract_version` 升版里，不在档位里偷加。

### 失败时怎么办

三类失败，导出器一律 rc=1，不出半份，stderr 报哪一件哪一行：

| 失败 | 判法 | 报法 |
|---|---|---|
| 缺件 | 三必备任一不存在（`locateTables` issue=missing-file）；`bots` `graph` 是可选项，缺件不报 | `<件>.md:0 · 缺件` |
| 表头红 | 仅导出要读的五张表（`objects` 候选表 · 状态表，`actions` 动作表，`bots` bot 表 · 交接表）表头≠模板 / 缺节 / 同节重复；其余表（如 `verify` 能力问题清单）表头漂移导出不判 | `<件>.md:<行> · 表头红：缺列 …` |
| 引用悬空 | 交接引用的 bot_id 不在 bot 表 | 由定义期 bots 条目报，导出器不越权判 |

bots 件是可选项：golden 与 init 骨架没有 `bots.md`，导出 `bots: []` `handoffs: []`，不是报错。
引用悬空为什么不在这里判：那是 `check` 的门，导出器重复判一次就有两处正本。

## 3. 怎么跑

三种跑法，一个入口；跑法一 默认 stdout，跑法二 落文件，跑法三 固定时间：

```bash
node tools/export.mjs --root toy/golden                          # stdout
node tools/export.mjs --root toy/golden --out /tmp/ont.json      # 落文件，建父目录
node tools/export.mjs --root toy/golden --now 2026-01-01T00:00:00Z   # 固定 generated_at
```

示例用 `toy/golden`（全绿四件）；`ontology/` 自用实例表头与空表逐字同序——不可删列、不可增列、不可改名；表头不符件 `export` 按契约拒出。

`fdeing.mjs export` 同义：`node tools/fdeing.mjs export --root toy/golden --out /tmp/ont.json`（`--root` 在 `fdeing.mjs` 必填）。
直跑 `tools/export.mjs` 时 `--root` 缺省 `ontology/`；经 `fdeing.mjs export` 时 `--root` 必填（缺省退 2，不猜目录）。
`--state-dir` 本版接受但不落盘，只为与 watch 口径对齐，进仓同样 rc=2。

确定性承诺：`--now` 固定，同一快照导两次逐字节相同。两处会破坏确定性，都已堵死：
`generated_at` 不取 `Date.now` 之外的任何时钟；数组不排序、不去重，严格按源表行序。

## 4. 失败 · 错法 · 越界

每条方法论配一个反例；反例写失败形态，不写态度。

- **失败：把判据正文写进导出物**。`criteria[].ref` 只给章号节号，正文留在 handbook。失败形态：
  导出物里出现一段判据原文，handbook 改了它没改——两处正本，消费者读到旧判据还以为是最新的。
- **失败：放组织树**。导出物按「部门 → 小组 → bot」分层，因为主仓想按组织看。失败形态：
  组织调整一次，导出物结构就变一次，`contract_version` 不升却破消费者；组织树住在主仓，不住在导出物。
- **失败：导出物进仓**。把 `/tmp/ont.json` 提交进仓「方便主仓直接读」。失败形态：
  五件改了、导出物没重算，仓里躺着一份过期的派生件，而且 git 显示它是干净的。
- **错法：为 consumers 偷加字段**。主仓要一个 `cost_center`，直接塞进 `bots[]`。失败形态：
  字段含义没走升版，下一版消费者以为 `cost_center` 是契约的一部分，删不掉。

## 5. 模板映射

| 要做什么 | 去哪里 |
|---|---|
| 跑导出 | `tools/export.mjs`，或 `fdeing.mjs export` 模式 |
| 看字段怎么从表来 | `tools/export.mjs` 的 `buildOntology`；表定位走 `tools/lib/md-tables.mjs` |
| 表头判据 | `handbook/schema/tables.json`，与 `check` 同一份 |
| 自检 | `fdeing.mjs --selftest` 的 export 段首三条：空 bots · 引用完整 · 确定性 |

改契约字段的规矩：字段含义变 → `contract_version` 升；只加字段 → 不升，但要在本章「字段表」登记。
