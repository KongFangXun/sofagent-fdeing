#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""bench-v1 评测脚本（零依赖）。Score bench-v1 items against a prediction file.

用法 / usage:
    python3 eval.py --items bench-v1.jsonl --pred preds.jsonl
    python3 eval.py --items bench-v1.jsonl --lint
    python3 eval.py --selftest

preds.jsonl 每行 / one prediction per line: {"id": "...", "answer": "..."}
answer 的写法 / answer format:
    choice  与 candidates 中某项逐字相同
    noul    真写法 true/t/1/yes/y/是/对/正确，假写法 false/f/0/no/n/否/错/错误（大小写不限）
    score   档位数字（1-5），或 levels 中某项的原文

计分 / scoring: choice 与 noul 命中记 1，否则 0；score 命中记 1，相邻档记 0.5，其余 0。
分母是本次已判条数，不是卷内总数。两处不一致如实登记：choice 缺 answer 键记 0 且计入分母
（空答按错处理）；noul 缺 answer（None）才跳过，交了但认不出的按 0 计；score 缺 answer 或 gold 不可判时条目从分母消失——三个原语对「没作答」的处置不同，属既有口径。
"""
import argparse
import json
import re
import sys

LEVEL_RE = re.compile(r'^\s*([1-5])\s*$')  # 只认单数字档位；'10' 不得被读成 1 档


def read_jsonl(path):
    rows = []
    with open(path, encoding='utf-8-sig') as f:
        for line in f:
            if line.strip():
                rows.append(json.loads(line))
    return rows


def clean(v):
    """去首尾空白与零宽字符。零宽不可见，留着只会让答案认不出。"""
    return str(v).replace('\u200b', '').replace('\ufeff', '').strip()


def norm_bool(v):
    """把常见真假写法归一成 True/False；认不出返回 None。"""
    s = clean(v).lower()
    if s in ('true', 't', '1', 'yes', 'y', '是', '对', '正确'):
        return True
    if s in ('false', 'f', '0', 'no', 'n', '否', '错', '错误'):
        return False
    return None


def level_of(v, levels=None):
    """取档位序号（1 起）。先认前缀数字，再按 levels 中的位置认原文（支持纯中文档位）。"""
    m = LEVEL_RE.match(clean(v))
    if m:
        return int(m.group(1))
    s = clean(v)
    for idx, lv in enumerate(levels or [], 1):
        if s == str(lv).strip():
            return idx
    return None


def score_one(item, answer):
    """返回 0.0 / 0.5 / 1.0；不可判返回 None。"""
    prim = item['primitive']
    gold = item['gold']
    if prim == 'choice':
        return 1.0 if clean(answer) == clean(gold) else 0.0
    if prim == 'noul':
        a, g = norm_bool(answer), norm_bool(gold)
        if a is None:
            # 缺预测才跳过；交了但认不出，按答错计——否则认不出的题会从分母里消失，分数反被抬高。
            return None if answer is None else 0.0
        return 1.0 if a == g else 0.0
    if prim == 'score':
        lv = item.get('levels') or []
        a = level_of(answer, lv)
        g = level_of(gold, lv)
        if a is None:
            return None if answer is None else 0.0
        if g is None:
            return None
        d = abs(a - g)
        return 1.0 if d == 0 else (0.5 if d == 1 else 0.0)
    return None


def validate(items, preds):
    # 计分前的形状检查：坏输入给一句话，不抛 traceback。返回错误说明或 None。
    if not all(isinstance(r, dict) for r in items):
        return '题卷每行须是 JSON 对象'
    if not all(isinstance(p, dict) for p in preds):
        return '预测每行须是 JSON 对象'
    for r in items:
        rid = r.get('id')
        if not isinstance(rid, str) or not rid:
            return '题卷 id 须为非空字符串'
        need = ('primitive', 'gold', 'decision_point')
        need += ('candidates',) if r.get('primitive') == 'choice' else ()
        for k in need:
            if k not in r:
                return '题卷 %s 缺字段 %s' % (rid, k)
    ids = [r['id'] for r in items]
    if len(ids) != len(set(ids)):
        return '题卷 id 重复，拒绝计分（先用 --lint 定位）'
    for p in preds:
        if not isinstance(p.get('id'), str):
            return '预测 id 须为字符串'
    return None


def report(items, preds, as_json=False):
    by_id = {it['id']: it for it in items}
    got = {}
    for p in preds:
        it = by_id.get(p.get('id')) if isinstance(p, dict) else None
        if it is None:
            continue
        s = score_one(it, p.get('answer'))
        if s is not None:
            got[it['id']] = (s, it['primitive'], it['decision_point'])
    n = len(got)
    if n == 0:
        print('无可判样本：预测 id 与题卷不匹配，或答案格式不可识别')
        return 2
    total = sum(s for s, _, _ in got.values())
    per_prim, per_dp = {}, {}
    for s, prim, dp in got.values():
        per_prim.setdefault(prim, []).append(s)
        per_dp.setdefault(dp, []).append(s)
    out = {
        'items': len(items),
        'judged': n,
        'score': round(total / n, 4),
        'by_primitive': {k: [len(v), round(sum(v) / len(v), 4)] for k, v in per_prim.items()},
        'by_decision_point': {str(k): [len(v), round(sum(v) / len(v), 4)]
                              for k, v in sorted(per_dp.items())},
    }
    if as_json:
        print(json.dumps(out, ensure_ascii=False, indent=1))
        return 0
    print('score %s（已判 %s/%s，覆盖 %.1f%%）' % (out['score'], n, len(items), 100.0 * n / len(items)))
    if n < len(items):
        print('注意：分母是已判条数，不是卷内总数；与全量基线对比前须交齐 %d 条预测' % len(items))
    print('原语 | 判题数 | 得分')
    for k, (c, v) in sorted(out['by_primitive'].items()):
        print('%s | %d | %s' % (k, c, v))
    miss = [it['id'] for it in items if it['id'] not in got]
    if miss:
        print('未判（缺预测或格式不识别）%d 条：%s' % (len(miss), ', '.join(miss[:8])))
    return 0


def base_item():
    # 计分形状校验用的最小合法题。
    return {'id': 'x', 'primitive': 'noul', 'gold': True, 'decision_point': 1}


def selftest():
    """内置样本自证：三原语各一条对与错。"""
    items = [
        {'id': 'a', 'primitive': 'choice', 'gold': 'X', 'candidates': ['X', 'Y']},
        {'id': 'b', 'primitive': 'noul', 'gold': False},
        {'id': 'c', 'primitive': 'score', 'gold': '3-预警', 'levels': ['1', '2', '3-预警', '4']},
    ]
    cases = [
        ({'id': 'a', 'answer': 'X'}, 1.0),
        ({'id': 'a', 'answer': 'Y'}, 0.0),
        ({'id': 'b', 'answer': 'false'}, 1.0),
        ({'id': 'b', 'answer': '是'}, 0.0),
        ({'id': 'b', 'answer': 'false\u200b'}, 1.0),   # 尾随零宽不得影响识别
        ({'id': 'b', 'answer': '@@@'}, 0.0),           # 交了但认不出按答错，不得从分母消失
        ({'id': 'b', 'answer': None}, None),           # 缺预测才跳过
        ({'id': 'c', 'answer': '3'}, 1.0),
        ({'id': 'c', 'answer': '2'}, 0.5),
        ({'id': 'c', 'answer': '5'}, 0.0),
    ]
    bad = 0
    for pred, want in cases:
        it = next(i for i in items if i['id'] == pred['id'])
        got = score_one(it, pred['answer'])
        if got != want:
            print('FAIL %s %s 期望 %s 实得 %s' % (pred['id'], pred['answer'], want, got))
            bad += 1
    extra = [
        ('level_of 拒绝多位数字', level_of('10', ['1', '2']) is None),
        ('level_of 拒绝数字后带字', level_of('3abc', ['1', '2']) is None),
        ('level_of 认中文档位', level_of('3-预警', ['1', '2', '3-预警']) == 3),
        ('validate 拒绝重复 id', validate([base_item()] * 2, []) is not None),
        ('validate 拒绝非对象行', validate([1], []) is not None),
        ('validate 拒绝坏预测 id', validate([base_item()], [{'id': {'x': 1}}]) is not None),
    ]
    for name, ok in extra:
        if not ok:
            print('FAIL %s' % name)
            bad += 1
    if bad:
        print('selftest 不通过 %d 项' % bad)
        return 1
    # lint 的 14 条逐题规则各一个必违规样本（单改一个字段，其余合规）
    def good(**kw):
        it = {'id': 'x', 'primitive': 'choice', 'decision_point': 1, 'state': 's',
              'question': 'q?', 'candidates': ['A', 'B'], 'gold': 'A',
              'source': 'public-case-adapted', 'source_anchor': '原文实有：某来源——「短句」',
              'attribution': 'a', 'license': {'code': 'MIT', 'quotes': 'respective owners'},
              'provenance': 'p', 'reviewers': [], 'signoff': 'pending-human-review',
              'canary': 'C', 'criteria_ref': 'dp1'}
        it.update(kw)
        return it

    broken = [
        'not-a-dict',
        good(state=None) if False else {k: v for k, v in good().items() if k != 'state'},
        good(primitive='unknown'),
        good(decision_point=99),
        good(candidates=['A']),
        good(candidates=['B', 'C']),
        good(primitive='score', gold='1', levels=None),
        good(source_anchor='没有「原文实有：」前缀'),
        good(source_anchor='原文实有：某来源——「一」「二」「三」'),
        good(source_anchor='原文实有：某来源——「%s」' % ('引' * 130)),
        good(license='MIT'),
        good(signoff=''),
        good(canary=''),
        good(criteria_ref=''),
    ]
    per = [lint([b], quiet=True) for b in broken]
    uncovered = [i for i, c in enumerate(per, 1) if c < 1]
    if uncovered:
        print('selftest lint 未覆盖第 %s 号规则样本' % uncovered)
        return 1
    # 全合规样本必须零命中
    if lint([good()], quiet=True) != 0:
        print('selftest 合规样本被判违规，lint 过严')
        return 1
    print('selftest 通过 %d 项 + lint 必违规 %d 条' % (len(cases) + len(extra), len(broken)))
    return 0


# ---------------------------------------------------------------- 卷面自检

QUOTE_RE = re.compile(r'「([^」]*)」|"([^"]*)"|“([^”]*)”')
CAP_QUOTE, CAP_SEGS = 120, 2
REQUIRED = ('id', 'primitive', 'decision_point', 'state', 'question', 'gold',
            'source', 'source_anchor', 'attribution', 'license', 'provenance',
            'reviewers', 'signoff', 'canary', 'criteria_ref')


def quoted(anchor):
    out = []
    for m in QUOTE_RE.finditer(anchor or ''):
        g = next(x for x in m.groups() if x is not None).strip()
        if g:
            out.append(g.strip('……').strip())   # 省略号是标记，不计入被引字数
    return out


def lint(items, quiet=False):
    """卷面自检：字段齐、引文短、许可结构、签署、canary、判据编号在场。返回问题条数。"""
    bad = []
    seen_ids = {}
    for i, r in enumerate(items, 1):
        if isinstance(r, dict):
            rid = r.get('id')
            if not isinstance(rid, str) or not rid:
                bad.append((i, '-', 'id 须为非空字符串'))
            elif rid in seen_ids:
                bad.append((i, rid, 'id 重复（第 %d 行已有）' % seen_ids[rid]))
            else:
                seen_ids[rid] = i
        if not isinstance(r, dict):
            bad.append((i, '-', '行不是 JSON 对象'))
            continue
        miss = [k for k in REQUIRED if k not in r]
        if miss:
            bad.append((i, r.get('id'), '缺字段 %s' % ','.join(miss)))
        prim = r.get('primitive')
        if prim not in ('choice', 'score', 'noul'):
            bad.append((i, r.get('id'), 'primitive 非法 %r' % prim))
        dp = r.get('decision_point')
        if not isinstance(dp, int) or not 1 <= dp <= 30:
            bad.append((i, r.get('id'), 'decision_point 越界 %r' % dp))
        if prim == 'choice':
            c = r.get('candidates')
            # 类型守卫：candidates 须为非空 list 且元素全为 str。旧写法 `or []` 后直接 len()/in——
            # candidates="AB" 被 len 当 2 放过、gold "A" in "AB" 也真 → 假绿；candidates=123 则 len(int) 裸抛 TypeError 无汇总行。
            if not isinstance(c, list) or not c or not all(isinstance(x, str) and x for x in c):
                bad.append((i, r.get('id'), 'candidates 须为非空字符串列表（got %s）' % type(c).__name__))
            elif len(c) < 2:
                bad.append((i, r.get('id'), 'choice 候选不足 2'))
            elif r.get('gold') not in c:
                bad.append((i, r.get('id'), 'gold 不在候选内'))
        if prim == 'noul' and norm_bool(r.get('gold')) is None:
            bad.append((i, r.get('id'), 'noul 的 gold 不是可识别的真假值'))
        if prim == 'score':
            lv = r.get('levels')
            if not lv:
                bad.append((i, r.get('id'), 'score 缺 levels'))
            elif not isinstance(lv, list) or not all(isinstance(x, str) for x in lv):
                bad.append((i, r.get('id'), 'levels 须为字符串列表（got %s）' % type(lv).__name__))
            elif level_of(r.get('gold'), lv) is None:
                bad.append((i, r.get('id'), 'gold 落不到任何档位'))
        a = r.get('source_anchor')
        # 类型守卫：source_anchor 须为 str。非串（dict/list/int）此前 .startswith 裸抛 AttributeError。
        if not isinstance(a, str):
            bad.append((i, r.get('id'), 'anchor 须为字符串（got %s）' % type(a).__name__))
            a = ''
        if not a.startswith('原文实有：'):
            bad.append((i, r.get('id'), 'anchor 缺「原文实有：」前缀'))
        qs = quoted(a)
        if len(qs) > CAP_SEGS:
            bad.append((i, r.get('id'), '引文 %d 段，超 %d' % (len(qs), CAP_SEGS)))
        tot = sum(len(q) for q in qs)
        if tot > CAP_QUOTE:
            bad.append((i, r.get('id'), '引文合计 %d 字，超 %d' % (tot, CAP_QUOTE)))
        lic = r.get('license')
        if not (isinstance(lic, dict) and lic.get('code') and lic.get('quotes')):
            bad.append((i, r.get('id'), 'license 非结构化或缺 quotes 边界'))
        if not r.get('signoff'):
            bad.append((i, r.get('id'), 'signoff 为空'))
        if not r.get('canary'):
            bad.append((i, r.get('id'), '缺 canary'))
        if not r.get('criteria_ref'):
            bad.append((i, r.get('id'), '缺 criteria_ref（护栏 2 必填）'))
    if not items:
        if not quiet:
            print('扫描面为空')
        return 2
    if not quiet:
        pend = sum(1 for r in items if isinstance(r, dict) and r.get('signoff') == 'pending-human-review')
        print('卷面自检 %d 条，问题 %d 条；signoff 待签 %d 条' % (len(items), len(bad), pend))
        for i, rid, msg in bad[:40]:
            print('bench-v1.jsonl:%d %s %s' % (i, rid, msg))
    return len(bad)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--items')
    ap.add_argument('--pred')
    ap.add_argument('--json', action='store_true')
    ap.add_argument('--selftest', action='store_true')
    ap.add_argument('--lint', action='store_true')
    ap.add_argument('--version', action='version', version='bench-eval 1.0.0')
    a = ap.parse_args()
    if a.selftest:
        return selftest()
    if a.lint:
        if not a.items:
            print('需要 --items')
            return 2
        try:
            rows = read_jsonl(a.items)
        except Exception as e:
            print('读取失败：%s' % e)
            return 2
        n = lint(rows)
        return 1 if n else 0
    if not a.items or not a.pred:
        print('需要 --items 与 --pred；或 --selftest / --lint')
        return 2
    try:
        items = read_jsonl(a.items)
        preds = read_jsonl(a.pred)
    except Exception as e:
        print('读取失败：%s' % e)
        return 2
    if not items:
        print('题卷为空')
        return 2
    msg = validate(items, preds)
    if msg:
        print('输入不合法：%s' % msg)
        return 2
    return report(items, preds, a.json)


if __name__ == '__main__':
    sys.exit(main())
