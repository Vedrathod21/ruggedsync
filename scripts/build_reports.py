#!/usr/bin/env python3
"""
Zero-dependency compiler generating real OOXML (.docx) and multi-page binary PDF 1.4 (.pdf)
from the five formal RuggedSync v2.0.0 Markdown deliverable reports.
Uses Python standard library only.
"""
import os
import re
import textwrap
import zipfile
from xml.sax.saxutils import escape as xml_escape

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DOCS_DIR = os.path.join(ROOT, "docs")

INPUT_FILES = [
    "01_MASTER_PROJECT_REPORT.md",
    "02_TECHNICAL_DOCUMENTATION.md",
    "03_VISUALIZATION_REPORT.md",
    "04_PROJECT_MANAGEMENT_REPORT.md",
    "05_FINAL_AUDIT_REPORT.md",
]

DOCX_OUT = os.path.join(DOCS_DIR, "RUGGEDSYNC_V2_MASTER_REPORT.docx")
PDF_OUT = os.path.join(DOCS_DIR, "RUGGEDSYNC_V2_MASTER_REPORT.pdf")


# ---------- Markdown Block Parser ----------
def parse_markdown(md_text):
    lines = md_text.splitlines()
    blocks = []
    i = 0
    while i < len(lines):
        line = lines[i]
        stripped = line.strip()

        if not stripped:
            i += 1
            continue

        # Code fence
        if stripped.startswith("```"):
            lang = stripped[3:].strip()
            code_lines = []
            i += 1
            while i < len(lines) and not lines[i].strip().startswith("```"):
                code_lines.append(lines[i])
                i += 1
            i += 1
            blocks.append(("code", lang, code_lines))
            continue

        # Horizontal rule
        if re.match(r"^-{3,}$", stripped):
            blocks.append(("hr",))
            i += 1
            continue

        # Headings
        m = re.match(r"^(#{1,4})\s+(.*)$", stripped)
        if m:
            blocks.append(("heading", len(m.group(1)), m.group(2).strip()))
            i += 1
            continue

        # Table
        if "|" in stripped and i + 1 < len(lines) and re.match(r"^\|?[\s:\-\|]+\|?$", lines[i + 1].strip()):
            def split_row(r):
                r = r.strip()
                if r.startswith("|"):
                    r = r[1:]
                if r.endswith("|"):
                    r = r[:-1]
                return [c.strip() for c in r.split("|")]
            headers = split_row(stripped)
            i += 2
            rows = []
            while i < len(lines) and "|" in lines[i].strip() and lines[i].strip():
                rows.append(split_row(lines[i]))
                i += 1
            blocks.append(("table", headers, rows))
            continue

        # Bullet / numbered list
        if re.match(r"^([-*]|\d+\.|-\s\[[ x]\])\s+", stripped):
            items = []
            while i < len(lines):
                s = lines[i].strip()
                bm = re.match(r"^([-*]|\d+\.)\s+(.*)$", s)
                if not bm:
                    break
                items.append((bm.group(1), bm.group(2)))
                i += 1
            blocks.append(("list", items))
            continue

        # Paragraph
        para = [stripped]
        i += 1
        while i < len(lines):
            nxt = lines[i].strip()
            if (
                not nxt
                or nxt.startswith("#")
                or nxt.startswith("```")
                or re.match(r"^-{3,}$", nxt)
                or re.match(r"^([-*]|\d+\.)\s+", nxt)
                or ("|" in nxt and i + 1 < len(lines) and re.match(r"^\|?[\s:\-\|]+\|?$", lines[i + 1].strip()))
            ):
                break
            para.append(nxt)
            i += 1
        blocks.append(("para", " ".join(para)))
    return blocks


def strip_md_inline(text):
    text = re.sub(r"\*\*(.*?)\*\*", r"\1", text)
    text = re.sub(r"\*(.*?)\*", r"\1", text)
    text = re.sub(r"`([^`]+)`", r"\1", text)
    return text


def tokenize_inline(text):
    """Split text into (segment, style) tuples: style in {'plain', 'bold', 'code'}."""
    pattern = re.compile(r"(\*\*[^*]+\*\*|`[^`]+`)")
    parts = pattern.split(text)
    out = []
    for p in parts:
        if not p:
            continue
        if p.startswith("**") and p.endswith("**") and len(p) > 4:
            out.append((p[2:-2], "bold"))
        elif p.startswith("`") and p.endswith("`") and len(p) > 2:
            out.append((p[1:-1], "code"))
        else:
            out.append((p.replace("*", ""), "plain"))
    return out


