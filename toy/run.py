#!/usr/bin/env python3
"""toy 一圈的最小执行器：读三件 → 判一单 → 写一条日志。

零 API：判断是写死的规则匹配，不装依赖、不填 key。它证明「脚本能按三件读写 md」，
不证明「模型能依据本体判」。
"""

from __future__ import annotations

import argparse
import re
import sys
from datetime import date, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def table_rows(path: Path) -> list[list[str]]:
    """取 md 表格的数据行；跳过表头分隔行。"""
    rows: list[list[str]] = []
    for line in path.read_text(encoding="utf-8").splitlines():
        s = line.strip()
        if not s.startswith("|") or re.fullmatch(r"\|[\s:|-]+\|", s):
            continue
        rows.append([c.strip() for c in s.strip("|").split("|")])
    return rows


def terminal_states(path: Path) -> set[str]:
    """对象件状态表：询价各行里「能否回退」写「不可回退」的状态即终态。

    终态集合不写死在本文件——求值位唯一落在 `objects.md` 状态表，读者照表加一行
    「不可回退」的终态，守卫就认。可回退的态（可回评估中 / 可重开为评估中）不算终态。
    """
    terminal: set[str] = set()
    for c in table_rows(path):
        if len(c) == 5 and c[0] == "询价" and c[4].startswith("不可回退"):
            terminal.add(c[1])
    return terminal


def load_case(path: Path) -> dict[str, str]:
    """场景卡：两列表格读成 dict。"""
    return {c[0]: c[1] for c in table_rows(path) if len(c) == 2 and c[0] not in ("项", "对象", "#")}


def _fence_flags(lines: list[str]) -> list[bool]:
    """逐行标记是否处于 ``` 或 ~~~ 围栏内（含围栏定界行本身），供标题与表格扫描跳过。"""
    flags: list[bool] = []
    fence_char = ""
    fence_len = 0
    for line in lines:
        if not fence_char:
            m = re.match(r"^ {0,3}(`{3,}|~{3,})", line)
            if m:
                fence_char = m.group(1)[0]
                fence_len = len(m.group(1))
                flags.append(True)
            else:
                flags.append(False)
            continue
        flags.append(True)
        m = re.match(r"^ {0,3}(`+|~+)[ \t]*$", line)
        if m and m.group(1)[0] == fence_char and len(m.group(1)) >= fence_len:
            fence_char = ""
            fence_len = 0
    return flags


def _atx_heading(line: str) -> tuple[int, str] | None:
    """解析 ATX 标题：level、去前置空白与有空白分隔的闭合 # 序列后的标题文字。"""
    m = re.match(r"^ {0,3}(#{1,6})(?:[ \t]+(.*))?$", line)
    if not m:
        return None
    text = re.sub(r"[ \t]+#+[ \t]*$", "", m.group(2) or "").strip()
    return len(m.group(1)), text


def current_state_row(lines: list[str], target: str = "询价") -> int | None:
    """定位第 4 节 `## 4. 状态表` 区间内两列小表（表头精确 | 对象 | 当前状态 |）的目标行下标。

    load_state 与 write_state 共用此严格锚点：非围栏二级标题精确锚定 `4. 状态表`，
    区间止于下一非围栏 level ≤ 2 标题（### 子标题不截断）；跳过围栏与表头分隔行，
    遇非 | 行表结束；对象名精确等于 target 或 target 加空格实例后缀（不匹配「询价单」），命中即停。
    """
    fenced = _fence_flags(lines)
    start: int | None = None
    end: int | None = None
    for i, line in enumerate(lines):
        if fenced[i]:
            continue
        h = _atx_heading(line)
        if h is None:
            continue
        level, text = h
        if start is None:
            if level == 2 and text == "4. 状态表":
                start = i + 1
        elif level <= 2:
            end = i
            break
    if start is None:
        return None
    stop = len(lines) if end is None else end
    in_table = False
    for i in range(start, stop):
        if fenced[i]:
            continue
        s = lines[i].strip()
        if not s.startswith("|"):
            in_table = False
            continue
        if re.fullmatch(r"\|[\s:|-]+\|", s):
            continue
        cells = [c.strip() for c in s.strip("|").split("|")]
        if not in_table:
            if cells == ["对象", "当前状态"]:
                in_table = True
            continue
        if len(cells) == 2 and (cells[0] == target or cells[0].startswith(target + " ")):
            return i
    return None


