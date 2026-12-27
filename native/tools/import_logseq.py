#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Read-only Logseq -> Tessera (Layer 1 Schema v2) vault converter.
Produces:
  - 1 workspace ("Computer Science")
  - 7 clear documents:
      1. 总目录与考纲  (first fragment "Computer Science 总目录 (Contents)" has Paper 1-4 Sheet tabs!)
      2. Paper 1       (chapter segments in Strip v:2, 1st expanded / rest collapsed)
      3. Paper 2       (chapter segments in Strip v:2, 1st expanded / rest collapsed)
      4. Paper 3       (chapter segments in Strip v:2, 1st expanded / rest collapsed)
      5. Paper 4       (chapter segments in Strip v:2, 1st expanded / rest collapsed)
      6. 未归类概念
      7. 学习日志 (Journals)
Never modifies anything inside the source Logseq directory.
"""
from __future__ import annotations

import hashlib
import json
import re
import shutil
import sys
import urllib.parse
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List, Optional, Tuple

NAMESPACE = uuid.UUID("7f3b5f9a-8d71-4c2e-9a45-617054657373")
NOW_ISO = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")

PROP_RE = re.compile(r"^[ \t]*([a-zA-Z0-9._-]+)::[ \t]*(.*)$")
ANGLE_HEAD_RE = re.compile(r"^<#?\s*([^>#]+?)\s*>((?:\s*#[a-zA-Z0-9_-]+)*)\s*$")
TAG_RE = re.compile(r"#(?:card|car)\b", re.IGNORECASE)
PAREN_ALIAS_RE = re.compile(r"\s*[（(]([^()（）\[\]#|\r\n]{1,36})[）)]\s*$")
WIKI_RE = re.compile(r"\[\[([^\]\n]+)\]\]")
BLOCK_REF_RE = re.compile(r"\(\(([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\)\)")
IMG_RE = re.compile(r"!\[([^\]]*)\]\(([^)\n]+)\)(?:\{[^}\n]*\})?")
TABLE_ROW_RE = re.compile(r"^[ \t]*\|.*\|[ \t]*$")
TABLE_DELIM_RE = re.compile(r"^[ \t]*\|[ \t]*:?-{2,}:?[ \t]*(\|[ \t]*:?-{2,}:?[ \t]*)+\|[ \t]*$")
BULLET_RE = re.compile(r"^([ \t]*)([-*+])[ \t]?(.*)$")

DROP_PROPS = {
    "collapsed",
    "id",
    "card-last-interval",
    "card-repeats",
    "card-ease-factor",
    "card-next-schedule",
    "card-last-reviewed",
    "card-last-score",
    "logseq.order-list-type",
    "heading",
    "background-color",
    "filters",
    "title",
    "alias",
    "tags",
}

OVERVIEW_PAGES = {
    "contents",
    "考纲研究",
    "考纲满足",
    "考前集中背诵",
    "做题的总结",
    "傻逼错误集锦",
    "问题记录",
    "暂定",
}


def det_id(prefix: str, key: str) -> str:
    return f"{prefix}-{uuid.uuid5(NAMESPACE, key)}"


def normalize_page_title(raw_stem: str) -> Tuple[str, List[str]]:
    raw = raw_stem
    decoded = urllib.parse.unquote(raw)
    cleaned = decoded.replace("___", " / ")
    cleaned = cleaned.replace("[[", "").replace("]]", "")
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    cleaned = re.sub(r"\s*/\s*", "/", cleaned)
    if not cleaned:
        cleaned = raw_stem.strip() or "Untitled"

    aliases: List[str] = []
    seen = {cleaned.lower()}

    def add_alias(a: str) -> None:
        a = re.sub(r"\s+", " ", a).strip()
        if len(a) >= 2 and a.lower() not in seen and not any(ch in a for ch in "[]#|\r\n"):
            seen.add(a.lower())
            aliases.append(a)

    if decoded != cleaned:
        raw_no_br = decoded.replace("[[", "").replace("]]", "").strip()
        add_alias(raw_no_br.replace("___", "/"))
        add_alias(decoded.replace("___", "/"))

    m = PAREN_ALIAS_RE.search(cleaned)
    if m:
        inner = m.group(1).strip()
        if 2 <= len(inner) <= 24:
            add_alias(inner)

    return cleaned, aliases


def clean_card_props(raw_text: str) -> Tuple[List[dict], List[str], List[str]]:
    raw_lines = raw_text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    blocks: List[dict] = []
    file_tags: List[str] = []
    file_aliases: List[str] = []
    in_code = False

    def start_block(indent: int, content: str) -> dict:
        b = {
            "indent": indent,
            "lines": [content],
            "props": {},
            "is_card": False,
            "is_sheet_head": False,
            "sheet_name": "",
            "block_id": "",
        }
        blocks.append(b)
        return b

    for line in raw_lines:
        stripped_end = line.rstrip()
        if not in_code and not blocks:
            pm = PROP_RE.match(stripped_end)
            if pm:
                pk, pv = pm.group(1).strip().lower(), pm.group(2).strip()
                if pk == "alias":
                    for a in re.split(r"[,，]", pv):
                        if a.strip():
                            file_aliases.append(a.strip())
                elif pk == "tags":
                    for t in re.split(r"[,，]", pv):
                        if t.strip().lstrip("#"):
                            file_tags.append(t.strip().lstrip("#"))
                continue

        if "```" in stripped_end and stripped_end.count("```") % 2 == 1:
            in_code = not in_code

        if not in_code:
            bm = BULLET_RE.match(stripped_end)
            if bm:
                raw_indent = bm.group(1).replace("\t", "  ")
                indent = len(raw_indent) // 2
                start_block(indent, bm.group(3))
                continue

        if not blocks:
            if stripped_end.strip():
                start_block(0, stripped_end.strip())
            continue

        cur = blocks[-1]
        if not in_code:
            pm = PROP_RE.match(stripped_end)
            if pm:
                pk, pv = pm.group(1).strip().lower(), pm.group(2).strip()
                cur["props"][pk] = pv
                if pk == "id" and pv:
                    cur["block_id"] = pv.lower()
                if pk in DROP_PROPS or pk.startswith("card-") or pk.startswith("logseq."):
                    if pk == "tags":
                        for t in re.split(r"[,，]", pv):
                            if t.strip().lstrip("#"):
                                file_tags.append(t.strip().lstrip("#"))
                    elif pk == "alias":
                        for a in re.split(r"[,，]", pv):
                            if a.strip():
                                file_aliases.append(a.strip())
                    continue
        cur["lines"].append(stripped_end)

    cleaned_blocks: List[dict] = []
    for b in blocks:
        while len(b["lines"]) > 1 and not b["lines"][-1].strip():
            b["lines"].pop()
        first = b["lines"][0].strip()

        if TAG_RE.search(first):
            b["is_card"] = True
        if b["props"].get("card-next-schedule") or b["props"].get("card-last-interval"):
            b["is_card"] = True

        am = ANGLE_HEAD_RE.match(first)
        if am:
            head_name = re.sub(r"\s+", " ", am.group(1)).strip()
            if head_name:
                b["lines"][0] = head_name
                b["is_sheet_head"] = True
                b["sheet_name"] = head_name
        else:
            b["lines"][0] = TAG_RE.sub("", b["lines"][0]).rstrip()

        if all(not x.strip() for x in b["lines"]):
            continue
        cleaned_blocks.append(b)

    return cleaned_blocks, file_tags, file_aliases


def fix_table_lines(lines: List[str], stats: dict) -> List[str]:
    out: List[str] = []
    i = 0
    n = len(lines)
    while i < n:
        if TABLE_ROW_RE.match(lines[i]):
            tbl: List[str] = []
            while i < n and TABLE_ROW_RE.match(lines[i]):
                tbl.append(lines[i].strip())
                i += 1
            if tbl:
                def split_cells(row: str) -> List[str]:
                    s = row.strip()
                    if s.startswith("|"):
                        s = s[1:]
                    if s.endswith("|"):
                        s = s[:-1]
                    return [c.strip() for c in s.split("|")]

                parsed = [split_cells(r) for r in tbl]
                while parsed and all(len(r) > 1 and r[-1] == "" for r in parsed):
                    for r in parsed:
                        r.pop()
                cols = max(len(r) for r in parsed) if parsed else 1
                if cols >= 1:
                    norm_rows = [r + [""] * (cols - len(r)) for r in parsed]
                    if len(norm_rows) >= 2 and TABLE_DELIM_RE.match(tbl[1]):
                        out.extend("| " + " | ".join(r) + " |" for r in norm_rows)
                    elif len(norm_rows) >= 2:
                        stats["tables_fixed"] += 1
                        out.append("| " + " | ".join(norm_rows[0]) + " |")
                        out.append("| " + " | ".join(["---"] * cols) + " |")
                        for r in norm_rows[1:]:
                            out.append("| " + " | ".join(r) + " |")
                    else:
                        out.append("| " + " | ".join(norm_rows[0]) + " |")
            continue
        out.append(lines[i])
        i += 1
    return out


def convert_fences_to_tessera(lines: List[str]) -> List[str]:
    out: List[str] = []
    in_fence = False
    for line in lines:
        m = re.match(r"^([ \t]*)```(.*)$", line)
        if m:
            in_fence = not in_fence
            out.append(f'{m.group(1)}"""')
        else:
            out.append(line)
    if in_fence:
        out.append('"""')
    return out


