#!/usr/bin/env python
"""ex_detail.py —— 从 examkit extract 产出的 exam_extract.json 里抽出指定题号的完整文本。

exam_extract.txt 里题干和选项是精简过的；连线题的词表、阅读题的原文和小题
都在 JSON 的 data 字段里。用这个脚本按题号取完整内容。

用法:
    python ex_detail.py "1,2,29,30,31" [--file exam_extract.json] [--out ex_detail.txt]
"""
import argparse, io, json, os, sys

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", errors="replace")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("nos", nargs="?", default="1,2,29,30,31", help="逗号分隔的题号")
    ap.add_argument("--file", default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "exam_extract.json"))
    ap.add_argument("--out", default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "ex_detail.txt"))
    ap.add_argument("--limit", type=int, default=2400, help="每题最多取多少字符")
    a = ap.parse_args()

    want = {int(x) for x in a.nos.split(",") if x.strip().isdigit()}
    data = json.load(open(a.file, encoding="utf-8"))
    out = []
    for q in data:
        if q["no"] in want:
            out.append(f"===== Q{q['no']} [{q['type']}] =====")
            out.append((q.get("data") or "")[: a.limit])
    open(a.out, "w", encoding="utf-8").write("\n".join(out))
    print("chars", len("\n".join(out)))


if __name__ == "__main__":
    main()