def load_state(path: Path) -> dict[str, str]:
    """对象件「当前状态」两列小表里的目标行（与 write_state 同一定位）。"""
    lines = path.read_text(encoding="utf-8").splitlines()
    state: dict[str, str] = {}
    for target in ("询价", "排期"):
        idx = current_state_row(lines, target)
        if idx is not None:
            cells = [c.strip() for c in lines[idx].strip().strip("|").split("|")]
            state[target] = cells[1]
    return state


def load_actions(path: Path) -> dict[str, str]:
    """动作表：动作名 → when 文案。缺一条动作就不跑，证明脚本真读了这一件。"""
    return {c[0]: c[2] for c in table_rows(path) if len(c) >= 4 and c[0] in ("拒", "议价", "接")}


def num(text: str) -> float:
    """解析十进制数（允许千分位逗号、小数、负号）；解析失败抛 ValueError，不拿 0 冒充。"""
    m = re.fullmatch(r"[-+]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?", text.strip())
    if not m:
        raise ValueError(f"数值不可解析：{text}")
    return float(m.group().replace(",", ""))


def decide(case: dict[str, str]) -> tuple[str, str, list[str]]:
    """三条规则，与 actions.md 的三条 when 一一对应。"""
    need = num(case.get("需要工时（小时）", "0"))
    cap = num(case.get("未来三周可承诺工时（小时）", "0"))
    price = num(case.get("报价（元）", "0"))
    ceiling = num(case.get("客户预算上限（元）", "0"))
    trace: list[str] = []
    if cap < need:
        trace.append(f"when 拒：可承诺 {cap:g}h 小于需要 {need:g}h，命中")
        return "拒", "已拒", trace
    trace.append(f"when 拒：可承诺 {cap:g}h 不小于需要 {need:g}h，不命中")
    if price > ceiling:
        trace.append(f"when 议价：报价 {price:g} 高于上限 {ceiling:g}，命中")
        return "议价", "议价中", trace
    if need > cap * 0.8:
        trace.append(f"when 议价：需要 {need:g}h 超过可承诺的八成，命中")
        return "议价", "议价中", trace
    trace.append("when 接：工时够且报价不高于预算，命中")
    return "接", "已接", trace


def write_state(path: Path, new_state: str) -> bool:
    """只改「当前状态」两列小表那一格（与 load_state 共用定位）；找不到目标行不写盘并返回 False。"""
    lines = path.read_text(encoding="utf-8").splitlines()
    idx = current_state_row(lines, "询价")
    if idx is None:
        return False
    cells = [c.strip() for c in lines[idx].strip().strip("|").split("|")]
    cells[1] = new_state
    lines[idx] = "| " + " | ".join(cells) + " |"
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return True


def append_log(oid: str, old: str, new: str, basis: str, day: date, at: str) -> Path:
    """按月分片、只追加不改旧行；日期加粗，不用 ## 标题。

    `day` 与 `at` 由调用方给：默认取运行当天当时，`--date` / `--time` 可固定，
    以便照录里的那一行能逐字复现（否则每次跑日期都不同）。
    """
    log = ROOT / "logs" / f"{day:%Y-%m}.md"
    if not log.exists():
        log.write_text(f"# 日志 · {day:%Y-%m}\n\n本文件按时间追加，不改旧行。\n", encoding="utf-8")
    with log.open("a", encoding="utf-8") as fh:
        fh.write(f"\n**{day:%Y-%m-%d}** · {oid} {old} → {new}\n")
        fh.write(f"{at} · 你 · {basis}\n")
    return log