def parse_contents_for_papers(contents_path: Path) -> Tuple[Dict[str, List[str]], Dict[str, Tuple[str, str]], str, str]:
    """
    Parse pages/contents.md into:
      - paper_chapters: {"Paper 1": ["1.1 Data representation", ...], ...}
      - page_to_placement: {page_key_lower: ("Paper 1", chapter_title)}
      - moc_body: normalized Markdown body with 5 top-level Sheet tabs (Paper 1..4, 考纲与复习)
      - first_sheet: "Paper 1"
    """
    paper_chapters: Dict[str, List[str]] = {
        "Paper 1": [],
        "Paper 2": [],
        "Paper 3": [],
        "Paper 4": [],
    }
    page_to_placement: Dict[str, Tuple[str, str]] = {}
    moc_sheets: Dict[str, List[str]] = {
        "Paper 1": [],
        "Paper 2": [],
        "Paper 3": [],
        "Paper 4": [],
        "考纲与复习": [],
    }

    if not contents_path.exists():
        return paper_chapters, page_to_placement, "", "Paper 1"

    raw_lines = contents_path.read_text(encoding="utf-8", errors="replace").splitlines()
    cur_sheet = "考纲与复习"
    cur_chapter = "总览"

    def normalize_link_target_in_line(text: str) -> str:
        def repl(m: re.Match) -> str:
            raw_t = m.group(1).strip()
            if "|" in raw_t:
                target, label = raw_t.split("|", 1)
                nt, _ = normalize_page_title(target)
                return f"[[{nt}|{label}]]"
            nt, _ = normalize_page_title(raw_t)
            return f"[[{nt}]]"
        return WIKI_RE.sub(repl, text)

    def register_links(line: str, paper_name: str, chapter_name: str) -> None:
        if paper_name not in paper_chapters:
            return
        for wm in WIKI_RE.finditer(line):
            target = wm.group(1).split("|")[0].split("#")[0].strip()
            norm, _ = normalize_page_title(target)
            for k in (target.lower(), norm.lower()):
                if k and k not in page_to_placement:
                    page_to_placement[k] = (paper_name, chapter_name)

    for raw in raw_lines:
        if not raw.strip() or PROP_RE.match(raw):
            continue
        m = BULLET_RE.match(raw)
        if not m:
            continue
        indent = len(m.group(1).replace("\t", "  ")) // 2
        text = m.group(3).strip()
        if not text:
            continue
        # Strip inline Logseq properties/tags noise if any
        if PROP_RE.match(text):
            continue

        if indent == 0:
            plain_label = re.sub(r"\[\[([^\]]+)\]\]", r"\1", text).strip()
            if plain_label.lower().startswith("paper "):
                parts = plain_label.split()
                key = f"Paper {parts[1]}" if len(parts) >= 2 else plain_label
                cur_sheet = key if key in moc_sheets else "考纲与复习"
                cur_chapter = "总览"
                continue
            else:
                cur_sheet = "考纲与复习"
                cur_chapter = plain_label
                moc_sheets[cur_sheet].append(f"  - {normalize_link_target_in_line(text)}")
                continue

        if indent == 1:
            clean_ch = re.sub(r"\[\[([^\]]+)\]\]", r"\1", text).strip()
            clean_ch = re.sub(r"\s+", " ", clean_ch)
            if cur_sheet in paper_chapters:
                cur_chapter = clean_ch or "未分节"
                if cur_chapter not in paper_chapters[cur_sheet]:
                    paper_chapters[cur_sheet].append(cur_chapter)
                register_links(text, cur_sheet, cur_chapter)
            moc_sheets[cur_sheet].append(f"  - {normalize_link_target_in_line(text)}")
        else:
            if cur_sheet in paper_chapters:
                register_links(text, cur_sheet, cur_chapter)
            moc_sheets[cur_sheet].append(f"{'  ' * indent}- {normalize_link_target_in_line(text)}")

    # Ensure each paper sheet has at least one child bullet so Tessera Sheet mode picks it up cleanly
    moc_lines: List[str] = []
    sheet_order = ["Paper 1", "Paper 2", "Paper 3", "Paper 4", "考纲与复习"]
    first_sheet = ""
    for sh in sheet_order:
        children = moc_sheets.get(sh, [])
        if not children:
            continue
        if not first_sheet:
            first_sheet = sh
        moc_lines.append(f"- {sh}")
        moc_lines.extend(children)

    return paper_chapters, page_to_placement, "\n".join(moc_lines).strip(), (first_sheet or "Paper 1")


