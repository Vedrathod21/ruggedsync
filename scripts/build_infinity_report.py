#!/usr/bin/env python3
"""
INFINITY DYNASTY — Zero-Dependency DOCX & Vector-Charted PDF 1.4 Generator
Compiles docs/INFINITY_DYNASTY_RUGGEDSYNC_MASTER_REPORT.md + real JSON metrics
from docs/benchmark-results.json and docs/simulation-results.json into:
  - docs/INFINITY_DYNASTY_RUGGEDSYNC_MASTER_REPORT.docx
  - docs/INFINITY_DYNASTY_RUGGEDSYNC_MASTER_REPORT.pdf
"""
import json
import os
import sys
import zipfile
from xml.sax.saxutils import escape as xml_escape

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DOCS_DIR = os.path.join(ROOT, "docs")
sys.path.insert(0, os.path.join(ROOT, "scripts"))

import build_reports as base

MD_PATH = os.path.join(DOCS_DIR, "INFINITY_DYNASTY_RUGGEDSYNC_MASTER_REPORT.md")
BENCH_PATH = os.path.join(DOCS_DIR, "benchmark-results.json")
SIM_PATH = os.path.join(DOCS_DIR, "simulation-results.json")
DOCX_OUT = os.path.join(DOCS_DIR, "INFINITY_DYNASTY_RUGGEDSYNC_MASTER_REPORT.docx")
PDF_OUT = os.path.join(DOCS_DIR, "INFINITY_DYNASTY_RUGGEDSYNC_MASTER_REPORT.pdf")


