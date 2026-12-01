"""读取厂商车型网页，列出规格册链接及保留列顺序的尺寸行，供 AI 确认年款。"""

import argparse
import json
import re
from html.parser import HTMLParser
from urllib.parse import urljoin, urlparse
from urllib.request import Request, urlopen


SPEC_LINK = re.compile(r"\.pdf(?:[?#]|$)|brochure|leaflet|technical|specification|spec.?sheet|规格|配置表|参数|型录", re.I)
DIMENSION = re.compile(r"wheel\s*base|track width|wheel track|overhang|dimensions?|overall (?:length|width|height)|length|width|height|轴距|轮距|车长|车宽|车高|长[×xX*]宽", re.I)


class SourcePage(HTMLParser):
    """读取公开页面上的真实链接和表格行，保留各列的相对顺序。"""

    def __init__(self):
        """为一个网页初始化解析状态。"""
        super().__init__(convert_charrefs=True)
        self.links, self.rows, self.title = [], [], []
        self.href = None
        self.row = self.cell = None
        self.link_text = []
        self.hidden = 0
        self.in_title = False

    def handle_starttag(self, tag, attrs):
        """跟踪链接和表格边界，跳过脚本、样式和隐藏模板。"""
        if tag in ("script", "style", "template"):
            self.hidden += 1
        if self.hidden:
            return
        if tag == "title":
            self.in_title = True
        elif tag == "a":
            self.href = dict(attrs).get("href")
            self.link_text = []
        elif tag == "tr":
            self.row = []
        elif tag in ("th", "td") and self.row is not None:
            self.cell = []

    def handle_data(self, data):
        """收集可见标签文字，规整空格留给收尾步骤。"""
        if self.hidden:
            return
        if self.in_title:
            self.title.append(data)
        if self.href:
            self.link_text.append(data)
        if self.cell is not None:
            self.cell.append(data)

    def handle_endtag(self, tag):
        """在完整标签结束后保存链接和表格单元格。"""
        if tag in ("script", "style", "template"):
            self.hidden = max(0, self.hidden-1)
            return
        if self.hidden:
            return
        if tag == "title":
            self.in_title = False
        elif tag == "a" and self.href:
            self.links.append((self.href, " ".join(" ".join(self.link_text).split())))
            self.href = None
        elif tag in ("th", "td") and self.cell is not None:
            self.row.append(" ".join(" ".join(self.cell).split()))
            self.cell = None
        elif tag == "tr" and self.row is not None:
            self.rows.append(self.row)
            self.row = None


def collect(url):
    """返回页面实际地址、规格附件和相关尺寸行；PDF 直链保留待提取。"""
    req = Request(url, headers={"User-Agent": "Mozilla/5.0 (compatible; VehicleModel/1.0)"})
    with urlopen(req, timeout=20) as response:
        final = response.geturl()
        if response.headers.get_content_type() == "application/pdf":
            return {"url": final, "kind": "pdf"}
        page = SourcePage()
        raw = response.read()
        if raw.startswith(b"%PDF-"):
            return {"url": final, "kind": "pdf"}
        page.feed(raw.decode(response.headers.get_content_charset() or "utf-8", errors="replace"))
    links = {}
    for href, label in page.links:
        target = urljoin(final, href)
        if urlparse(target).scheme in ("https", "http") and SPEC_LINK.search(target+" "+label):
            links[target] = label or links.get(target, "")
    return {"url": final, "title": " ".join(" ".join(page.title).split()),
            "specLinks": [{"url": target, "label": label} for target, label in links.items()],
            "dimensionRows": [row for row in page.rows if DIMENSION.search(" ".join(row))]}


def main():
    """对每个候选官网页收集线索，单个来源失败时继续读取其余页面。"""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("urls", nargs="+")
    args = parser.parse_args()
    findings = []
    for url in args.urls:
        try:
            findings.append(collect(url))
        except (ValueError, OSError) as error:
            findings.append({"url": url, "error": str(error)})
    print(json.dumps(findings, ensure_ascii=False, indent=2))
    if all("error" in item for item in findings):
        raise SystemExit(1)


if __name__ == "__main__":
    main()