def summarize_line(text: str, max_len: int = 40) -> str:
    s = WIKI_RE.sub(lambda m: m.group(1).split("|")[-1], text)
    s = BLOCK_REF_RE.sub("", s)
    s = re.sub(r"[*_`]", "", s)
    s = re.sub(r"\s+", " ", s).strip()
    if len(s) > max_len:
        s = s[:max_len].rstrip() + "…"
    return s or "引用"


def render_blocks_to_body(
    blocks: List[dict],
    page_title: str,
    block_lookup: Dict[str, Tuple[str, int, str]],
    copy_asset_fn,
    stats: dict,
) -> Tuple[str, List[dict], bool, str]:
    out_lines: List[str] = []
    flashcards: List[dict] = []
    sheet_heads: List[str] = []

    def rewrite_inline(s: str) -> str:
        def img_sub(m: re.Match) -> str:
            alt = m.group(1).strip()
            target = m.group(2).strip().strip("<>")
            rel = copy_asset_fn(target)
            if rel:
                return f"![{alt}](../{rel})"
            return m.group(0)

        s = IMG_RE.sub(img_sub, s)

        def ref_sub(m: re.Match) -> str:
            uid = m.group(1).lower()
            hit = block_lookup.get(uid)
            if hit:
                t_page, t_line, t_summary = hit
                stats["block_refs_resolved"] += 1
                clean_sum = t_summary.replace("|", " ").replace("[", "").replace("]", "")
                return f"[[{t_page}#L{t_line}|{clean_sum}]]"
            stats["block_refs_unresolved"] += 1
            return m.group(0)

        s = BLOCK_REF_RE.sub(ref_sub, s)
        if "<!-- chenxi:block" in s:
            s = s.replace("<!-- chenxi:block", "<!-- chenxi-literal:block")
        return s

    for i, b in enumerate(blocks):
        ind = "  " * b["indent"]
        raw_lines = [rewrite_inline(x) for x in b["lines"]]
        raw_lines = convert_fences_to_tessera(raw_lines)
        raw_lines = fix_table_lines(raw_lines, stats)
        if not raw_lines:
            continue

        has_children = (i + 1 < len(blocks) and blocks[i + 1]["indent"] > b["indent"])
        if b["indent"] == 0 and b["is_sheet_head"] and has_children:
            sheet_heads.append(b["sheet_name"])

        first = raw_lines[0].lstrip()
        if first.startswith("## "):
            first = first[3:]
        out_lines.append(f"{ind}- {first}")
        cont_indent = ind + "  "
        for extra in raw_lines[1:]:
            e = extra.lstrip() if not extra.startswith("  ") else extra.strip()
            out_lines.append(f"{cont_indent}{e}")

        if b["is_card"]:
            back_lines: List[str] = []
            j = i + 1
            while j < len(blocks) and blocks[j]["indent"] > b["indent"]:
                child_text = "\n".join(rewrite_inline(x) for x in blocks[j]["lines"]).strip()
                if child_text:
                    rel_ind = "  " * max(0, blocks[j]["indent"] - b["indent"] - 1)
                    back_lines.append(f"{rel_ind}- {child_text}")
                j += 1
            front_head = raw_lines[0].strip()
            front = f"{page_title} — {front_head}" if front_head and front_head.lower() != page_title.lower() else page_title
            back = "\n".join(back_lines).strip() or "\n".join(raw_lines[1:]).strip()
            if front and back:
                props = b["props"]
                try:
                    reps = int(float(props.get("card-repeats", "0") or 0))
                except ValueError:
                    reps = 0
                try:
                    interval_days = float(props.get("card-last-interval", "0") or 0)
                except ValueError:
                    interval_days = 0.0
                try:
                    ease = float(props.get("card-ease-factor", "2.5") or 2.5)
                except ValueError:
                    ease = 2.5
                due_at = props.get("card-next-schedule") or NOW_ISO
                last_rev = props.get("card-last-reviewed") or None
                flashcards.append({
                    "front": front,
                    "hint": page_title,
                    "back": back,
                    "reps": max(0, reps),
                    "intervalDays": max(0.0, interval_days),
                    "ease": max(1.3, ease),
                    "dueAt": due_at,
                    "lastReviewedAt": last_rev,
                })

    enable_sheets = len(sheet_heads) >= 2
    first_sheet = sheet_heads[0] if enable_sheets else ""
    return "\n".join(out_lines).strip(), flashcards, enable_sheets, first_sheet