# ---------- OOXML (.docx) Builder ----------
def docx_runs(text, base_color="1F2937", base_size=19):
    parts = []
    for seg, style in tokenize_inline(text):
        esc = xml_escape(seg)
        if style == "bold":
            parts.append(
                f'<w:r><w:rPr><w:b/><w:color w:val="{base_color}"/>'
                f'<w:sz w:val="{base_size}"/><w:szCs w:val="{base_size}"/></w:rPr>'
                f'<w:t xml:space="preserve">{esc}</w:t></w:r>'
            )
        elif style == "code":
            parts.append(
                f'<w:r><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/>'
                f'<w:color w:val="0F172A"/><w:shd w:val="clear" w:color="auto" w:fill="EEF2F6"/>'
                f'<w:sz w:val="{max(16, base_size - 2)}"/><w:szCs w:val="{max(16, base_size - 2)}"/></w:rPr>'
                f'<w:t xml:space="preserve">{esc}</w:t></w:r>'
            )
        else:
            parts.append(
                f'<w:r><w:rPr><w:color w:val="{base_color}"/>'
                f'<w:sz w:val="{base_size}"/><w:szCs w:val="{base_size}"/></w:rPr>'
                f'<w:t xml:space="preserve">{esc}</w:t></w:r>'
            )
    return "".join(parts)


