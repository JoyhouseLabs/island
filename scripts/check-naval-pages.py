"""Check the editable reading plan against the supplied Chinese PDF locally."""
import argparse
import json
import re
from pathlib import Path

from pypdf import PdfReader


def destinations(reader, entries):
    for entry in entries:
        if isinstance(entry, list):
            yield from destinations(reader, entry)
        else:
            yield reader.get_destination_page_number(entry) + 1, entry.title.strip()


parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("pdf", type=Path)
args = parser.parse_args()
root = Path(__file__).resolve().parents[1]
sql = (root / "packages/database/migrations/0041_naval_full_guide.sql").read_text()
rows = json.loads(sql.split("$passages$")[1])
book = PdfReader(args.pdf)
if len(book.pages) != 240:
    raise SystemExit("本导读使用 240 页的中文 PDF。请核对版本。")
coverage = [page for row in rows for page in range(row["page"], row["endPage"] + 1)]
if coverage != list(range(1, len(book.pages) + 1)):
    raise SystemExit("阅读范围有空缺、重叠或顺序错误。")
anchors = {(row["page"], row["source"]) for row in rows}
chapter = ""
verified = 0
for page, title in destinations(book, book.outline):
    heading = re.match(r"^(第[一二三四五]章)\s", title)
    if heading:
        chapter = heading.group(1)
    elif page >= 203 or title.startswith("第二部分"):
        chapter = ""
    elif chapter:
        if (page, chapter + " · " + title) not in anchors:
            raise SystemExit(f"目录与阅读单元不一致：{title}，第 {page} 页")
        verified += 1
if verified != 36:
    raise SystemExit(f"已识别 {verified} 个正文小节，需复核 PDF 目录。")
print(f"已对照 PDF 书签核实五章 {verified} 个正文小节，{len(rows)} 段连续覆盖 {len(book.pages)} 页。")