def main() -> int:
    ap = argparse.ArgumentParser(description="toy: 判一单，写一条日志")
    ap.add_argument("--demo", action="store_true", help="兼容旗标：README 示例统一携带；带不带都读取 scenario.md 样本单")
    ap.add_argument("--date", metavar="YYYY-MM-DD", help="把日志日期固定到某天，用于逐字复现")
    ap.add_argument("--time", metavar="HH:MM", help="把日志时刻固定到某刻，用于逐字复现")
    args = ap.parse_args()
    try:
        day = date.fromisoformat(args.date) if args.date else date.today()
    except ValueError:
        print("--date 须为 YYYY-MM-DD")
        return 2
    if args.time and not re.fullmatch(r"\d{2}:\d{2}", args.time):
        print("--time 须为 HH:MM")
        return 2
    if args.time:
        h, m = (int(x) for x in args.time.split(":"))
        if h > 23 or m > 59:  # 25:00 / 10:99 此前照落进日志，R1 解析率被无意义拉低
            print("--time 须为 HH:MM（小时 00-23，分钟 00-59）")
            return 2
    at = args.time or f"{datetime.now():%H:%M}"

    case = load_case(ROOT / "scenario.md")
    objects = ROOT / "objects.md"
    state = load_state(objects)
    terminal = terminal_states(objects)
    acts = load_actions(ROOT / "actions.md")
    missing = {"拒", "议价", "接"} - set(acts)
    if missing:
        print(f"动作表缺动作：{'、'.join(sorted(missing))}——三件没读全，不判")
        return 2

    old = state.get("询价", "")
    print(f"读三件：scenario.md · objects.md · actions.md（动作 {len(acts)} 条）")
    print(f"判一单：{case.get('询价号', 'I-001')}，当前状态 {old}")
    # 终态守卫对所有调用生效（`--demo` 为兼容旗标，不改样本来源与守卫）：旧写法 `and args.demo` 让不带 --demo 的二跑
    # 把 议价中 → 议价中 自迁移写成「真实通过」——旧态=新态时尾部核对恒真，读数与 rc 同时失真。
    # 终态集合读 `objects.md` 状态表「能否回退」列（`terminal_states`），不写死在本文件。
    if old in terminal:
        print(f"已判过：当前 {old}。要再走一圈，把 objects.md「当前状态」那处改回「评估中」")
        print("读数：not-measured（没有新判定，也就没有新证据）")
        return 0

    try:
        action, new, trace = decide(case)
    except ValueError as exc:
        print(f"场景数值解析失败：{exc}（不判，不写状态或日志）")
        return 2
    for line in trace:
        print("  " + line)
    print(f"结论：{action}（{new}）")
    if old == new:
        print(f"读数：FAIL（自迁移 {old} → {new} 不是合法迁移，未写状态也不写日志）")
        return 1
    orig_bytes = objects.read_bytes()
    try:
        if not write_state(objects, new):
            print("写回失败：objects.md 当前状态表未找到「询价」两列行，未写状态也不记迁移日志")
            print("读数：FAIL")
            return 1
        price, ceiling = num(case.get("报价（元）", "0")), num(case.get("客户预算上限（元）", "0"))
        oid = case.get("询价号", "I-001")
        log = append_log(oid, old, new, f"依据 报价 {price:g} · 预算 {ceiling:g}", day, at)
        back = load_state(objects).get("询价", "")
        tail = log.read_text(encoding="utf-8").rstrip().splitlines()[-2]
    except OSError as exc:
        # 日志追加/回读等 I/O 失败：尽力恢复 objects.md 原始字节，不留「状态已变、日志未记」半写；不删日志历史行、不裸栈。
        try:
            objects.write_bytes(orig_bytes)
        except OSError as restore_exc:
            print(f"写回或记日志失败：{exc}；objects.md 原文恢复亦失败：{restore_exc}")
            print("读数：FAIL")
            return 1
        print(f"写回或记日志 I/O 失败：{exc}（已恢复 objects.md 原文）")
        print("读数：FAIL")
        return 1
    print(f"写回：objects.md 当前状态 {old} → {back}")
    print(f"日志：{log.relative_to(ROOT)} 追加一条事件")
    # 写回不一致判红 rc=1（自迁移已在写状态与日志前拦截）
    passed = back == new and tail.endswith(f"→ {new}")
    print("读数：" + ("真实通过" if passed else "部分通过"))
    return 0 if passed else 1


if __name__ == "__main__":
    sys.exit(main())