def parse_whiteboard_summary(wb_dir: Path) -> str:
    if not wb_dir.exists():
        return ""
    lines = ["- Logseq 白板离线索引（原 .edn 文件保持在只读源目录）"]
    for edn in sorted(wb_dir.glob("*.edn")):
        txt = edn.read_text(encoding="utf-8", errors="replace")
        labels = []
        seen = set()
        for m in re.finditer(r':(?:text|title|page-name)\s+"([^"\n]{2,80})"', txt):
            val = m.group(1).strip()
            if val and val not in seen:
                seen.add(val)
                labels.append(val)
        lines.append(f"  - {edn.stem}")
        for lb in labels[:40]:
            lines.append(f"    - {lb}")
    return "\n".join(lines)


def main() -> int:
    src_root = Path(r"C:\Users\shenc\Desktop\笔记软件\computer science logseq\computer science logseq")
    dst_root = Path(r"C:\Users\shenc\Desktop\笔记软件\Computer Science-Tessera")
    if len(sys.argv) >= 2:
        src_root = Path(sys.argv[1])
    if len(sys.argv) >= 3:
        dst_root = Path(sys.argv[2])

    if not src_root.exists():
        print(f"ERROR: source directory not found: {src_root}", file=sys.stderr)
        return 1

    if dst_root.exists():
        shutil.rmtree(dst_root)
    (dst_root / ".chenxi" / "docs").mkdir(parents=True, exist_ok=True)
    (dst_root / ".chenxi" / "history").mkdir(parents=True, exist_ok=True)
    (dst_root / "documents").mkdir(parents=True, exist_ok=True)
    (dst_root / "concepts").mkdir(parents=True, exist_ok=True)
    (dst_root / "assets").mkdir(parents=True, exist_ok=True)

    stats = {
        "pages_read": 0,
        "journals_read": 0,
        "fragments_created": 0,
        "docs_created": 0,
        "segments_created": 0,
        "assets_copied": 0,
        "assets_missing": 0,
        "block_refs_resolved": 0,
        "block_refs_unresolved": 0,
        "tables_fixed": 0,
        "sheets_enabled": 0,
        "flashcards_imported": 0,
        "warnings": [],
    }

    asset_cache: Dict[str, str] = {}
    src_assets_dir = src_root / "assets"

    def copy_asset(raw_target: str) -> Optional[str]:
        decoded = urllib.parse.unquote(raw_target).replace("\\", "/")
        fname = Path(decoded).name
        if not fname:
            return None
        if fname in asset_cache:
            return asset_cache[fname]
        src_file = src_assets_dir / fname
        if not src_file.exists():
            cand = (src_root / decoded.lstrip("./")).resolve()
            try:
                cand.relative_to(src_root.resolve())
                if cand.is_file():
                    src_file = cand
            except ValueError:
                pass
        if not src_file.is_file():
            stats["assets_missing"] += 1
            return None
        data = src_file.read_bytes()
        digest = hashlib.sha256(data).hexdigest()
        ext = src_file.suffix.lower() or ".png"
        rel = f"assets/{digest}{ext}"
        out_path = dst_root / rel
        if not out_path.exists():
            out_path.write_bytes(data)
            stats["assets_copied"] += 1
        asset_cache[fname] = rel
        return rel

    # 1. Fixed 7-document architecture under 1 workspace ("Computer Science")
    ws_id = det_id("ws", "logseq-ws:Computer Science")
    doc_titles = [
        "总目录与考纲",
        "Paper 1",
        "Paper 2",
        "Paper 3",
        "Paper 4",
        "未归类概念",
        "学习日志 (Journals)",
    ]
    doc_id_by_name = {name: det_id("doc", f"logseq-paper-doc:{name}") for name in doc_titles}

    paper_chapters, page_to_placement, moc_body, moc_first_sheet = parse_contents_for_papers(
        src_root / "pages" / "contents.md"
    )

    # 2. First pass: read all pages & journals, build block-id lookup table
    entries_by_doc: Dict[str, List[dict]] = {name: [] for name in doc_titles}
    block_lookup: Dict[str, Tuple[str, int, str]] = {}

    if moc_body:
        entries_by_doc["总目录与考纲"].append({
            "kind": "text",
            "title": "Computer Science 总目录 (Contents)",
            "aliases": ["contents", "总目录", "MOC"],
            "tags": ["moc", "contents"],
            "blocks": None,
            "raw_body": moc_body,
            "force_sheets": True,
            "first_sheet": moc_first_sheet,
            "chapter": "",
            "created_at": NOW_ISO,
            "updated_at": NOW_ISO,
            "source_key": "page:contents.md",
        })

    pages_dir = src_root / "pages"
    if pages_dir.exists():
        for md in sorted(pages_dir.glob("*.md")):
            raw = md.read_text(encoding="utf-8", errors="replace")
            if "\x00" in raw:
                nul_cnt = raw.count("\x00")
                raw = raw.replace("\x00", "")
                stats["warnings"].append(f"Stripped {nul_cnt} NUL bytes from pages/{md.name}")
            if not raw.strip():
                continue
            stats["pages_read"] += 1
            if md.stem.lower() == "contents" and moc_body:
                # Already emitted as top Sheet MOC fragment in 总目录与考纲
                continue

            title, aliases = normalize_page_title(md.stem)
            blocks, file_tags, file_aliases = clean_card_props(raw)
            for a in file_aliases:
                if a.lower() != title.lower() and a not in aliases:
                    aliases.append(a)

            approx_line = 1
            for b in blocks:
                if b["block_id"]:
                    summary = summarize_line(" ".join(b["lines"]))
                    block_lookup[b["block_id"]] = (title, approx_line, summary)
                approx_line += max(1, len(b["lines"]))

            mtime_iso = datetime.fromtimestamp(md.stat().st_mtime, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")

            placement = page_to_placement.get(title.lower()) or page_to_placement.get(md.stem.lower())
            if placement:
                target_doc, chapter = placement
                kind = "concept"
            elif title in OVERVIEW_PAGES or md.stem in OVERVIEW_PAGES:
                target_doc, chapter = "总目录与考纲", ""
                kind = "text"
            else:
                target_doc, chapter = "未归类概念", ""
                kind = "concept"

            entries_by_doc[target_doc].append({
                "kind": kind,
                "title": title,
                "aliases": aliases,
                "tags": file_tags,
                "blocks": blocks,
                "chapter": chapter,
                "created_at": mtime_iso,
                "updated_at": mtime_iso,
                "source_key": f"page:{md.name}",
            })

    journals_dir = src_root / "journals"
    if journals_dir.exists():
        for md in sorted(journals_dir.glob("*.md"), reverse=True):
            raw = md.read_text(encoding="utf-8", errors="replace")
            if "\x00" in raw:
                nul_cnt = raw.count("\x00")
                raw = raw.replace("\x00", "")
                stats["warnings"].append(f"Stripped {nul_cnt} NUL bytes from journals/{md.name}")
            if not raw.strip():
                continue
            stats["journals_read"] += 1
            m = re.match(r"^(\d{4})_(\d{2})_(\d{2})$", md.stem)
            if m:
                date_str = f"{m.group(1)}-{m.group(2)}-{m.group(3)}"
                ts = f"{date_str}T09:00:00.000Z"
                title = date_str
            else:
                ts = datetime.fromtimestamp(md.stat().st_mtime, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")
                title = md.stem
            blocks, file_tags, _ = clean_card_props(raw)
            approx_line = 1
            for b in blocks:
                if b["block_id"]:
                    summary = summarize_line(" ".join(b["lines"]))
                    block_lookup[b["block_id"]] = (title, approx_line, summary)
                approx_line += max(1, len(b["lines"]))
            entries_by_doc["学习日志 (Journals)"].append({
                "kind": "text",
                "title": title,
                "aliases": [],
                "tags": list(set(file_tags + ["journal"])),
                "blocks": blocks,
                "chapter": "",
                "created_at": ts,
                "updated_at": ts,
                "source_key": f"journal:{md.name}",
            })

    wb_body = parse_whiteboard_summary(src_root / "whiteboards")
    if wb_body:
        entries_by_doc["总目录与考纲"].append({
            "kind": "text",
            "title": "Logseq 白板索引",
            "aliases": ["Whiteboards"],
            "tags": ["whiteboard"],
            "blocks": None,
            "raw_body": wb_body,
            "chapter": "",
            "created_at": NOW_ISO,
            "updated_at": NOW_ISO,
            "source_key": "whiteboards:index",
        })

    # 3. Second pass: emit Markdown, doc JSON (with Strip v:2 segments), manifest, study
    deck_id = det_id("deck", "computer-science-logseq")
    study_decks = {
        deck_id: {
            "id": deck_id,
            "title": "Computer Science (Logseq)",
            "createdAt": NOW_ISO,
            "updatedAt": NOW_ISO,
        }
    }
    study_cards = {}
    manifest_order: List[str] = []

    for doc_name in doc_titles:
        doc_entries = entries_by_doc[doc_name]
        if not doc_entries:
            continue
        doc_id = doc_id_by_name[doc_name]
        manifest_order.append(doc_id)
        stats["docs_created"] += 1

        md_chunks = [f"# {doc_name}"]
        segments = {}
        placements = {}
        ui_sheets = {}
        strip_order = []

        # Order Paper documents by chapter segments; first segment expanded, rest collapsed
        is_paper_doc = doc_name in paper_chapters
        if is_paper_doc:
            chapter_order = list(paper_chapters[doc_name])
            by_ch: Dict[str, List[dict]] = {}
            for e in doc_entries:
                ch = e.get("chapter") or "未分节"
                if ch not in chapter_order:
                    chapter_order.append(ch)
                by_ch.setdefault(ch, []).append(e)
            ordered_groups = [(ch, by_ch[ch]) for ch in chapter_order if by_ch.get(ch)]
        else:
            ordered_groups = [("", doc_entries)]

        global_idx = 0
        for g_idx, (ch_name, ch_entries) in enumerate(ordered_groups):
            seg_id = ""
            if is_paper_doc and ch_name:
                seg_id = det_id("seg", f"{doc_name}::{ch_name}")
                strip_order.append({
                    "t": "seg",
                    "id": seg_id,
                    "title": ch_name,
                    "collapsed": g_idx > 0,  # expand first chapter, collapse remaining for clean density
                    "zone": "concept",
                })
                stats["segments_created"] += 1

            for e in ch_entries:
                sid = det_id("s", e["source_key"])
                pid = det_id("p", e["source_key"])
                title = e["title"].replace("\r", " ").replace("\n", " ").strip()
                if e.get("blocks") is not None:
                    body, cards, enable_sheets, first_sheet = render_blocks_to_body(
                        e["blocks"], title, block_lookup, copy_asset, stats
                    )
                else:
                    body = e.get("raw_body", "")
                    cards = []
                    enable_sheets = bool(e.get("force_sheets"))
                    first_sheet = str(e.get("first_sheet", ""))

                md_block = f"<!-- chenxi:block {sid} {pid} -->\n## {title}"
                if body:
                    md_block += f"\n\n{body}"
                md_chunks.append(md_block)

                seg_meta = {
                    "color": "mint" if e["kind"] == "concept" else "blue",
                    "createdAt": e["created_at"],
                    "kind": e["kind"],
                    "updatedAt": e["updated_at"],
                }
                if e["aliases"]:
                    seg_meta["aliases"] = e["aliases"]
                if e["tags"]:
                    seg_meta["tags"] = e["tags"]
                segments[sid] = seg_meta

                col = global_idx % 3
                row = global_idx // 3
                x_pos = 40 + col * 320
                y_pos = 40 + row * 190
                placements[pid] = {
                    "capture": {"x": x_pos, "y": y_pos},
                    "knowledgeStaged": False,
                    "x": x_pos,
                    "y": y_pos,
                }
                strip_order.append({"t": "card", "id": pid, "seg": seg_id})

                if enable_sheets and first_sheet:
                    ui_sheets[pid] = json.dumps({"on": True, "tab": first_sheet}, ensure_ascii=False, separators=(",", ":"))
                    stats["sheets_enabled"] += 1

                for ci, card in enumerate(cards):
                    cid = det_id("card", f"{e['source_key']}#{ci}")
                    study_cards[cid] = {
                        "id": cid,
                        "deckId": deck_id,
                        "front": card["front"],
                        "hint": card["hint"],
                        "back": card["back"],
                        "reps": card["reps"],
                        "intervalDays": card["intervalDays"],
                        "ease": card["ease"],
                        "lapses": 0,
                        "dueAt": card["dueAt"],
                        "lastReviewedAt": card["lastReviewedAt"],
                        "reviewedToday": False,
                        "createdAt": e["created_at"],
                        "updatedAt": e["updated_at"],
                    }
                    stats["flashcards_imported"] += 1

                stats["fragments_created"] += 1
                global_idx += 1

        (dst_root / "documents" / f"{doc_id}.md").write_bytes(("\n\n".join(md_chunks) + "\n").encode("utf-8"))

        ui_obj = {
            "strip": json.dumps(
                {
                    "v": 2,
                    "order": strip_order,
                    "hold": [],
                    "sort": "manual",
                    "zones": {"concept": False, "note": False},
                },
                ensure_ascii=False,
                separators=(",", ":"),
            )
        }
        if ui_sheets:
            ui_obj["sheets"] = ui_sheets

        doc_json = {
            "docId": doc_id,
            "document": {
                "createdAt": NOW_ISO,
                "frames": [],
                "pdfSource": None,
                "pdfStreamSession": None,
                "updatedAt": NOW_ISO,
                "workspaceId": ws_id,
            },
            "formulaAttachments": {},
            "links": [],
            "placements": placements,
            "schemaVersion": 2,
            "segments": segments,
            "ui": ui_obj,
        }
        (dst_root / ".chenxi" / "docs" / f"{doc_id}.json").write_bytes(
            json.dumps(doc_json, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        )

    manifest = {
        "order": manifest_order,
        "schemaVersion": 2,
        "vaultState": {
            "iniMigrated": True,
            "sheetTemplates": json.dumps(
                [{"name": "general concept", "sheets": ["define", "describe", "component", "pro&con", "explain", "use", "extral"]}],
                ensure_ascii=False,
                separators=(",", ":"),
            ),
        },
        "workspaces": [{"id": ws_id, "name": "Computer Science"}],
    }
    (dst_root / ".chenxi" / "manifest.json").write_bytes(
        json.dumps(manifest, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    )

    study = {
        "schemaVersion": 2,
        "schedules": {},
        "flashcardDecks": study_decks,
        "flashcards": study_cards,
    }
    (dst_root / ".chenxi" / "study.json").write_bytes(
        json.dumps(study, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    )

    (dst_root / ".chenxi" / "native-sample").write_bytes(b"FolioNative-1\n")
    (dst_root / ".chenxi" / ".gitignore").write_bytes(b"local/\n")

    print("=== LOGSEQ PAPER-AGGREGATED CONVERSION REPORT ===")
    print(f"Source (read-only): {src_root}")
    print(f"Output vault:       {dst_root}")
    for name in doc_titles:
        cnt = len(entries_by_doc[name])
        if cnt:
            print(f"  - {name}: {cnt} fragments")
    print(json.dumps(stats, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