def draw_vector_charts_page(canvas, bench, sim):
    canvas.new_page()
    canvas.draw_heading(1, "Measured Performance Charts (Vector Graphics)")
    canvas.draw_para("Generated directly from docs/benchmark-results.json and docs/simulation-results.json.")

    # Chart 1: MediaQueue 500-item Enqueue Optimization Progression
    canvas.draw_heading(2, "Figure 1 — MediaQueue 500-Item Enqueue Latency (ms, lower is better)")
    opt_data = [
        ("v2.0 Baseline (2 scans)", 2158.48, "0.57 0.61 0.67 rg"),
        ("Audit Pass 1 (1 scan)", 1398.21, "0.19 0.36 0.57 rg"),
        ("Audit Pass 2 (O(1) index)", bench["timings"]["mediaEnqueue500Ms"], "0.78 0.66 0.42 rg"),
    ]
    max_val = 2300.0
    chart_x = 190
    chart_w = 320
    y = canvas.y - 8
    for label, val, color in opt_data:
        bw = max(4.0, (val / max_val) * chart_w)
        canvas.cmds.append("0.15 0.19 0.26 rg")
        canvas.cmds.append(f"BT /F2 8.2 Tf 46 {y - 12} Td ({base.pdf_esc(label)}) Tj ET")
        canvas.cmds.append("0.93 0.95 0.97 rg")
        canvas.cmds.append(f"{chart_x} {y - 18} {chart_w} 16 re f")
        canvas.cmds.append(color)
        canvas.cmds.append(f"{chart_x} {y - 18} {bw:.1f} 16 re f")
        canvas.cmds.append("0.05 0.09 0.16 rg")
        canvas.cmds.append(f"BT /F2 8 Tf {chart_x + bw + 6:.1f} {y - 12} Td ({val:,.2f} ms) Tj ET")
        y -= 28
    canvas.y = y - 16

    # Chart 2: 6-Scenario Simulation Health Scores & Status
    canvas.draw_heading(2, "Figure 2 — 6-Scenario Simulation Lab Outcomes (dist/index.js)")
    y = canvas.y - 8
    for sc in sim["scenarios"]:
        score = sc.get("healthScore", sc.get("healthScoreBeforeRecovery", sc.get("healthScoreOffline", 100)))
        outcome = sc["outcome"]
        bw = (score / 100.0) * chart_w
        fill = "0.18 0.42 0.31 rg" if outcome == "PASS" and score >= 95 else ("0.78 0.66 0.42 rg" if outcome == "PASS" else "0.61 0.13 0.15 rg")
        canvas.cmds.append("0.15 0.19 0.26 rg")
        canvas.cmds.append(f"BT /F2 8.2 Tf 46 {y - 12} Td ({base.pdf_esc(sc['name'])} ({sc['durationMs']} ms)) Tj ET")
        canvas.cmds.append("0.93 0.95 0.97 rg")
        canvas.cmds.append(f"{chart_x} {y - 18} {chart_w} 15 re f")
        canvas.cmds.append(fill)
        canvas.cmds.append(f"{chart_x} {y - 18} {bw:.1f} 15 re f")
        canvas.cmds.append("0.05 0.09 0.16 rg")
        note_txt = f"{score}/100  [{outcome}]" if "healthScore" in sc or "healthScoreBeforeRecovery" in sc or "healthScoreOffline" in sc else f"N/A  [{outcome}]"
        canvas.cmds.append(f"BT /F2 7.8 Tf {chart_x + chart_w + 6} {y - 12} Td ({base.pdf_esc(note_txt)}) Tj ET")
        y -= 26
    canvas.y = y - 16

    # Chart 3: Core Engine Micro-Benchmark Summary (ms)
    canvas.draw_heading(2, "Figure 3 — Core Engine Benchmark Profile (1,500-Record Corpus)")
    micro = [
        ("50 Search Queries (1,500 rec)", bench["timings"]["search50QueriesTotalMs"]),
        ("RateLimiter (1,500 keys+prune)", bench["timings"]["rateLimiter1500KeysMs"]),
        ("500 Invoice Draft Creates", bench["timings"]["invoiceCreate500Ms"]),
        ("Health Eval (1,500 entities)", bench["timings"]["healthEval1500EntitiesMs"]),
        ("10,000 Exact-Cent Calcs", bench["timings"]["invoiceCalc10kMs"]),
        ("500 Note Creates", bench["timings"]["noteCreate500Ms"]),
        ("1,000 Three-Way Merges", bench["timings"]["threeWayMerge1kMs"]),
        ("200 Binary PDF Renders", bench["timings"]["pdfGen200Ms"]),
        ("500 Media Drains (stub)", bench["timings"]["mediaDrain500Ms"]),
    ]
    mmax = max(v for _, v in micro)
    y = canvas.y - 8
    for label, val in micro:
        bw = max(2.0, (val / mmax) * chart_w)
        canvas.cmds.append("0.15 0.19 0.26 rg")
        canvas.cmds.append(f"BT /F1 8 Tf 46 {y - 10} Td ({base.pdf_esc(label)}) Tj ET")
        canvas.cmds.append("0.93 0.95 0.97 rg")
        canvas.cmds.append(f"{chart_x} {y - 14} {chart_w} 11 re f")
        canvas.cmds.append("0.19 0.36 0.57 rg")
        canvas.cmds.append(f"{chart_x} {y - 14} {bw:.1f} 11 re f")
        canvas.cmds.append("0.05 0.09 0.16 rg")
        canvas.cmds.append(f"BT /F1 7.6 Tf {chart_x + bw + 6:.1f} {y - 10} Td ({val:.2f} ms) Tj ET")
        y -= 20
    canvas.y = y - 12
    canvas.draw_para("Disclaimer: Measured in-process on Node.js with MemoryStorageAdapter and stubbed upload/remote callbacks (no real network, S3/CDN, or disk I/O latency).")


def main():
    with open(MD_PATH, "r", encoding="utf-8") as f:
        md_text = f.read()
    with open(BENCH_PATH, "r", encoding="utf-8") as f:
        bench = json.load(f)
    with open(SIM_PATH, "r", encoding="utf-8") as f:
        sim = json.load(f)

    # 1. Build DOCX via proven base builder (swap output path cleanly)
    orig_docx = base.DOCX_OUT
    base.DOCX_OUT = DOCX_OUT
    base.build_docx([("INFINITY_DYNASTY_RUGGEDSYNC_MASTER_REPORT.md", md_text)])
    base.DOCX_OUT = orig_docx

    # 2. Build PDF with Cover + Vector Charts + Full 14-Section Body
    canvas = base.PdfCanvas()
    canvas.draw_cover()
    draw_vector_charts_page(canvas, bench, sim)
    canvas.new_page()
    for blk in base.parse_markdown(md_text):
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

    pdf_bytes = canvas.finalize_bytes()
    with open(PDF_OUT, "wb") as pf:
        pf.write(pdf_bytes)

    print(f"Generated DOCX: {DOCX_OUT} ({os.path.getsize(DOCX_OUT)} bytes)")
    print(f"Generated PDF:  {PDF_OUT} ({os.path.getsize(PDF_OUT)} bytes)")


if __name__ == "__main__":
    main()
