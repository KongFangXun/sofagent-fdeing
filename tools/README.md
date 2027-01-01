# tools：怎么跑锚点判据

本目录是附加层，正文不依赖它；零依赖，只用 `node`。各入口的自检：`fdeing.mjs --selftest` ·
`check-ontology.mjs --selftest` · `check-events.mjs --selftest`；`corpus-runner.mjs` 直跑。
判据正本在 `AGENTS.md` §3 硬线 8；本件只装判据的两种合法形态、覆盖的句式与命令本身。

## 1. 锚点的两种合法形态

① 在本仓、`git ls-files` 能查到（判据只扫跟踪件，与查锚点同一集合；`../` 前缀按所在目录剥掉后再查）；
② 是可跑命令（形如 `git tag` / `git log`，含空格即按命令放行）。
两条都不满足，降级为人工判读项，不许伪装成机器可核。代价：文档承诺一件读者做不到的事，信任不可逆受损。
命令输出为空即绿；非空时逐条人工判读——正文明写「仓外件 / 人工判读」的算降级到位，其余算违规。

## 2. 判据覆盖的句式

全部引用句式：`以…为准` · `以…逐字相同` · `只看…` · `参照…` · `只在…定义` · `见…` · `…见` · 裸 `` `路径` `` 引用。两段取并集后逐条核 `git ls-files`：

① 句式锚——锚点片段须是定位符形态（首字符 `[A-Za-z0-9_]`，其余只许 `[A-Za-z0-9_./-]`），
命令（含空格）、占位符（含 `<` `>`）、判据自身的正则片段（含 `^` `[` `]` `+` `|`）由此放行；

② 裸引用——只判两种形态：含 `/` 的目录限定路径、以 `.md` 结尾的文档名（其余扩展名多为运行期产物名，
如 `report.json` / `alerts.json` / `preds.jsonl` / `package.json` / `diff.py`，不构成定位承诺）；
`logs/` 前缀放行（运行期日志目录，handbook 明写读者自建、本仓不随附）。
`../` 前缀按所在目录剥掉后再查（`bench/README.md` 的 `../changelog/…` 即本仓 `changelog/…`）。

## 3. 命令

在仓根跑：

```sh
{ git ls-files '*.md' | xargs grep -hoE '(以|只看|参照) `[^`]+` (为准|逐字相同)|只看 `[^`]+`|参照 `[^`]+`|只在 `[^`]+` 定义|见 `[^`]+`|`[^`]+` 见' | grep -oE '`[^`]+`' | grep -E '^`[A-Za-z0-9_][A-Za-z0-9_./-]*`$'
  git ls-files '*.md' | xargs grep -hoE '`[^`]+`' | grep -oE '`([A-Za-z0-9_][A-Za-z0-9_.-]*(/[A-Za-z0-9_][A-Za-z0-9_.-]*)+|[A-Za-z0-9_][A-Za-z0-9_.-]*\.md)`' ; } \
| tr -d '`' | sort -u \
| while read -r t; do
    case "$t" in logs/*) continue ;; esac
    u=$t; while :; do case "$u" in ../*) u=${u#../} ;; *) break ;; esac; done
    git ls-files | grep -qF -- "$u" || printf 'OUT-OF-REPO ANCHOR: %s\n' "$t"
  done
```