def build_docx(all_docs):
    body = []

    # Cover Page
    body.append(
        '<w:p><w:pPr><w:spacing w:before="1400" w:after="160"/>'
        '<w:jc w:val="left"/></w:pPr>'
        '<w:r><w:rPr><w:b/><w:color w:val="C8A96B"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr>'
        '<w:t>CLOUD DYNASTY  ·  CD-UAMMPI&amp;EO MASTER DELIVERABLE SUITE</w:t></w:r></w:p>'
    )
    body.append(
        '<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="18" w:space="8" w:color="C8A96B"/></w:pBdr>'
        '<w:spacing w:after="360"/></w:pPr>'
        '<w:r><w:rPr><w:b/><w:color w:val="080F1D"/><w:sz w:val="60"/><w:szCs w:val="60"/></w:rPr>'
        '<w:t>RUGGEDSYNC FIELD LAYER v2.0.0</w:t></w:r></w:p>'
    )
    body.append(
        '<w:p><w:pPr><w:spacing w:after="400"/></w:pPr>'
        '<w:r><w:rPr><w:color w:val="334155"/><w:sz w:val="26"/><w:szCs w:val="26"/></w:rPr>'
        '<w:t>Consolidated Five-Document Engineering, Architecture, Visualization, Project Management &amp; Independent Audit Report</w:t></w:r></w:p>'
    )
    # Summary Metadata Table on Cover
    cover_rows = [
        ("Release Version", "2.0.0 (Backward-compatible evolution of Vedrathod21/ruggedsync v1.0.0)"),
        ("Date", "2026-12-22"),
        ("Runtime Verified", "Node.js v22.24.0 (linux/x64) · TypeScript 5.6.3 · Express 5.3.0"),
        ("Automated Tests", "41 / 41 Passing (31 Vitest core+API + 10 Node built-in JS)"),
        ("Optimization Measured", "MediaQueue 500-item enqueue: 2,158.5 ms -> 1,398.2 ms (-35.2%)"),
        ("Execution Notice", "Single-agent logical CD-UAMMPI&EO simulation (no separate sub-agents)"),
        ("Included Documents", "1. Master Report · 2. Technical Docs · 3. Visualization · 4. PM Report · 5. Final Audit"),
    ]
    body.append('<w:tbl><w:tblPr><w:tblW w:w="9360" w:type="dxa"/>'
                '<w:tblBorders>'
                '<w:top w:val="single" w:sz="6" w:space="0" w:color="CBD5E1"/>'
                '<w:left w:val="none"/><w:bottom w:val="single" w:sz="6" w:space="0" w:color="CBD5E1"/>'
                '<w:right w:val="none"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="E2E8F0"/>'
                '<w:insideV w:val="none"/></w:tblBorders></w:tblPr>')
    for k, v in cover_rows:
        body.append(
            '<w:tr>'
            '<w:tc><w:tcPr><w:tcW w:w="2760" w:type="dxa"/><w:shd w:val="clear" w:color="auto" w:fill="F1F5F9"/>'
            '<w:tcMar><w:top w:w="100" w:type="dxa"/><w:bottom w:w="100" w:type="dxa"/><w:left w:w="140" w:type="dxa"/><w:right w:w="120" w:type="dxa"/></w:tcMar></w:tcPr>'
            f'<w:p><w:pPr><w:spacing w:after="0"/></w:pPr><w:r><w:rPr><w:b/><w:color w:val="080F1D"/><w:sz w:val="18"/></w:rPr><w:t>{xml_escape(k)}</w:t></w:r></w:p></w:tc>'
            '<w:tc><w:tcPr><w:tcW w:w="6600" w:type="dxa"/>'
            '<w:tcMar><w:top w:w="100" w:type="dxa"/><w:bottom w:w="100" w:type="dxa"/><w:left w:w="140" w:type="dxa"/><w:right w:w="120" w:type="dxa"/></w:tcMar></w:tcPr>'
            f'<w:p><w:pPr><w:spacing w:after="0"/></w:pPr><w:r><w:rPr><w:color w:val="334155"/><w:sz w:val="18"/></w:rPr><w:t>{xml_escape(v)}</w:t></w:r></w:p></w:tc>'
            '</w:tr>'
        )
    body.append('</w:tbl>')

    body.append(
        '<w:p><w:pPr><w:spacing w:before="600"/></w:pPr>'
        '<w:r><w:rPr><w:i/><w:color w:val="64748B"/><w:sz w:val="18"/></w:rPr>'
        '<w:t>Beyond Boundaries. Beyond Time.  —  All measurements reflect verified local execution.</w:t></w:r></w:p>'
    )

    for idx, (_fname, content) in enumerate(all_docs):
        body.append('<w:p><w:r><w:br w:type="page"/></w:r></w:p>')
        blocks = parse_markdown(content)
        for blk in blocks:
            kind = blk[0]
            if kind == "hr":
                body.append(
                    '<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="4" w:space="4" w:color="CBD5E1"/></w:pBdr>'
                    '<w:spacing w:before="80" w:after="120"/></w:pPr></w:p>'
                )
            elif kind == "heading":
                level, text = blk[1], blk[2]
                if level == 1:
                    body.append(
                        '<w:p><w:pPr><w:pStyle w:val="Heading1"/>'
                        '<w:pBdr><w:bottom w:val="single" w:sz="12" w:space="4" w:color="C8A96B"/></w:pBdr>'
                        '<w:spacing w:before="160" w:after="140"/></w:pPr>'
                        f'<w:r><w:rPr><w:b/><w:color w:val="080F1D"/><w:sz w:val="34"/><w:szCs w:val="34"/></w:rPr>'
                        f'<w:t>{xml_escape(strip_md_inline(text))}</w:t></w:r></w:p>'
                    )
                elif level == 2:
                    body.append(
                        '<w:p><w:pPr><w:pStyle w:val="Heading2"/><w:spacing w:before="220" w:after="90"/></w:pPr>'
                        f'<w:r><w:rPr><w:b/><w:color w:val="1E3A5F"/><w:sz w:val="26"/><w:szCs w:val="26"/></w:rPr>'
                        f'<w:t>{xml_escape(strip_md_inline(text))}</w:t></w:r></w:p>'
                    )
                else:
                    body.append(
                        '<w:p><w:pPr><w:pStyle w:val="Heading3"/><w:spacing w:before="140" w:after="60"/></w:pPr>'
                        f'<w:r><w:rPr><w:b/><w:color w:val="334155"/><w:sz w:val="21"/><w:szCs w:val="21"/></w:rPr>'
                        f'<w:t>{xml_escape(strip_md_inline(text))}</w:t></w:r></w:p>'
                    )
            elif kind == "para":
                body.append(
                    '<w:p><w:pPr><w:spacing w:before="30" w:after="100" w:line="260" w:lineRule="auto"/></w:pPr>'
                    f'{docx_runs(blk[1])}</w:p>'
                )
            elif kind == "list":
                for marker, item in blk[1]:
                    bullet = "•" if marker in ("-", "*") else marker
                    body.append(
                        '<w:p><w:pPr><w:ind w:left="360" w:hanging="200"/>'
                        '<w:spacing w:before="20" w:after="55" w:line="240" w:lineRule="auto"/></w:pPr>'
                        f'<w:r><w:rPr><w:b/><w:color w:val="C8A96B"/><w:sz w:val="18"/></w:rPr>'
                        f'<w:t xml:space="preserve">{xml_escape(bullet)}  </w:t></w:r>'
                        f'{docx_runs(item, base_size=18)}</w:p>'
                    )
            elif kind == "code":
                lang, code_lines = blk[1], blk[2]
                label = f"[{lang.upper()}] " if lang else ""
                body.append('<w:tbl><w:tblPr><w:tblW w:w="9360" w:type="dxa"/>'
                            '<w:tblBorders><w:top w:val="single" w:sz="4" w:color="CBD5E1"/>'
                            '<w:left w:val="single" w:sz="18" w:color="315D91"/>'
                            '<w:bottom w:val="single" w:sz="4" w:color="CBD5E1"/>'
                            '<w:right w:val="single" w:sz="4" w:color="CBD5E1"/></w:tblBorders></w:tblPr>'
                            '<w:tr><w:tc><w:tcPr><w:tcW w:w="9360" w:type="dxa"/>'
                            '<w:shd w:val="clear" w:color="auto" w:fill="F8FAFC"/>'
                            '<w:tcMar><w:top w:w="90" w:type="dxa"/><w:bottom w:w="90" w:type="dxa"/>'
                            '<w:left w:w="140" w:type="dxa"/><w:right w:w="120" w:type="dxa"/></w:tcMar></w:tcPr>')
                if label:
                    body.append(
                        f'<w:p><w:pPr><w:spacing w:after="40"/></w:pPr><w:r><w:rPr><w:b/><w:color w:val="315D91"/>'
                        f'<w:sz w:val="14"/></w:rPr><w:t>{xml_escape(label.strip())}</w:t></w:r></w:p>'
                    )
                for cl in code_lines:
                    body.append(
                        '<w:p><w:pPr><w:spacing w:after="0" w:line="200" w:lineRule="auto"/></w:pPr>'
                        '<w:r><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/>'
                        '<w:color w:val="0F172A"/><w:sz w:val="14"/><w:szCs w:val="14"/></w:rPr>'
                        f'<w:t xml:space="preserve">{xml_escape(cl if cl else " ")}</w:t></w:r></w:p>'
                    )
                body.append('</w:tc></w:tr></w:tbl><w:p><w:pPr><w:spacing w:after="80"/></w:pPr></w:p>')
            elif kind == "table":
                headers, rows = blk[1], blk[2]
                ncols = max(1, len(headers))
                col_w = int(9360 / ncols)
                body.append(
                    '<w:tbl><w:tblPr><w:tblW w:w="9360" w:type="dxa"/>'
                    '<w:tblBorders>'
                    '<w:top w:val="single" w:sz="6" w:color="080F1D"/>'
                    '<w:left w:val="single" w:sz="4" w:color="CBD5E1"/>'
                    '<w:bottom w:val="single" w:sz="6" w:color="080F1D"/>'
                    '<w:right w:val="single" w:sz="4" w:color="CBD5E1"/>'
                    '<w:insideH w:val="single" w:sz="4" w:color="E2E8F0"/>'
                    '<w:insideV w:val="single" w:sz="4" w:color="E2E8F0"/>'
                    '</w:tblBorders></w:tblPr>'
                )
                # Header row
                body.append('<w:tr><w:trPr><w:tblHeader/></w:trPr>')
                for h in headers:
                    body.append(
                        f'<w:tc><w:tcPr><w:tcW w:w="{col_w}" w:type="dxa"/>'
                        '<w:shd w:val="clear" w:color="auto" w:fill="080F1D"/>'
                        '<w:tcMar><w:top w:w="70" w:type="dxa"/><w:bottom w:w="70" w:type="dxa"/>'
                        '<w:left w:w="90" w:type="dxa"/><w:right w:w="90" w:type="dxa"/></w:tcMar></w:tcPr>'
                        f'<w:p><w:pPr><w:spacing w:after="0"/></w:pPr>'
                        f'<w:r><w:rPr><w:b/><w:color w:val="F4F3EF"/><w:sz w:val="16"/><w:szCs w:val="16"/></w:rPr>'
                        f'<w:t>{xml_escape(strip_md_inline(h))}</w:t></w:r></w:p></w:tc>'
                    )
                body.append('</w:tr>')
                for r_i, row in enumerate(rows):
                    fill = "FFFFFF" if r_i % 2 == 0 else "F8FAFC"
                    body.append('<w:tr>')
                    for c_i in range(ncols):
                        val = row[c_i] if c_i < len(row) else ""
                        body.append(
                            f'<w:tc><w:tcPr><w:tcW w:w="{col_w}" w:type="dxa"/>'
                            f'<w:shd w:val="clear" w:color="auto" w:fill="{fill}"/>'
                            '<w:tcMar><w:top w:w="60" w:type="dxa"/><w:bottom w:w="60" w:type="dxa"/>'
                            '<w:left w:w="90" w:type="dxa"/><w:right w:w="90" w:type="dxa"/></w:tcMar></w:tcPr>'
                            f'<w:p><w:pPr><w:spacing w:after="0" w:line="210" w:lineRule="auto"/></w:pPr>'
                            f'{docx_runs(val, base_size=15)}</w:p></w:tc>'
                        )
                    body.append('</w:tr>')
                body.append('</w:tbl><w:p><w:pPr><w:spacing w:after="90"/></w:pPr></w:p>')

    document_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        f'<w:body>{"".join(body)}'
        '<w:sectPr>'
        '<w:headerReference w:type="default" r:id="rId2"/>'
        '<w:footerReference w:type="default" r:id="rId3"/>'
        '<w:pgSz w:w="12240" w:h="15840"/>'
        '<w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080" w:header="540" w:footer="540"/>'
        '</w:sectPr></w:body></w:document>'
    )

    content_types = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
        '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
        '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>'
        '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>'
        '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>'
        '</Types>'
    )

    rels_root = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>'
        '</Relationships>'
    )

    doc_rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>'
        '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>'
        '</Relationships>'
    )

    styles_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        '<w:docDefaults><w:rPrDefault><w:rPr>'
        '<w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/>'
        '<w:sz w:val="19"/><w:szCs w:val="19"/></w:rPr></w:rPrDefault></w:docDefaults>'
        '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>'
        '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:pPr><w:keepNext/></w:pPr><w:rPr><w:b/></w:rPr></w:style>'
        '<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:pPr><w:keepNext/></w:pPr><w:rPr><w:b/></w:rPr></w:style>'
        '<w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:pPr><w:keepNext/></w:pPr><w:rPr><w:b/></w:rPr></w:style>'
        '</w:styles>'
    )

    header_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        '<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="4" w:color="CBD5E1"/></w:pBdr><w:jc w:val="right"/></w:pPr>'
        '<w:r><w:rPr><w:color w:val="64748B"/><w:sz w:val="15"/></w:rPr>'
        '<w:t>CLOUD DYNASTY  ·  RUGGEDSYNC FIELD LAYER v2.0.0 MASTER REPORT</w:t></w:r></w:p></w:hdr>'
    )

    footer_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        '<w:p><w:pPr><w:pBdr><w:top w:val="single" w:sz="4" w:color="CBD5E1"/></w:pBdr><w:jc w:val="center"/></w:pPr>'
        '<w:r><w:rPr><w:color w:val="64748B"/><w:sz w:val="15"/></w:rPr><w:t xml:space="preserve">Page </w:t></w:r>'
        '<w:fldSimple w:instr="PAGE"/><w:r><w:rPr><w:color w:val="64748B"/><w:sz w:val="15"/></w:rPr>'
        '<w:t xml:space="preserve"> of </w:t></w:r><w:fldSimple w:instr="NUMPAGES"/></w:p></w:ftr>'
    )

    core_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" '
        'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" '
        'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
        '<dc:title>RUGGEDSYNC FIELD LAYER v2.0.0 — Master Report Suite</dc:title>'
        '<dc:creator>Cloud Dynasty (CD-UAMMPI&amp;EO)</dc:creator>'
        '<dc:subject>Offline-First Reliability Platform Audit &amp; Architecture Documentation</dc:subject>'
        '<dcterms:created xsi:type="dcterms:W3CDTF">2026-12-22T15:25:00Z</dcterms:created>'
        '</cp:coreProperties>'
    )

    with zipfile.ZipFile(DOCX_OUT, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", content_types)
        zf.writestr("_rels/.rels", rels_root)
        zf.writestr("word/_rels/document.xml.rels", doc_rels)
        zf.writestr("word/document.xml", document_xml)
        zf.writestr("word/styles.xml", styles_xml)
        zf.writestr("word/header1.xml", header_xml)
        zf.writestr("word/footer1.xml", footer_xml)
        zf.writestr("docProps/core.xml", core_xml)


# ---------- Binary Multi-Page PDF 1.4 Builder ----------
def pdf_esc(text):
    # Replace non-ASCII punctuation with clean ASCII equivalents
    replacements = {
        "\u2014": "-",
        "\u2013": "-",
        "\u2018": "'",
        "\u2019": "'",
        "\u201c": '"',
        "\u201d": '"',
        "\u00b7": "|",
        "\u2192": "->",
        "\u2022": "*",
        "\u2588": "#",
        "\u258f": "|",
        "\u00d7": "x",
        "\u2265": ">=",
        "\u2264": "<=",
    }
    for k, v in replacements.items():
        text = text.replace(k, v)
    cleaned = "".join(ch if 32 <= ord(ch) <= 126 else " " for ch in text)
    return cleaned.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


class PdfCanvas:
    PAGE_W = 612
    PAGE_H = 792
    MARGIN_X = 46
    TOP_Y = 738
    BOTTOM_Y = 52
    CONTENT_W = PAGE_W - 2 * MARGIN_X

    def __init__(self):
        self.pages = []
        self.cmds = []
        self.y = self.TOP_Y

    def new_page(self, is_cover=False):
        if self.cmds:
            self.pages.append("\n".join(self.cmds))
        self.cmds = []
        self.y = self.TOP_Y
        if not is_cover:
            # Subtle running header
            self.cmds.append("0.39 0.45 0.55 rg")
            self.cmds.append("BT /F1 7.5 Tf 46 762 Td (CLOUD DYNASTY  |  RUGGEDSYNC FIELD LAYER v2.0.0 MASTER REPORT) Tj ET")
            self.cmds.append("0.82 0.85 0.89 RG 0.5 w 46 756 m 566 756 l S")

    def ensure_space(self, needed):
        if self.y - needed < self.BOTTOM_Y:
            self.new_page()

    def draw_cover(self):
        self.new_page(is_cover=True)
        # Midnight Navy hero block
        self.cmds.append("0.03 0.06 0.11 rg 0 510 612 282 re f")
        # Gold accent bar
        self.cmds.append("0.78 0.66 0.42 rg 46 545 140 3 re f")

        self.cmds.append("0.78 0.66 0.42 rg")
        self.cmds.append("BT /F2 9 Tf 46 710 Td (CLOUD DYNASTY  |  CD-UAMMPI&EO DELIVERABLE SUITE) Tj ET")

        self.cmds.append("0.96 0.95 0.94 rg")
        self.cmds.append("BT /F2 28 Tf 46 645 Td (RUGGEDSYNC) Tj ET")
        self.cmds.append("BT /F2 24 Tf 46 612 Td (FIELD LAYER v2.0.0) Tj ET")

        self.cmds.append("0.75 0.80 0.87 rg")
        self.cmds.append("BT /F1 11 Tf 46 572 Td (Offline-to-Online Field Operations Reliability Platform) Tj ET")
        self.cmds.append("BT /F1 9.5 Tf 46 525 Td (Beyond Boundaries. Beyond Time.) Tj ET")

        # Subtitle & meta card below hero
        self.y = 468
        self.cmds.append("0.06 0.09 0.16 rg")
        self.cmds.append(f"BT /F2 12 Tf 46 {self.y} Td (Consolidated Five-Document Engineering & Audit Report) Tj ET")
        self.y -= 26

        meta = [
            ("Release Version", "2.0.0 (Preserving Vedrathod21/ruggedsync v1.0.0 APIs)"),
            ("Date", "2026-12-22"),
            ("Runtime Verified", "Node.js v22.24.0 (linux/x64) | TypeScript 5.6.3 | Express 5.3.0"),
            ("Automated Tests", "41 / 41 PASS (31 Vitest core+API + 10 Node built-in JS)"),
            ("Build & Lint", "tsc (0 errors) | tsc --noEmit (0 errors)"),
            ("Benchmark Delta", "MediaQueue 500-item enqueue: 2,158.5 ms -> 1,398.2 ms (-35.2%)"),
            ("Execution Notice", "Single-agent logical simulation traversing specialist roles sequentially"),
        ]
        for k, v in meta:
            self.cmds.append("0.96 0.97 0.98 rg")
            self.cmds.append(f"46 {self.y - 20} 520 22 re f")
            self.cmds.append("0.88 0.91 0.94 RG 0.5 w")
            self.cmds.append(f"46 {self.y - 20} m 566 {self.y - 20} l S")
            self.cmds.append("0.05 0.09 0.16 rg")
            self.cmds.append(f"BT /F2 8.5 Tf 54 {self.y - 12} Td ({pdf_esc(k)}) Tj ET")
            self.cmds.append("0.20 0.25 0.33 rg")
            self.cmds.append(f"BT /F1 8.5 Tf 180 {self.y - 12} Td ({pdf_esc(v)}) Tj ET")
            self.y -= 23

        self.y -= 24
        self.cmds.append("0.05 0.09 0.16 rg")
        self.cmds.append(f"BT /F2 10 Tf 46 {self.y} Td (Contents Included in This Volume) Tj ET")
        self.y -= 16
        toc = [
            "Document 1  --  Master Project Report (Executive Summary, Org Hierarchy, Risks)",
            "Document 2  --  Technical Documentation (Module Map, Core Algorithms, HTTP API)",
            "Document 3  --  Visualization Report (Mermaid Architecture, State, Benchmark Charts)",
            "Document 4  --  Project Management Report (Milestones, P0-P3 Matrix, Risk Register)",
            "Document 5  --  Final Independent Audit Report (Level A/B/C Audits, QC Status Table)",
        ]
        for line in toc:
            self.cmds.append("0.20 0.25 0.33 rg")
            self.cmds.append(f"BT /F1 9 Tf 56 {self.y} Td ({pdf_esc(line)}) Tj ET")
            self.y -= 15

        self.cmds.append("0.39 0.45 0.55 rg")
        self.cmds.append("BT /F1 8 Tf 46 60 Td (All quantitative metrics reflect verified local executions on this workspace. External integrations are clearly labeled PENDING.) Tj ET")

    def draw_heading(self, level, text):
        clean = strip_md_inline(text)
        if level == 1:
            self.ensure_space(46)
            self.y -= 8
            self.cmds.append("0.03 0.06 0.11 rg")
            self.cmds.append(f"BT /F2 14 Tf 46 {self.y} Td ({pdf_esc(clean[:78])}) Tj ET")
            self.cmds.append("0.78 0.66 0.42 RG 1.5 w")
            self.cmds.append(f"46 {self.y - 6} m 566 {self.y - 6} l S")
            self.y -= 22
        elif level == 2:
            self.ensure_space(32)
            self.y -= 6
            self.cmds.append("0.12 0.23 0.37 rg")
            self.cmds.append(f"BT /F2 11 Tf 46 {self.y} Td ({pdf_esc(clean[:90])}) Tj ET")
            self.y -= 16
        else:
            self.ensure_space(24)
            self.y -= 4
            self.cmds.append("0.20 0.25 0.33 rg")
            self.cmds.append(f"BT /F2 9.5 Tf 46 {self.y} Td ({pdf_esc(clean[:96])}) Tj ET")
            self.y -= 13

    def draw_para(self, text):
        clean = strip_md_inline(text)
        wrapped = textwrap.wrap(clean, width=98) or [""]
        for line in wrapped:
            self.ensure_space(13)
            self.cmds.append("0.15 0.19 0.26 rg")
            self.cmds.append(f"BT /F1 8.8 Tf 46 {self.y} Td ({pdf_esc(line)}) Tj ET")
            self.y -= 12
        self.y -= 4

    def draw_list(self, items):
        for marker, item in items:
            bullet = "*" if marker in ("-", "*") else marker
            clean = strip_md_inline(item)
            wrapped = textwrap.wrap(clean, width=92) or [""]
            for idx, line in enumerate(wrapped):
                self.ensure_space(12)
                if idx == 0:
                    self.cmds.append("0.78 0.66 0.42 rg")
                    self.cmds.append(f"BT /F2 8.5 Tf 52 {self.y} Td ({pdf_esc(bullet)}) Tj ET")
                self.cmds.append("0.15 0.19 0.26 rg")
                self.cmds.append(f"BT /F1 8.5 Tf 66 {self.y} Td ({pdf_esc(line)}) Tj ET")
                self.y -= 11.5
        self.y -= 4

    def draw_code(self, lang, code_lines):
        # Paginate code cleanly in chunks so large Mermaid blocks never overflow
        max_lines_per_box = 42
        if lang:
            self.ensure_space(18)
            self.cmds.append("0.19 0.36 0.57 rg")
            self.cmds.append(f"BT /F2 7 Tf 52 {self.y} Td ([{pdf_esc(lang.upper())}]) Tj ET")
            self.y -= 10
        for cl in code_lines[:180]:
            wrapped = textwrap.wrap(cl, width=102, replace_whitespace=False, drop_whitespace=False) or [""]
            for wl in wrapped:
                self.ensure_space(10)
                self.cmds.append("0.96 0.97 0.98 rg")
                self.cmds.append(f"46 {self.y - 2} 520 9.5 re f")
                self.cmds.append("0.19 0.36 0.57 rg")
                self.cmds.append(f"46 {self.y - 2} 2.2 9.5 re f")
                self.cmds.append("0.06 0.09 0.16 rg")
                self.cmds.append(f"BT /F3 6.8 Tf 53 {self.y} Td ({pdf_esc(wl)}) Tj ET")
                self.y -= 9.2
        self.y -= 6

    def draw_table(self, headers, rows):
        ncols = max(1, len(headers))
        col_w = self.CONTENT_W / ncols
        max_chars = max(10, int(col_w / 4.2))

        def draw_row(cells, is_header=False, shade=False):
            wrapped_cols = [textwrap.wrap(strip_md_inline(c), width=max_chars) or [""] for c in cells]
            max_lines = max(len(wc) for wc in wrapped_cols)
            row_h = max_lines * 9.4 + 6
            self.ensure_space(row_h + 2)
            top = self.y
            if is_header:
                self.cmds.append("0.03 0.06 0.11 rg")
                self.cmds.append(f"46 {top - row_h} {self.CONTENT_W:.1f} {row_h:.1f} re f")
            elif shade:
                self.cmds.append("0.96 0.97 0.98 rg")
                self.cmds.append(f"46 {top - row_h} {self.CONTENT_W:.1f} {row_h:.1f} re f")
            self.cmds.append("0.84 0.87 0.91 RG 0.4 w")
            self.cmds.append(f"46 {top - row_h} {self.CONTENT_W:.1f} {row_h:.1f} re S")
            for c_i in range(ncols):
                x = 46 + c_i * col_w
                if c_i > 0:
                    self.cmds.append(f"{x:.1f} {top} m {x:.1f} {top - row_h} l S")
                lines = wrapped_cols[c_i] if c_i < len(wrapped_cols) else [""]
                font = "/F2" if is_header else "/F1"
                color = "0.96 0.95 0.94 rg" if is_header else "0.12 0.16 0.23 rg"
                self.cmds.append(color)
                for l_i, line in enumerate(lines):
                    ly = top - 10 - l_i * 9.2
                    self.cmds.append(f"BT {font} 7.1 Tf {x + 4:.1f} {ly:.1f} Td ({pdf_esc(line)}) Tj ET")
            self.y -= row_h

        self.ensure_space(34)
        draw_row(headers, is_header=True)
        for idx, row in enumerate(rows):
            padded = [row[c] if c < len(row) else "" for c in range(ncols)]
            draw_row(padded, shade=(idx % 2 == 1))
        self.y -= 8

    def finalize_bytes(self):
        if self.cmds:
            self.pages.append("\n".join(self.cmds))
        total_pages = len(self.pages)

        # Add footers with page numbers
        final_pages = []
        for idx, pcontent in enumerate(self.pages, start=1):
            footer = ""
            if idx > 1:
                footer = (
                    "\n0.82 0.85 0.89 RG 0.5 w 46 38 m 566 38 l S"
                    "\n0.39 0.45 0.55 rg"
                    f"\nBT /F1 7.5 Tf 46 26 Td (RuggedSync Field Layer v2.0.0  |  Verified Audit Deliverable) Tj ET"
                    f"\nBT /F1 7.5 Tf 515 26 Td (Page {idx} of {total_pages}) Tj ET"
                )
            final_pages.append(pcontent + footer)

        # Assemble PDF objects
        objects = []
        # 1 Catalog, 2 Pages, 3..5 Fonts
        page_ids = []
        # Reserve IDs: 1=Catalog, 2=Pages, 3=F1(Helvetica), 4=F2(Helvetica-Bold), 5=F3(Courier)
        next_id = 6
        for _ in final_pages:
            page_ids.append((next_id, next_id + 1))
            next_id += 2

        kids_ref = " ".join(f"{pid} 0 R" for pid, _ in page_ids)
        objects.append("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n")
        objects.append(f"2 0 obj\n<< /Type /Pages /Kids [{kids_ref}] /Count {len(final_pages)} >>\nendobj\n")
        objects.append("3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n")
        objects.append("4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n")
        objects.append("5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>\nendobj\n")

        for (pid, cid), stream in zip(page_ids, final_pages):
            stream_bytes = stream.encode("latin-1", "replace")
            objects.append(
                f"{pid} 0 obj\n<< /Type /Page /Parent 2 0 R "
                f"/MediaBox [0 0 {self.PAGE_W} {self.PAGE_H}] "
                "/Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R >> >> "
                f"/Contents {cid} 0 R >>\nendobj\n"
            )
            objects.append(
                f"{cid} 0 obj\n<< /Length {len(stream_bytes)} >>\nstream\n"
                + stream
                + "\nendstream\nendobj\n"
            )

        out = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
        offsets = [0]
        for obj in objects:
            offsets.append(len(out))
            out.extend(obj.encode("latin-1", "replace"))
        xref_pos = len(out)
        out.extend(f"xref\n0 {len(objects) + 1}\n".encode("ascii"))
        out.extend(b"0000000000 65535 f \n")
        for off in offsets[1:]:
            out.extend(f"{off:010d} 00000 n \n".encode("ascii"))
        out.extend(
            f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\n"
            f"startxref\n{xref_pos}\n%%EOF\n".encode("ascii")
        )
        return bytes(out)


def build_pdf(all_docs):
    canvas = PdfCanvas()
    canvas.draw_cover()
    for _fname, content in all_docs:
        canvas.new_page()
        for blk in parse_markdown(content):
            kind = blk[0]
            if kind == "hr":
                canvas.ensure_space(10)
                canvas.cmds.append("0.84 0.87 0.91 RG 0.5 w")
                canvas.cmds.append(f"46 {canvas.y} m 566 {canvas.y} l S")
                canvas.y -= 10
            elif kind == "heading":
                canvas.draw_heading(blk[1], blk[2])
            elif kind == "para":
                canvas.draw_para(blk[1])
            elif kind == "list":
                canvas.draw_list(blk[1])
            elif kind == "code":
                canvas.draw_code(blk[1], blk[2])
            elif kind == "table":
                canvas.draw_table(blk[1], blk[2])
    return canvas.finalize_bytes()


def main():
    all_docs = []
    for fname in INPUT_FILES:
        fpath = os.path.join(DOCS_DIR, fname)
        with open(fpath, "r", encoding="utf-8") as fh:
            all_docs.append((fname, fh.read()))

    build_docx(all_docs)
    pdf_bytes = build_pdf(all_docs)
    with open(PDF_OUT, "wb") as pf:
        pf.write(pdf_bytes)

    print(f"Generated DOCX: {DOCX_OUT} ({os.path.getsize(DOCX_OUT)} bytes)")
    print(f"Generated PDF:  {PDF_OUT} ({os.path.getsize(PDF_OUT)} bytes)")


if __name__ == "__main__":
    main()
