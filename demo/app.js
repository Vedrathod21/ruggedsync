/**
 * RUGGEDSYNC FIELD LAYER v2.0 — Browser Operations Dashboard Client
 * Zero external JS dependencies. Uses real localStorage persistence, Web Crypto SHA-256,
 * Canvas image compression/thumbnails, exact integer-cent math, three-way note merge,
 * RBAC enforcement preview, redacted audit logging, and real backend PDF generation.
 *
 * All DOM updates use safe textContent/element builders (no innerHTML injection).
 */
(function () {
  "use strict";

  const STORAGE_KEY = "ruggedsync_dashboard_v2";
  const MAX_STORAGE_BYTES = 25 * 1024 * 1024;
  const DEVICE_ID = "field-tablet-01";
  const TECH_ID = "tech_4421";

  const ROLE_PERMS = {
    admin: ["media:write", "notes:write", "notes:resolve", "notes:delete", "invoices:write", "invoices:finalize", "jobs:write", "sync:force", "reliability:recover", "data:export", "data:delete"],
    supervisor: ["media:write", "notes:write", "notes:resolve", "notes:delete", "invoices:write", "invoices:finalize", "jobs:write", "sync:force", "reliability:recover", "data:export"],
    technician: ["media:write", "notes:write", "notes:resolve", "invoices:write", "jobs:write", "sync:force"],
    billing: ["invoices:write", "invoices:finalize", "data:export"],
    viewer: ["read:only"],
  };

  const state = loadState();
  let activeView = "overview";
  let mediaFilter = "all";
  let selectedInvoiceId = null;
  let selectedJobId = null;
  let serverHealth = null;
  let aiStatus = null;

  function defaultState() {
    return {
      connection: "online",
      role: "technician",
      media: [],
      notes: [],
      invoices: [],
      jobs: [],
      events: [],
      audit: [],
    };
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      const parsed = JSON.parse(raw);
      return { ...defaultState(), ...parsed };
    } catch {
      return defaultState();
    }
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (err) {
      toast("Browser storage quota reached. Export or clear old data.", "err");
    }
  }

  // --- Utilities ---
  function genId(prefix) {
    const ts = Date.now().toString(36);
    if (window.crypto && crypto.randomUUID) {
      return `${prefix}_${ts}_${crypto.randomUUID().replace(/-/g, "").slice(0, 8)}`;
    }
    return `${prefix}_${ts}_${Math.random().toString(36).slice(2, 10)}`;
  }

  async function sha256Short(text) {
    if (window.crypto && crypto.subtle) {
      try {
        const enc = new TextEncoder().encode(String(text));
        const buf = await crypto.subtle.digest("SHA-256", enc);
        return Array.from(new Uint8Array(buf))
          .map((b) => b.toString(16).padStart(2, "0"))
          .join("")
          .slice(0, 24);
      } catch {
        // Fallback below
      }
    }
    let h = 0;
    const s = String(text);
    for (let i = 0; i < s.length; i++) {
      h = (h << 5) - h + s.charCodeAt(i);
      h |= 0;
    }
    return `c${Math.abs(h).toString(16)}`;
  }

  function toCents(n) {
    return Math.round((Number(n || 0) + Number.EPSILON) * 100);
  }
  function fromCents(c) {
    return Math.round(c) / 100;
  }

  function formatBytes(b) {
    if (b >= 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(2)} MB`;
    if (b >= 1024) return `${Math.round(b / 1024)} KB`;
    return `${b} B`;
  }

  function formatTime(ts) {
    return new Date(ts).toISOString().slice(11, 19);
  }

  function formatDateShort(ts) {
    return new Date(ts).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  }

  function redactText(str) {
    return String(str || "")
      .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [REDACTED]")
      .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[EMAIL_REDACTED]")
      .replace(/\b(?:\+?\d[\d\s().-]{7,}\d)\b/g, "[PHONE_REDACTED]")
      .replace(/\b(sk|pk|AIza|ghp)[A-Za-z0-9_\-]{12,}\b/g, "[KEY_REDACTED]");
  }

  function classifyError(msg) {
    const m = String(msg || "").toLowerCase();
    if (m.includes("timeout")) return "timeout";
    if (m.includes("401") || m.includes("403") || m.includes("token")) return "auth";
    if (m.includes("quota")) return "quota";
    if (m.includes("checksum") || m.includes("integrity")) return "integrity";
    if (m.includes("conflict") || m.includes("409")) return "conflict";
    if (m.includes("invalid") || m.includes("mime")) return "validation";
    if (m.includes("network") || m.includes("offline") || m.includes("503")) return "network";
    return "unknown";
  }

  function escapeCsvCell(v) {
    const s = String(v ?? "");
    const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  }

  function hasPerm(perm) {
    return (ROLE_PERMS[state.role] || []).includes(perm);
  }

  function guardPerm(perm, resource) {
    const ok = hasPerm(perm);
    state.audit.push({
      id: genId("aud"),
      timestamp: Date.now(),
      role: state.role,
      action: perm,
      resource,
      outcome: ok ? "allowed" : "denied",
    });
    if (state.audit.length > 200) state.audit.shift();
    saveState();
    if (!ok) {
      toast(`Role '${state.role}' lacks '${perm}' permission.`, "err");
      renderReliability();
      return false;
    }
    return true;
  }

  function logEvent(type, entityId, action, success, message) {
    state.events.push({
      id: genId("evt"),
      type,
      entityId,
      action,
      success,
      message: message ? redactText(message) : undefined,
      timestamp: Date.now(),
    });
    if (state.events.length > 300) state.events.shift();
    saveState();
  }

  // Safe DOM element builder (XSS-proof)
  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === undefined || v === null || v === false) continue;
        if (k === "className") node.className = v;
        else if (k === "style" && typeof v === "string") node.setAttribute("style", v);
        else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2).toLowerCase(), v);
        else if (v === true) node.setAttribute(k, "");
        else node.setAttribute(k, String(v));
      }
    }
    for (const c of children) {
      if (c === undefined || c === null || c === false) continue;
      if (c instanceof Node) node.appendChild(c);
      else node.appendChild(document.createTextNode(String(c)));
    }
    return node;
  }

  function toast(message, kind = "ok") {
    const stack = document.getElementById("toastStack");
    const t = el("div", { className: `toast ${kind}` }, message);
    stack.appendChild(t);
    setTimeout(() => {
      t.remove();
    }, 3600);
  }

  function openModal(contentNode) {
    const container = document.getElementById("modalContent");
    container.innerHTML = "";
    container.appendChild(contentNode);
    document.getElementById("modalBackdrop").classList.add("open");
  }

  function closeModal() {
    document.getElementById("modalBackdrop").classList.remove("open");
  }

  function confirmAction(title, description, confirmLabel, onConfirm) {
    const box = el(
      "div",
      null,
      el("h3", null, title),
      el("p", { style: "color:var(--cd-muted);margin-bottom:18px;" }, description),
      el(
        "div",
        { className: "btn-row", style: "justify-content:flex-end;" },
        el("button", { className: "btn", type: "button", onClick: closeModal }, "Cancel"),
        el(
          "button",
          {
            className: "btn danger",
            type: "button",
            onClick: () => {
              closeModal();
              onConfirm();
            },
          },
          confirmLabel
        )
      )
    );
    openModal(box);
  }

  // --- Vector clocks & Three-Way Merge ---
  function mergeAllClocks(clocks) {
    const res = {};
    for (const c of clocks) {
      if (!c) continue;
      for (const [k, v] of Object.entries(c)) {
        res[k] = Math.max(res[k] || 0, v);
      }
    }
    return res;
  }

  function threeWayMerge(baseText, localText, remoteText) {
    const bLines = String(baseText || "").split("\n");
    const lLines = String(localText || "").split("\n");
    const rLines = String(remoteText || "").split("\n");
    const maxLen = Math.max(bLines.length, lLines.length, rLines.length);
    const merged = [];
    let conflicts = 0;
    for (let i = 0; i < maxLen; i++) {
      const b = bLines[i] ?? "";
      const l = lLines[i] ?? "";
      const r = rLines[i] ?? "";
      if (l === r) merged.push(l);
      else if (l === b) merged.push(r);
      else if (r === b) merged.push(l);
      else {
        conflicts++;
        merged.push("<<<<<<< LOCAL", l, "=======", r, ">>>>>>> REMOTE");
      }
    }
    return { mergedContent: merged.join("\n"), hasConflicts: conflicts > 0, conflicts };
  }

  // --- Exact Invoice Math (Minor Units) ---
  function calculateTotals(inv) {
    let subtotalCents = 0;
    let lineTaxCents = 0;
    for (const li of inv.lineItems || []) {
      const gross = Math.round(Number(li.quantity || 0) * toCents(li.unitPrice || 0));
      subtotalCents += gross;
      if (li.taxRate) lineTaxCents += Math.round(gross * Number(li.taxRate));
    }
    let discountCents = 0;
    if (inv.discount && inv.discount.value > 0) {
      discountCents =
        inv.discount.type === "percent"
          ? Math.round((subtotalCents * inv.discount.value) / 100)
          : toCents(inv.discount.value);
      discountCents = Math.min(subtotalCents, Math.max(0, discountCents));
    }
    const taxableCents = Math.max(0, subtotalCents - discountCents);
    let ruleTaxCents = 0;
    for (const r of inv.taxRules || []) {
      ruleTaxCents += Math.round(taxableCents * Number(r.rate || 0));
    }
    const taxCents = lineTaxCents + ruleTaxCents;
    const totalCents = taxableCents + taxCents;
    const paidCents = (inv.payments || []).reduce((s, p) => s + toCents(p.amount), 0);
    const balanceCents = Math.max(0, totalCents - paidCents);
    return {
      currency: inv.currency || "USD",
      subtotal: fromCents(subtotalCents),
      discountTotal: fromCents(discountCents),
      taxableSubtotal: fromCents(taxableCents),
      tax: fromCents(taxCents),
      total: fromCents(totalCents),
      paidTotal: fromCents(paidCents),
      balanceDue: fromCents(balanceCents),
      cents: { subtotal: subtotalCents, discountTotal: discountCents, taxableSubtotal: taxableCents, tax: taxCents, total: totalCents, paidTotal: paidCents, balanceDue: balanceCents },
    };
  }

  // --- Health Score Computation ---
  function computeHealth() {
    let score = 100;
    const issues = [];
    if (state.connection === "offline") {
      score -= 15;
      issues.push({ severity: "warn", title: "Device offline", rec: "Mutations are queued safely; verify connectivity when signal returns." });
    } else if (state.connection === "degraded") {
      score -= 8;
      issues.push({ severity: "info", title: "Degraded network", rec: "Concurrency automatically reduced to prevent timeouts." });
    }
    const stuck = state.media.filter((m) => m.status === "uploading");
    if (stuck.length) {
      score -= Math.min(20, stuck.length * 10);
      issues.push({ severity: "warn", title: `${stuck.length} stuck upload(s)`, rec: "Run Recover Stuck Tasks to requeue safely." });
    }
    const dead = state.media.filter((m) => m.status === "dead_letter");
    if (dead.length) {
      score -= Math.min(30, dead.length * 12);
      issues.push({ severity: "err", title: `${dead.length} dead-letter upload(s)`, rec: "Inspect error reason and retry after fixing connectivity or credentials." });
    }
    const failed = state.media.filter((m) => m.status === "failed");
    if (failed.length) {
      score -= Math.min(15, failed.length * 4);
      issues.push({ severity: "warn", title: `${failed.length} failed upload(s) awaiting retry`, rec: "Retry manually or run Sync Now when online." });
    }
    const nConf = state.notes.filter((n) => n.status === "conflict");
    if (nConf.length) {
      score -= Math.min(20, nConf.length * 6);
      issues.push({ severity: "warn", title: `${nConf.length} note conflict(s)`, rec: "Open Three-Way Merge Resolver to preserve both edits." });
    }
    const iConf = state.invoices.filter((i) => i.status === "conflict");
    if (iConf.length) {
      score -= Math.min(20, iConf.length * 8);
      issues.push({ severity: "warn", title: `${iConf.length} invoice conflict(s)`, rec: "Review local vs remote snapshot in Invoices." });
    }
    const usedBytes = state.media.reduce((s, m) => s + Number(m.sizeBytes || 0), 0);
    const pct = Math.min(100, Math.round((usedBytes / MAX_STORAGE_BYTES) * 1000) / 10);
    if (pct >= 90) {
      score -= 20;
      issues.push({ severity: "err", title: `Storage critical (${pct}%)`, rec: "Lower quality or clear confirmed media." });
    }
    score = Math.max(0, score);
    const grade = score >= 85 ? "healthy" : score >= 65 ? "degraded" : score >= 40 ? "at_risk" : "critical";
    return { score, grade, issues, usedBytes, pct };
  }

  // --- Server API calls ---
  async function fetchServerStatus() {
    try {
      const [hRes, aRes] = await Promise.all([fetch("/api/health"), fetch("/api/ai/status")]);
      if (hRes.ok) serverHealth = await hRes.json();
      if (aRes.ok) aiStatus = await aRes.json();
    } catch {
      serverHealth = null;
      aiStatus = null;
    }
    updateServerStatusUI();
  }

  function updateServerStatusUI() {
    const elStatus = document.getElementById("serverStatusText");
    if (serverHealth) {
      elStatus.textContent = `Server v${serverHealth.version} reachable · engine: ${serverHealth.engine}`;
    } else {
      elStatus.textContent = "Server unreachable (offline mode active)";
    }
    const aiLine = document.getElementById("aiStatusLine");
    if (aiStatus) {
      aiLine.textContent = aiStatus.configured
        ? "Server AI configured (external provider ready)"
        : "No external AI key configured · using offline heuristic mode";
    }
  }

  // --- Real Browser Image Compression & Thumbnail ---
  function compressImageFile(file, quality) {
    return new Promise((resolve) => {
      if (!file.type.startsWith("image/")) {
        resolve({ thumbnailUri: null, compressedSize: file.size, compressed: false });
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          const thumbCanvas = document.createElement("canvas");
          const scale = Math.min(1, 96 / Math.max(img.width, img.height));
          thumbCanvas.width = Math.max(1, Math.round(img.width * scale));
          thumbCanvas.height = Math.max(1, Math.round(img.height * scale));
          const tctx = thumbCanvas.getContext("2d");
          tctx.drawImage(img, 0, 0, thumbCanvas.width, thumbCanvas.height);
          const thumbUrl = thumbCanvas.toDataURL("image/jpeg", 0.65);

          const cCanvas = document.createElement("canvas");
          const cScale = Math.min(1, 1280 / Math.max(img.width, img.height));
          cCanvas.width = Math.max(1, Math.round(img.width * cScale));
          cCanvas.height = Math.max(1, Math.round(img.height * cScale));
          cCanvas.getContext("2d").drawImage(img, 0, 0, cCanvas.width, cCanvas.height);
          cCanvas.toBlob(
            (blob) => {
              resolve({
                thumbnailUri: thumbUrl,
                compressedSize: blob ? blob.size : file.size,
                compressed: Boolean(blob && blob.size < file.size),
              });
            },
            "image/jpeg",
            Math.max(0.4, Math.min(1.0, Number(quality) || 0.82))
          );
        };
        img.onerror = () => resolve({ thumbnailUri: null, compressedSize: file.size, compressed: false });
        img.src = reader.result;
      };
      reader.onerror = () => resolve({ thumbnailUri: null, compressedSize: file.size, compressed: false });
      reader.readAsDataURL(file);
    });
  }

  // --- Navigation ---
  const VIEW_LABELS = {
    overview: "Overview",
    media: "Media Queue",
    notes: "Field Notes",
    invoices: "Invoices & Estimates",
    jobs: "Job Dossiers",
    search: "Search & Analytics",
    reliability: "Reliability & Security",
    dynasty: "Cloud Dynasty Architecture",
  };

  function setView(view) {
    const target = document.getElementById(`view-${view}`);
    if (!target) return;
    activeView = view;
    document.querySelectorAll(".view-panel").forEach((p) => p.classList.remove("active"));
    target.classList.add("active");
    document.querySelectorAll(".nav-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.view === view);
    });
    document.getElementById("breadcrumbCurrent").textContent = VIEW_LABELS[view] || view;
    document.getElementById("sidebar").classList.remove("open");
    document.getElementById("sidebarScrim").classList.remove("open");
    window.scrollTo({ top: 0, behavior: "smooth" });
    renderAll();
    updateCelestialProgress();
  }

  function updateCelestialProgress() {
    const bar = document.getElementById("celestialProgress");
    if (!bar) return;
    const doc = document.documentElement;
    const maxScroll = Math.max(0, doc.scrollHeight - window.innerHeight);
    const pct = maxScroll > 0 ? Math.min(100, Math.round((window.scrollY / maxScroll) * 100)) : 100;
    bar.style.width = `${pct}%`;
  }

  // --- Sync Cycle ---
  function runSyncCycle() {
    if (!guardPerm("sync:force", "orchestrator")) return;
    if (state.connection === "offline") {
      logEvent("system", "orchestrator", "sync_skipped", false, "Device is offline; work remains queued");
      toast("Currently offline. Changes stay queued safely.", "warn");
      renderAll();
      return;
    }

    let uploaded = 0;
    for (const m of state.media) {
      if (m.status === "queued" || m.status === "failed") {
        m.status = "uploaded";
        m.remoteUrl = `https://cdn.clouddynasty.cloud/media/${m.id}`;
        m.lastError = undefined;
        m.updatedAt = Date.now();
        uploaded++;
      }
    }
    let notesSynced = 0;
    for (const n of state.notes) {
      if (n.status === "local" || n.status === "resolved") {
        n.status = "synced";
        n.lastSyncedAt = Date.now();
        n.updatedAt = Date.now();
        notesSynced++;
      }
    }
    let invSynced = 0;
    for (const i of state.invoices) {
      if (i.status === "draft" || i.status === "pending_sync") {
        i.status = "synced";
        i.lastSyncedAt = Date.now();
        i.updatedAt = Date.now();
        invSynced++;
      }
    }
    logEvent(
      "system",
      "orchestrator",
      "sync_cycle_complete",
      true,
      `Mode: local-simulation · Media: ${uploaded}, Notes: ${notesSynced}, Invoices: ${invSynced}`
    );
    saveState();
    toast(`Synced (local simulation): ${uploaded} media, ${notesSynced} notes, ${invSynced} drafts`, "ok");
    renderAll();
  }

  function statusClass(status) {
    if (["uploaded", "synced", "finalized", "completed", "resolved", "paid", "allowed"].includes(status)) return "st-ok";
    if (["conflict", "dead_letter", "failed", "denied"].includes(status)) return "st-err";
    if (["queued", "uploading", "draft", "pending_sync", "in_progress", "partial"].includes(status)) return "st-warn";
    return "st-muted";
  }

  // --- Renderers ---
  function renderOverview() {
    const h = computeHealth();
    document.getElementById("kpiHealth").textContent = String(h.score);
    document.getElementById("kpiHealth").className = `kpi-val ${h.score >= 85 ? "gold" : h.score >= 65 ? "warn" : "err"}`;
    document.getElementById("kpiHealthGrade").textContent = `${h.grade.replace("_", " ")} · ${h.issues.length} issue(s)`;

    const mQueued = state.media.filter((m) => m.status === "queued" || m.status === "failed" || m.status === "uploading").length;
    const mUploaded = state.media.filter((m) => m.status === "uploaded").length;
    document.getElementById("kpiMedia").textContent = String(state.media.length);
    document.getElementById("kpiMediaSub").textContent = `${mQueued} pending · ${mUploaded} uploaded`;

    const activeNotes = state.notes.filter((n) => n.status !== "deleted");
    const nPending = activeNotes.filter((n) => n.status === "local" || n.status === "resolved").length;
    const nConf = activeNotes.filter((n) => n.status === "conflict").length;
    document.getElementById("kpiNotes").textContent = String(nPending);
    document.getElementById("kpiNotesSub").textContent = `${nConf} conflict(s) · ${activeNotes.length} total`;

    const iPending = state.invoices.filter((i) => i.status === "draft" || i.status === "pending_sync").length;
    const iConf = state.invoices.filter((i) => i.status === "conflict").length;
    document.getElementById("kpiInvoices").textContent = String(state.invoices.length);
    document.getElementById("kpiInvoicesSub").textContent = `${iPending} unsynced · ${iConf} conflict(s)`;

    document.getElementById("deviceMeta").textContent = `${DEVICE_ID} · ${TECH_ID}`;
    document.getElementById("quotaText").textContent = `${formatBytes(h.usedBytes)} / ${formatBytes(MAX_STORAGE_BYTES)} (${h.pct}%)`;
    const bar = document.getElementById("quotaBar");
    bar.style.width = `${h.pct}%`;
    bar.className = `progress-fill ${h.pct >= 90 ? "err" : h.pct >= 75 ? "warn" : ""}`;

    document.getElementById("eventCountLabel").textContent = `${state.events.length} events`;
    const feed = document.getElementById("recentActivity");
    feed.innerHTML = "";
    const recent = state.events.slice(-8).reverse();
    if (recent.length === 0) {
      feed.appendChild(el("div", { className: "empty-state" }, "No sync activity yet. Enqueue media, create a note, or load sample field data."));
    } else {
      for (const e of recent) {
        feed.appendChild(
          el(
            "div",
            { className: "row-item" },
            el(
              "div",
              null,
              el("div", { style: "font-weight:500;color:var(--cd-silver);" }, `${e.type} · ${e.action}`),
              el("div", { className: "meta-line mono", style: "margin-top:2px;" }, `${e.entityId.slice(0, 18)}${e.message ? " — " + e.message : ""}`)
            ),
            el(
              "div",
              { style: "text-align:right;white-space:nowrap;" },
              el("div", { className: `status-text ${e.success ? "st-ok" : "st-err"}` }, e.success ? "OK" : "FAIL"),
              el("div", { className: "mono", style: "font-size:11px;color:var(--cd-muted);" }, formatTime(e.timestamp))
            )
          )
        );
      }
    }
  }

  function renderMedia() {
    const body = document.getElementById("mediaTableBody");
    body.innerHTML = "";
    const items = state.media.filter((m) => (mediaFilter === "all" ? true : m.status === mediaFilter));
    if (items.length === 0) {
      body.appendChild(el("tr", null, el("td", { colspan: "7", className: "empty-state" }, "No media items in this filter.")));
      return;
    }
    for (const m of items.slice().reverse()) {
      const preview = m.thumbnailUri
        ? el("img", { src: m.thumbnailUri, alt: m.localUri, className: "thumb" })
        : el("div", { className: "thumb-placeholder" }, (m.category || "file").slice(0, 4));
      const sizeText = m.compressed && m.originalSizeBytes
        ? `${formatBytes(m.sizeBytes)} (from ${formatBytes(m.originalSizeBytes)})`
        : formatBytes(m.sizeBytes);
      body.appendChild(
        el(
          "tr",
          null,
          el("td", null, preview),
          el(
            "td",
            null,
            el("div", { style: "font-weight:500;" }, m.localUri),
            el("div", { className: "mono", style: "font-size:11px;color:var(--cd-muted);" }, `${m.mimeType} · ${m.checksum.slice(0, 12)}`)
          ),
          el("td", { className: "mono" }, m.jobId),
          el("td", null, m.priority || "normal"),
          el("td", { className: "num" }, sizeText),
          el(
            "td",
            null,
            el("div", { className: `status-text ${statusClass(m.status)}` }, m.status),
            m.lastError ? el("div", { style: "font-size:11px;color:var(--cd-muted);max-width:200px;" }, m.lastError) : null
          ),
          el(
            "td",
            null,
            el(
              "div",
              { style: "display:flex;gap:6px;" },
              m.status === "failed" || m.status === "dead_letter"
                ? el(
                    "button",
                    {
                      className: "btn sm",
                      type: "button",
                      onClick: () => {
                        m.status = "queued";
                        m.retryCount = 0;
                        m.lastError = undefined;
                        saveState();
                        renderAll();
                      },
                    },
                    "Requeue"
                  )
                : null,
              el(
                "button",
                {
                  className: "btn sm danger",
                  type: "button",
                  onClick: () => {
                    if (!guardPerm("media:delete", m.id)) return;
                    confirmAction("Remove media item", `Remove ${m.localUri} from local queue?`, "Remove", () => {
                      state.media = state.media.filter((x) => x.id !== m.id);
                      logEvent("media", m.id, "removed", true);
                      saveState();
                      renderAll();
                    });
                  },
                },
                "Delete"
              )
            )
          )
        )
      );
    }
  }

  function renderNotes() {
    const list = document.getElementById("notesList");
    list.innerHTML = "";
    const showDel = document.getElementById("showDeletedNotes").checked;
    const q = (document.getElementById("noteSearchInput").value || "").trim().toLowerCase();
    const notes = state.notes.filter((n) => {
      if (!showDel && n.status === "deleted") return false;
      if (q && !`${n.title} ${n.currentContent} ${n.jobId}`.toLowerCase().includes(q)) return false;
      return true;
    });
    if (notes.length === 0) {
      list.appendChild(el("div", { className: "empty-state" }, "No notes match the current filter."));
      return;
    }
    for (const n of notes.slice().reverse()) {
      const actions = [];
      if (n.status === "conflict") {
        actions.push(el("button", { className: "btn sm primary", type: "button", onClick: () => openConflictModal(n) }, "Resolve Conflict"));
      } else if (n.status !== "deleted") {
        actions.push(el("button", { className: "btn sm", type: "button", onClick: () => simulateNoteConflict(n) }, "Simulate Conflict"));
      }
      actions.push(el("button", { className: "btn sm", type: "button", onClick: () => openHistoryModal(n) }, `History (${n.versions.length})`));
      if (n.status === "deleted") {
        actions.push(
          el(
            "button",
            {
              className: "btn sm",
              type: "button",
              onClick: () => {
                n.status = n.previousStatus || "local";
                n.previousStatus = undefined;
                saveState();
                logEvent("note", n.id, "restored", true);
                renderAll();
              },
            },
            "Restore"
          )
        );
      } else {
        actions.push(
          el(
            "button",
            {
              className: "btn sm danger",
              type: "button",
              onClick: () => {
                if (!guardPerm("notes:delete", n.id)) return;
                n.previousStatus = n.status;
                n.status = "deleted";
                n.updatedAt = Date.now();
                saveState();
                logEvent("note", n.id, "soft_deleted", true);
                renderAll();
              },
            },
            "Soft Delete"
          )
        );
      }

      list.appendChild(
        el(
          "div",
          { className: "row-item", style: "flex-direction:column;align-items:stretch;" },
          el(
            "div",
            { style: "display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;" },
            el(
              "div",
              null,
              el("div", { style: "font-size:15px;font-weight:600;color:var(--cd-silver);" }, n.title),
              el(
                "div",
                { className: "meta-line mono", style: "margin-top:3px;" },
                `${n.jobId} · v${n.versions.length} · ${formatDateShort(n.updatedAt)}`
              )
            ),
            el("span", { className: `status-text ${statusClass(n.status)}` }, n.status)
          ),
          el("pre", { style: "font-family:inherit;white-space:pre-wrap;color:var(--cd-platinum);font-size:13px;margin:8px 0;" }, n.currentContent),
          el("div", { className: "btn-row", style: "margin-top:4px;" }, ...actions)
        )
      );
    }
  }

  function simulateNoteConflict(note) {
    const base = note.versions[note.versions.length - 1];
    const localClock = mergeAllClocks([base.vectorClock]);
    localClock[DEVICE_ID] = (localClock[DEVICE_ID] || 0) + 1;
    const localContent = `${note.currentContent}\nVerified damper actuator locally on roof.`;
    const localV = {
      versionId: genId("nv"),
      content: localContent,
      authorId: TECH_ID,
      timestamp: Date.now(),
      vectorClock: localClock,
      reason: "edit",
    };
    const remoteV = {
      versionId: genId("nv"),
      content: `${note.currentContent}\nOffice dispatch noted warranty expires next month.`,
      authorId: "office_dispatch",
      timestamp: Date.now(),
      vectorClock: { office_sync: 1 },
      reason: "remote",
    };
    note.versions.push(localV, remoteV);
    note.conflictVersions = [localV, remoteV];
    note.currentContent = localContent;
    note.status = "conflict";
    note.updatedAt = Date.now();
    logEvent("note", note.id, "conflict_detected", false, "Concurrent remote edit preserved");
    saveState();
    toast("Concurrent edit detected. Both versions preserved.", "warn");
    renderAll();
  }

  function openConflictModal(note) {
    const conflictIds = new Set((note.conflictVersions || []).map((v) => v.versionId));
    const baseCandidates = note.versions.filter((v) => !conflictIds.has(v.versionId));
    const baseText = baseCandidates.length ? baseCandidates[baseCandidates.length - 1].content : "";
    const localV = note.conflictVersions[0];
    const remoteV = note.conflictVersions[note.conflictVersions.length - 1];
    const merged = threeWayMerge(baseText, localV.content, remoteV.content);
    const textarea = el("textarea", { style: "min-height:130px;font-family:'IBM Plex Mono',monospace;font-size:12px;" });
    textarea.value = merged.mergedContent;

    const node = el(
      "div",
      null,
      el("h3", null, `Resolve Note Conflict · ${note.title}`),
      el("p", { style: "color:var(--cd-muted);font-size:13px;" }, `Three-way merge detected ${merged.conflicts} overlapping line(s). Review or edit the final text below. Both branches remain permanently in version history.`),
      el(
        "div",
        { className: "diff-grid" },
        el("div", null, el("div", { className: "meta-line", style: "margin-bottom:4px;" }, `Local (${localV.authorId})`), el("div", { className: "diff-box" }, localV.content)),
        el("div", null, el("div", { className: "meta-line", style: "margin-bottom:4px;" }, `Remote (${remoteV.authorId})`), el("div", { className: "diff-box" }, remoteV.content))
      ),
      el("label", { className: "field" }, "Resolved Content", textarea),
      el(
        "div",
        { className: "btn-row", style: "justify-content:flex-end;" },
        el("button", { className: "btn sm", type: "button", onClick: () => (textarea.value = localV.content) }, "Use Local"),
        el("button", { className: "btn sm", type: "button", onClick: () => (textarea.value = remoteV.content) }, "Use Remote"),
        el("button", { className: "btn sm", type: "button", onClick: closeModal }, "Cancel"),
        el(
          "button",
          {
            className: "btn primary sm",
            type: "button",
            onClick: () => {
              if (!guardPerm("notes:resolve", note.id)) return;
              const mergedClock = mergeAllClocks(note.versions.map((v) => v.vectorClock));
              mergedClock[DEVICE_ID] = (mergedClock[DEVICE_ID] || 0) + 1;
              note.versions.push({
                versionId: genId("nv"),
                content: textarea.value,
                authorId: TECH_ID,
                timestamp: Date.now(),
                vectorClock: mergedClock,
                reason: "merge",
              });
              note.currentContent = textarea.value;
              note.conflictVersions = undefined;
              note.status = "resolved";
              note.updatedAt = Date.now();
              logEvent("note", note.id, "conflict_resolved", true, "Three-way merge committed");
              saveState();
              closeModal();
              toast("Note conflict resolved and saved.", "ok");
              renderAll();
            },
          },
          "Commit Resolution"
        )
      )
    );
    openModal(node);
  }

  function openHistoryModal(note) {
    const list = el("div", { className: "row-list", style: "margin:14px 0;" });
    for (const v of note.versions.slice().reverse()) {
      list.appendChild(
        el(
          "div",
          { className: "row-item", style: "flex-direction:column;align-items:stretch;" },
          el(
            "div",
            { style: "display:flex;justify-content:space-between;gap:8px;" },
            el("span", { className: "mono", style: "font-size:12px;color:var(--cd-gold);" }, `${v.reason || "edit"} · ${v.authorId}`),
            el("span", { className: "mono", style: "font-size:11px;color:var(--cd-muted);" }, formatDateShort(v.timestamp))
          ),
          el("div", { className: "diff-box", style: "margin-top:6px;" }, v.content),
          el(
            "div",
            { className: "mono", style: "font-size:11px;color:var(--cd-muted);margin-top:4px;" },
            `Vector clock: ${JSON.stringify(v.vectorClock)}`
          )
        )
      );
    }
    openModal(
      el(
        "div",
        null,
        el("h3", null, `Revision History · ${note.title}`),
        list,
        el("div", { className: "btn-row", style: "justify-content:flex-end;" }, el("button", { className: "btn", type: "button", onClick: closeModal }, "Close"))
      )
    );
  }

  function renderInvoices() {
    const list = document.getElementById("invoiceList");
    list.innerHTML = "";
    if (state.invoices.length === 0) {
      list.appendChild(el("div", { className: "empty-state" }, "No drafts created yet."));
    } else {
      for (const inv of state.invoices.slice().reverse()) {
        const totals = calculateTotals(inv);
        list.appendChild(
          el(
            "div",
            {
              className: "row-item",
              style: `cursor:pointer;${selectedInvoiceId === inv.id ? "background:rgba(200,169,107,0.06);padding:12px;border-radius:8px;" : ""}`,
              onClick: () => {
                selectedInvoiceId = inv.id;
                renderInvoices();
              },
            },
            el(
              "div",
              null,
              el("div", { style: "font-weight:600;color:var(--cd-silver);" }, `${inv.type.toUpperCase()} · ${inv.customerName}`),
              el("div", { className: "meta-line mono", style: "margin-top:2px;" }, `${inv.jobId} · v${inv.localVersion} · ${inv.lineItems.length} item(s)`)
            ),
            el(
              "div",
              { style: "text-align:right;" },
              el("div", { className: "mono", style: "color:var(--cd-gold);font-weight:500;" }, `${totals.currency} ${totals.total.toFixed(2)}`),
              el("div", { className: `status-text ${statusClass(inv.status)}` }, inv.status)
            )
          )
        );
      }
    }

    const body = document.getElementById("invoiceDetailBody");
    const meta = document.getElementById("invDetailMeta");
    body.innerHTML = "";
    const inv = state.invoices.find((i) => i.id === selectedInvoiceId);
    if (!inv) {
      meta.textContent = "None selected";
      body.appendChild(el("div", { className: "empty-state" }, "Select a draft to manage line items, discounts, payments, conversion, finalization, or PDF export."));
      return;
    }

    const totals = calculateTotals(inv);
    meta.textContent = `${inv.id} · checksum ${String(inv.checksum || "").slice(0, 10)}`;

    const lineTable = el(
      "div",
      { className: "table-wrap" },
      el(
        "table",
        { className: "data-table" },
        el("thead", null, el("tr", null, el("th", null, "Description"), el("th", { className: "num" }, "Qty"), el("th", { className: "num" }, "Unit"), el("th", { className: "num" }, "Total"))),
        el(
          "tbody",
          null,
          ...inv.lineItems.map((li) =>
            el(
              "tr",
              null,
              el("td", null, li.description),
              el("td", { className: "num" }, String(li.quantity)),
              el("td", { className: "num" }, li.unitPrice.toFixed(2)),
              el("td", { className: "num" }, fromCents(Math.round(li.quantity * toCents(li.unitPrice))).toFixed(2))
            )
          )
        )
      )
    );

    const totalsBox = el(
      "div",
      { className: "totals-box" },
      el("div", { className: "totals-row" }, "Subtotal", el("strong", null, `${totals.currency} ${totals.subtotal.toFixed(2)}`)),
      totals.discountTotal > 0 ? el("div", { className: "totals-row" }, "Discount", el("strong", null, `-${totals.currency} ${totals.discountTotal.toFixed(2)}`)) : null,
      el("div", { className: "totals-row" }, "Tax", el("strong", null, `${totals.currency} ${totals.tax.toFixed(2)}`)),
      el("div", { className: "totals-row grand" }, "Total", el("strong", null, `${totals.currency} ${totals.total.toFixed(2)}`)),
      totals.paidTotal > 0 ? el("div", { className: "totals-row" }, "Recorded Payments (ledger)", el("strong", null, `${totals.currency} ${totals.paidTotal.toFixed(2)}`)) : null,
      totals.paidTotal > 0 ? el("div", { className: "totals-row" }, "Balance Due", el("strong", null, `${totals.currency} ${totals.balanceDue.toFixed(2)}`)) : null
    );

    const btns = el(
      "div",
      { className: "btn-row" },
      inv.status !== "finalized"
        ? el(
            "button",
            {
              className: "btn sm",
              type: "button",
              onClick: async () => {
                if (!guardPerm("invoices:write", inv.id)) return;
                inv.lineItems.push({ id: genId("li"), description: "Replacement capacitor kit", quantity: 1, unitPrice: 64.5 });
                inv.localVersion += 1;
                inv.status = inv.status === "synced" ? "pending_sync" : "draft";
                inv.updatedAt = Date.now();
                inv.checksum = await sha256Short(JSON.stringify(inv.lineItems) + inv.localVersion);
                logEvent("invoice", inv.id, "line_added", true);
                saveState();
                renderAll();
              },
            },
            "Add Sample Item"
          )
        : null,
      inv.type === "estimate"
        ? el(
            "button",
            {
              className: "btn sm",
              type: "button",
              onClick: async () => {
                const converted = JSON.parse(JSON.stringify(inv));
                converted.id = genId("inv");
                converted.type = "invoice";
                converted.status = "draft";
                converted.localVersion = 1;
                converted.payments = [];
                converted.paymentStatus = "unpaid";
                converted.createdAt = Date.now();
                converted.updatedAt = Date.now();
                converted.checksum = await sha256Short(JSON.stringify(converted.lineItems) + converted.id);
                state.invoices.push(converted);
                selectedInvoiceId = converted.id;
                logEvent("invoice", converted.id, "estimate_converted", true);
                saveState();
                toast("Converted estimate to invoice draft.", "ok");
                renderAll();
              },
            },
            "Convert to Invoice"
          )
        : null,
      inv.type === "invoice" && totals.balanceDue > 0
        ? el(
            "button",
            {
              className: "btn sm",
              type: "button",
              onClick: () => {
                const amt = Math.min(totals.balanceDue, Math.round(totals.balanceDue * 50) / 100 || totals.balanceDue);
                inv.payments = [...(inv.payments || []), { id: genId("pay"), amount: amt, method: "check", recordedAt: Date.now(), externalVerified: false }];
                const nt = calculateTotals(inv);
                inv.paymentStatus = nt.cents.paidTotal >= nt.cents.total ? "paid" : "partial";
                inv.localVersion += 1;
                inv.updatedAt = Date.now();
                logEvent("invoice", inv.id, "payment_recorded", true, `Ledger check ${amt.toFixed(2)}`);
                saveState();
                toast(`Recorded local ledger payment (${nt.currency} ${amt.toFixed(2)}).`, "ok");
                renderAll();
              },
            },
            "Record Partial Payment"
          )
        : null,
      el(
        "button",
        {
          className: "btn sm primary",
          type: "button",
          onClick: () => downloadInvoicePdf(inv),
        },
        "Download PDF"
      ),
      el(
        "button",
        {
          className: "btn sm",
          type: "button",
          onClick: () => downloadJson(JSON.stringify({ format: "ruggedsync-invoice-v2", invoice: inv }, null, 2), `ruggedsync-${inv.id}.json`),
        },
        "Export JSON"
      ),
      inv.status !== "finalized"
        ? el(
            "button",
            {
              className: "btn sm danger",
              type: "button",
              onClick: () => {
                if (!guardPerm("invoices:finalize", inv.id)) return;
                confirmAction("Finalize Document", `Finalizing locks ${inv.id} against further edits.`, "Finalize", () => {
                  inv.status = "finalized";
                  inv.localVersion += 1;
                  inv.updatedAt = Date.now();
                  logEvent("invoice", inv.id, "finalized", true);
                  saveState();
                  renderAll();
                });
              },
            },
            "Finalize"
          )
        : null
    );

    body.appendChild(lineTable);
    body.appendChild(totalsBox);
    body.appendChild(btns);
  }

  async function downloadInvoicePdf(inv) {
    try {
      const res = await fetch("/api/sync/invoices/pdf", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ invoice: inv }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: "PDF generation failed" }));
        toast(err.error || "PDF generation failed", "err");
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `ruggedsync-${inv.id}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast("Downloaded invoice PDF.", "ok");
    } catch {
      toast("Server required to generate PDF bytes.", "err");
    }
  }

  function downloadJson(content, filename, mime = "application/json") {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function renderJobs() {
    const list = document.getElementById("jobsList");
    list.innerHTML = "";
    if (state.jobs.length === 0) {
      list.appendChild(el("div", { className: "empty-state" }, "No jobs registered in the sidecar yet."));
    } else {
      for (const j of state.jobs.slice().reverse()) {
        const done = j.checklist.filter((c) => c.completed).length;
        list.appendChild(
          el(
            "div",
            {
              className: "row-item",
              style: `cursor:pointer;${selectedJobId === j.id ? "background:rgba(200,169,107,0.06);padding:12px;border-radius:8px;" : ""}`,
              onClick: () => {
                selectedJobId = j.id;
                renderJobs();
              },
            },
            el(
              "div",
              null,
              el("div", { style: "font-weight:600;color:var(--cd-silver);" }, `${j.id} · ${j.title}`),
              el("div", { className: "meta-line" }, `${j.customerName} · ${done}/${j.checklist.length} tasks`)
            ),
            el("span", { className: `status-text ${statusClass(j.status)}` }, j.status)
          )
        );
      }
    }

    const body = document.getElementById("jobDetailBody");
    const meta = document.getElementById("jobDetailMeta");
    body.innerHTML = "";
    const job = state.jobs.find((j) => j.id === selectedJobId);
    if (!job) {
      meta.textContent = "";
      body.appendChild(el("div", { className: "empty-state" }, "Select a job to inspect linked media, notes, invoices, completion checklist, and timeline."));
      return;
    }

    const linkedMedia = state.media.filter((m) => m.jobId === job.id);
    const linkedNotes = state.notes.filter((n) => n.jobId === job.id && n.status !== "deleted");
    const linkedInv = state.invoices.filter((i) => i.jobId === job.id);
    meta.textContent = `${linkedMedia.length} media · ${linkedNotes.length} notes · ${linkedInv.length} docs`;

    const checklistEl = el("div", null);
    for (const c of job.checklist) {
      const cb = el("input", { type: "checkbox", checked: c.completed });
      cb.addEventListener("change", () => {
        c.completed = cb.checked;
        job.updatedAt = Date.now();
        saveState();
        renderJobs();
      });
      checklistEl.appendChild(
        el(
          "div",
          { className: "check-item" },
          el("label", null, cb, el("span", { className: c.completed ? "check-done" : "" }, c.label)),
          el("span", { className: "mono", style: "font-size:11px;color:var(--cd-muted);" }, c.required ? "required" : "optional")
        )
      );
    }

    const btns = el(
      "div",
      { className: "btn-row" },
      el(
        "button",
        {
          className: "btn sm",
          type: "button",
          onClick: () => {
            job.status = "in_progress";
            saveState();
            renderJobs();
          },
        },
        "Mark In Progress"
      ),
      el(
        "button",
        {
          className: "btn sm primary",
          type: "button",
          onClick: () => {
            const missing = job.checklist.filter((c) => c.required && !c.completed);
            if (missing.length > 0) {
              toast(`Complete ${missing.length} required checklist item(s) first.`, "warn");
              return;
            }
            job.status = "completed";
            job.updatedAt = Date.now();
            logEvent("job", job.id, "completed", true);
            saveState();
            renderAll();
          },
        },
        "Complete Job"
      )
    );

    body.appendChild(el("div", { style: "font-weight:600;color:var(--cd-silver);margin-bottom:8px;" }, "Completion Checklist"));
    body.appendChild(checklistEl);
    body.appendChild(btns);
  }

  function renderSearch() {
    const q = (document.getElementById("searchQueryInput").value || "").trim().toLowerCase();
    const typeFilter = document.getElementById("searchTypeSelect").value;
    const statusFilter = document.getElementById("searchStatusSelect").value;

    const all = [
      ...state.media.map((m) => ({ type: "media", id: m.id, jobId: m.jobId, title: m.localUri, snippet: `${m.mimeType} · ${formatBytes(m.sizeBytes)}`, status: m.status, updatedAt: m.updatedAt })),
      ...state.notes.filter((n) => n.status !== "deleted").map((n) => ({ type: "note", id: n.id, jobId: n.jobId, title: n.title, snippet: n.currentContent.slice(0, 100), status: n.status, updatedAt: n.updatedAt })),
      ...state.invoices.map((i) => ({ type: "invoice", id: i.id, jobId: i.jobId, title: `${i.type.toUpperCase()} — ${i.customerName}`, snippet: `${i.currency} ${calculateTotals(i).total.toFixed(2)}`, status: i.status, updatedAt: i.updatedAt })),
      ...state.jobs.map((j) => ({ type: "job", id: j.id, jobId: j.id, title: j.title, snippet: j.customerName, status: j.status, updatedAt: j.updatedAt })),
    ];

    const start = performance.now();
    const filtered = all
      .filter((r) => {
        if (typeFilter !== "all" && r.type !== typeFilter) return false;
        if (statusFilter !== "all" && r.status !== statusFilter) return false;
        if (q && !`${r.type} ${r.id} ${r.jobId} ${r.title} ${r.snippet} ${r.status}`.toLowerCase().includes(q)) return false;
        return true;
      })
      .sort((a, b) => b.updatedAt - a.updatedAt);
    const ms = (performance.now() - start).toFixed(2);
    document.getElementById("searchMeta").textContent = `${filtered.length} result(s) · ${ms} ms (local offline index)`;

    const strip = document.getElementById("analyticsStrip");
    strip.innerHTML = "";
    const totalRevenue = state.invoices.filter((i) => i.type === "invoice").reduce((s, i) => s + calculateTotals(i).cents.total, 0);
    const totalOutstanding = state.invoices.filter((i) => i.type === "invoice").reduce((s, i) => s + calculateTotals(i).cents.balanceDue, 0);
    strip.appendChild(el("div", { className: "kpi-cell" }, el("div", { className: "kpi-label" }, "Indexed Records"), el("div", { className: "kpi-val" }, String(all.length)), el("div", { className: "kpi-sub" }, "Available offline")));
    strip.appendChild(el("div", { className: "kpi-cell" }, el("div", { className: "kpi-label" }, "Media Stored"), el("div", { className: "kpi-val" }, formatBytes(state.media.reduce((s, m) => s + m.sizeBytes, 0))), el("div", { className: "kpi-sub" }, `${state.media.length} file(s)`)));
    strip.appendChild(el("div", { className: "kpi-cell" }, el("div", { className: "kpi-label" }, "Invoice Draft Value"), el("div", { className: "kpi-val gold" }, `$${fromCents(totalRevenue).toFixed(2)}`), el("div", { className: "kpi-sub" }, "Mixed ledger drafts")));
    strip.appendChild(el("div", { className: "kpi-cell" }, el("div", { className: "kpi-label" }, "Balance Due"), el("div", { className: "kpi-val" }, `$${fromCents(totalOutstanding).toFixed(2)}`), el("div", { className: "kpi-sub" }, "After recorded payments")));

    const tbody = document.getElementById("searchResultsBody");
    tbody.innerHTML = "";
    if (filtered.length === 0) {
      tbody.appendChild(el("tr", null, el("td", { colspan: "6", className: "empty-state" }, "No matching records found.")));
      return;
    }
    for (const r of filtered.slice(0, 50)) {
      tbody.appendChild(
        el(
          "tr",
          null,
          el("td", { className: "mono" }, r.type),
          el("td", { className: "mono" }, r.jobId),
          el("td", { style: "font-weight:500;" }, r.title),
          el("td", { style: "color:var(--cd-muted);max-width:260px;" }, r.snippet),
          el("td", null, el("span", { className: `status-text ${statusClass(r.status)}` }, r.status)),
          el("td", { className: "mono", style: "font-size:12px;color:var(--cd-muted);" }, formatDateShort(r.updatedAt))
        )
      );
    }
  }

  function renderReliability() {
    const h = computeHealth();
    document.getElementById("healthGradeLabel").textContent = `Score ${h.score}/100 · ${h.grade}`;
    const list = document.getElementById("healthIssuesList");
    list.innerHTML = "";
    if (h.issues.length === 0) {
      list.appendChild(el("div", { className: "empty-state" }, "No active reliability issues detected."));
    } else {
      for (const iss of h.issues) {
        list.appendChild(
          el(
            "div",
            { className: "row-item" },
            el(
              "div",
              null,
              el("div", { style: "font-weight:600;color:var(--cd-silver);" }, iss.title),
              el("div", { style: "font-size:12px;color:var(--cd-muted);margin-top:2px;" }, iss.rec)
            ),
            el("span", { className: `status-text ${iss.severity === "err" ? "st-err" : iss.severity === "warn" ? "st-warn" : "st-info"}` }, iss.severity)
          )
        );
      }
    }

    document.getElementById("rbacRoleSelect").value = state.role;
    document.getElementById("activeRoleMeta").textContent = `Active: ${state.role}`;
    document.getElementById("rbacMatrix").textContent = `Allowed operations: ${(ROLE_PERMS[state.role] || []).join(" · ")}`;

    const auditBody = document.getElementById("auditTableBody");
    auditBody.innerHTML = "";
    const recentAudit = state.audit.slice(-30).reverse();
    if (recentAudit.length === 0) {
      auditBody.appendChild(el("tr", null, el("td", { colspan: "5", className: "empty-state" }, "No security audit events recorded yet.")));
    } else {
      for (const a of recentAudit) {
        auditBody.appendChild(
          el(
            "tr",
            null,
            el("td", { className: "mono" }, formatTime(a.timestamp)),
            el("td", { className: "mono" }, a.role),
            el("td", { className: "mono" }, a.action),
            el("td", { className: "mono" }, String(a.resource || "").slice(0, 20)),
            el("td", null, el("span", { className: `status-text ${statusClass(a.outcome)}` }, a.outcome))
          )
        );
      }
    }
  }

  function renderNavCounts() {
    const h = computeHealth();
    document.getElementById("navScore").textContent = String(h.score);
    document.getElementById("navMedia").textContent = String(state.media.length);
    document.getElementById("navNotes").textContent = String(state.notes.filter((n) => n.status !== "deleted").length);
    document.getElementById("navInvoices").textContent = String(state.invoices.length);
    document.getElementById("navJobs").textContent = String(state.jobs.length);
    document.getElementById("navIssues").textContent = String(h.issues.length);

    const lbl = document.getElementById("connLabel");
    lbl.textContent = state.connection.charAt(0).toUpperCase() + state.connection.slice(1);
    lbl.className = `conn-label conn-${state.connection}`;
    document.getElementById("connSelect").value = state.connection;
  }

  function renderAll() {
    renderNavCounts();
    if (activeView === "overview") renderOverview();
    if (activeView === "media") renderMedia();
    if (activeView === "notes") renderNotes();
    if (activeView === "invoices") renderInvoices();
    if (activeView === "jobs") renderJobs();
    if (activeView === "search") renderSearch();
    if (activeView === "reliability") renderReliability();
  }

  // --- Sample Seed Data ---
  async function loadSampleData() {
    if (!state.jobs.find((j) => j.id === "JOB-8842")) {
      state.jobs.push({
        id: "JOB-8842",
        title: "Rooftop HVAC Unit Diagnostics",
        customerName: "Acme Industrial Facilities",
        status: "in_progress",
        checklist: [
          { id: genId("chk"), label: "Verify lockout/tagout safety", completed: true, required: true },
          { id: genId("chk"), label: "Capture before/after coil photos", completed: false, required: true },
          { id: genId("chk"), label: "Record customer sign-off note", completed: false, required: true },
        ],
        createdAt: Date.now() - 3600_000,
        updatedAt: Date.now(),
      });
      selectedJobId = "JOB-8842";
    }
    const mediaHash = await sha256Short("JOB-8842:coil-before.jpg");
    if (!state.media.find((m) => m.checksum === mediaHash)) {
      state.media.push({
        id: genId("media"),
        jobId: "JOB-8842",
        localUri: "coil-before.jpg",
        mimeType: "image/jpeg",
        category: "photo",
        priority: "high",
        sizeBytes: 348200,
        checksum: mediaHash,
        status: state.connection === "offline" ? "queued" : "uploaded",
        retryCount: 0,
        createdAt: Date.now() - 1800_000,
        updatedAt: Date.now(),
      });
    }
    if (state.notes.length === 0) {
      state.notes.push({
        id: genId("note"),
        jobId: "JOB-8842",
        title: "Initial Site Inspection",
        currentContent: "Unit RTU-04 showing elevated head pressure.\nReplaced MERV-11 air filter.\nRecommended capacitor replacement next cycle.",
        status: "local",
        versions: [
          {
            versionId: genId("nv"),
            content: "Unit RTU-04 showing elevated head pressure.\nReplaced MERV-11 air filter.",
            authorId: TECH_ID,
            timestamp: Date.now() - 1200_000,
            vectorClock: { [DEVICE_ID]: 1 },
            reason: "create",
          },
          {
            versionId: genId("nv"),
            content: "Unit RTU-04 showing elevated head pressure.\nReplaced MERV-11 air filter.\nRecommended capacitor replacement next cycle.",
            authorId: TECH_ID,
            timestamp: Date.now() - 600_000,
            vectorClock: { [DEVICE_ID]: 2 },
            reason: "edit",
          },
        ],
        createdAt: Date.now() - 1200_000,
        updatedAt: Date.now() - 600_000,
      });
    }
    if (state.invoices.length === 0) {
      const inv = {
        id: genId("inv"),
        jobId: "JOB-8842",
        type: "estimate",
        customerName: "Acme Industrial Facilities",
        currency: "USD",
        lineItems: [
          { id: genId("li"), description: "Diagnostic labor (2 hrs)", quantity: 2, unitPrice: 95 },
          { id: genId("li"), description: "MERV-11 Filter Kit", quantity: 1, unitPrice: 42.5 },
        ],
        taxRules: [{ id: "tx_sales", name: "Sales Tax", rate: 0.08 }],
        payments: [],
        paymentStatus: "unpaid",
        status: "draft",
        localVersion: 1,
        createdAt: Date.now() - 900_000,
        updatedAt: Date.now() - 900_000,
        checksum: await sha256Short("sample-inv-8842"),
      };
      state.invoices.push(inv);
      selectedInvoiceId = inv.id;
    }
    logEvent("system", "seed", "sample_data_loaded", true, "Populated sample job, media, note, and estimate");
    saveState();
    toast("Loaded sample field operations data.", "ok");
    renderAll();
  }

  // --- Wire Events ---
  document.querySelectorAll(".nav-btn").forEach((btn) => {
    btn.addEventListener("click", () => setView(btn.dataset.view));
  });

  document.querySelectorAll("[data-goto-view]").forEach((el) => {
    el.addEventListener("click", () => setView(el.dataset.gotoView));
  });

  window.addEventListener("scroll", updateCelestialProgress, { passive: true });
  window.addEventListener("resize", updateCelestialProgress, { passive: true });
  updateCelestialProgress();

  document.getElementById("menuToggle").addEventListener("click", () => {
    document.getElementById("sidebar").classList.toggle("open");
    document.getElementById("sidebarScrim").classList.toggle("open");
  });
  document.getElementById("sidebarScrim").addEventListener("click", () => {
    document.getElementById("sidebar").classList.remove("open");
    document.getElementById("sidebarScrim").classList.remove("open");
  });

  document.getElementById("connSelect").addEventListener("change", (e) => {
    state.connection = e.target.value;
    logEvent("system", "network", `connection_${state.connection}`, true);
    saveState();
    renderAll();
  });

  document.getElementById("verifyConnBtn").addEventListener("click", async () => {
    try {
      const start = performance.now();
      const res = await fetch("/api/health", { cache: "no-store" });
      const latency = Math.round(performance.now() - start);
      if (res.ok) {
        serverHealth = await res.json();
        state.connection = latency > 2000 ? "degraded" : "online";
        toast(`Verified server link (${latency} ms).`, "ok");
      } else {
        state.connection = "offline";
        toast("Server health check returned error.", "err");
      }
    } catch {
      state.connection = "offline";
      toast("Unable to reach backend. Switched to offline mode.", "warn");
    }
    saveState();
    updateServerStatusUI();
    renderAll();
  });

  document.getElementById("syncNowBtn").addEventListener("click", runSyncCycle);

  document.getElementById("ovOfflineTest").addEventListener("click", () => {
    state.connection = state.connection === "offline" ? "online" : "offline";
    saveState();
    toast(`Connection set to ${state.connection}.`, state.connection === "offline" ? "warn" : "ok");
    renderAll();
  });

  document.getElementById("ovRecoverBtn").addEventListener("click", runSafeRecoveryUI);
  document.getElementById("ovSeedBtn").addEventListener("click", loadSampleData);
  document.getElementById("ovResetBtn").addEventListener("click", () => {
    if (!guardPerm("data:delete", "localStorage")) return;
    confirmAction("Clear Local Data", "This removes all media metadata, notes, drafts, jobs, and logs stored in your browser.", "Clear All", () => {
      const role = state.role;
      Object.assign(state, defaultState(), { role });
      selectedInvoiceId = null;
      selectedJobId = null;
      saveState();
      toast("Local browser store cleared.", "ok");
      renderAll();
    });
  });

  // Media events
  document.getElementById("enqueueMediaBtn").addEventListener("click", async () => {
    if (!guardPerm("media:write", "media-queue")) return;
    const jobId = document.getElementById("mediaJob").value.trim() || "JOB-000";
    const fileInput = document.getElementById("mediaFileInput");
    const quality = Number(document.getElementById("mediaQuality").value) || 0.82;
    let localUri = document.getElementById("mediaUri").value.trim() || "photo.jpg";
    let mimeType = document.getElementById("mediaMime").value;
    let sizeBytes = 240000 + Math.floor(Math.random() * 90000);
    let originalSizeBytes = sizeBytes;
    let compressed = false;
    let thumbnailUri = null;
    let checksum;

    if (fileInput.files && fileInput.files[0]) {
      const file = fileInput.files[0];
      localUri = file.name;
      mimeType = file.type || mimeType;
      originalSizeBytes = file.size;
      const processed = await compressImageFile(file, quality);
      thumbnailUri = processed.thumbnailUri;
      sizeBytes = processed.compressedSize;
      compressed = processed.compressed;
      const buf = await file.arrayBuffer();
      checksum = await sha256Short(`${file.name}:${buf.byteLength}:${file.lastModified}`);
      fileInput.value = "";
    } else {
      checksum = await sha256Short(`${localUri}:${sizeBytes}:${mimeType}`);
    }

    const dup = state.media.find((m) => m.checksum === checksum && m.status !== "dead_letter");
    if (dup) {
      logEvent("media", dup.id, "duplicate_skipped", true, `Matches ${dup.id}`);
      toast("Duplicate media detected (same SHA-256 checksum). Skipped.", "warn");
      renderAll();
      return;
    }

    const item = {
      id: genId("media"),
      jobId,
      localUri,
      mimeType,
      category: document.getElementById("mediaCategory").value,
      priority: document.getElementById("mediaPriority").value,
      sizeBytes,
      originalSizeBytes,
      compressed,
      thumbnailUri,
      checksum,
      status: state.connection === "offline" ? "queued" : "uploaded",
      retryCount: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    state.media.push(item);
    logEvent("media", item.id, item.status === "uploaded" ? "uploaded" : "enqueued", true, localUri);
    saveState();
    toast(item.status === "uploaded" ? "Media confirmed uploaded (simulated)." : "Media queued safely offline.", "ok");
    renderAll();
  });

  document.getElementById("simFailUploadBtn").addEventListener("click", async () => {
    const id = genId("media");
    state.media.push({
      id,
      jobId: document.getElementById("mediaJob").value.trim() || "JOB-8842",
      localUri: `failed-${id.slice(-4)}.jpg`,
      mimeType: "image/jpeg",
      category: "photo",
      priority: "normal",
      sizeBytes: 182400,
      checksum: await sha256Short(id),
      status: "dead_letter",
      retryCount: 5,
      lastError: "503 timeout after 5 retries",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    logEvent("media", id, "moved_to_dead_letter", false, "503 timeout after 5 retries");
    saveState();
    toast("Added simulated dead-letter upload.", "warn");
    renderAll();
  });

  document.getElementById("simStuckBtn").addEventListener("click", async () => {
    const id = genId("media");
    state.media.push({
      id,
      jobId: document.getElementById("mediaJob").value.trim() || "JOB-8842",
      localUri: `interrupted-${id.slice(-4)}.mp4`,
      mimeType: "video/mp4",
      category: "video",
      priority: "high",
      sizeBytes: 1450000,
      checksum: await sha256Short(id),
      status: "uploading",
      retryCount: 1,
      lastError: "Interrupted session",
      createdAt: Date.now() - 120_000,
      updatedAt: Date.now() - 120_000,
    });
    logEvent("media", id, "upload_interrupted", false, "Simulated crash mid-upload");
    saveState();
    toast("Added simulated stuck upload. Test Safe Recovery.", "warn");
    renderAll();
  });

  document.getElementById("retryMediaBtn").addEventListener("click", () => {
    let count = 0;
    for (const m of state.media) {
      if (m.status === "failed" || m.status === "dead_letter") {
        m.status = state.connection === "offline" ? "queued" : "uploaded";
        m.retryCount = 0;
        m.lastError = undefined;
        m.updatedAt = Date.now();
        count++;
      }
    }
    saveState();
    toast(`Requeued ${count} failed/dead-letter item(s).`, "ok");
    renderAll();
  });

  document.getElementById("mediaFilterBar").addEventListener("click", (e) => {
    const btn = e.target.closest(".seg-btn");
    if (!btn) return;
    mediaFilter = btn.dataset.filter;
    document.querySelectorAll("#mediaFilterBar .seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
    renderMedia();
  });

  // Notes events
  document.getElementById("createNoteBtn").addEventListener("click", () => {
    if (!guardPerm("notes:write", "notes")) return;
    const jobId = document.getElementById("noteJob").value.trim() || "JOB-8842";
    const title = document.getElementById("noteTitle").value.trim() || "Untitled Note";
    const content = document.getElementById("noteContent").value;
    const id = genId("note");
    const ts = Date.now();
    state.notes.push({
      id,
      jobId,
      title,
      currentContent: content,
      status: "local",
      versions: [{ versionId: genId("nv"), content, authorId: TECH_ID, timestamp: ts, vectorClock: { [DEVICE_ID]: 1 }, reason: "create" }],
      createdAt: ts,
      updatedAt: ts,
    });
    logEvent("note", id, "created", true, title);
    saveState();
    toast("Note saved with vector clock.", "ok");
    renderAll();
  });
  document.getElementById("showDeletedNotes").addEventListener("change", renderNotes);
  document.getElementById("noteSearchInput").addEventListener("input", renderNotes);

  // Invoice events
  document.getElementById("createInvBtn").addEventListener("click", async () => {
    if (!guardPerm("invoices:write", "invoices")) return;
    const jobId = document.getElementById("invJob").value.trim() || "JOB-8842";
    const type = document.getElementById("invType").value;
    const currency = document.getElementById("invCurrency").value;
    const customerName = document.getElementById("invCustomer").value.trim() || "Customer";
    const discountPct = Number(document.getElementById("invDiscountPct").value) || 0;
    const taxPct = Number(document.getElementById("invTaxPct").value) || 0;
    const desc = document.getElementById("invDesc").value.trim() || "Service line item";
    const qty = Number(document.getElementById("invQty").value) || 1;
    const unitPrice = Number(document.getElementById("invPrice").value) || 0;
    const id = genId("inv");
    const inv = {
      id,
      jobId,
      type,
      customerName,
      currency,
      lineItems: [{ id: genId("li"), description: desc, quantity: qty, unitPrice }],
      discount: discountPct > 0 ? { type: "percent", value: discountPct } : undefined,
      taxRules: taxPct > 0 ? [{ id: "tx_doc", name: "Tax", rate: taxPct / 100 }] : [],
      payments: [],
      paymentStatus: "unpaid",
      status: "draft",
      localVersion: 1,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    inv.checksum = await sha256Short(JSON.stringify(inv.lineItems) + id);
    state.invoices.push(inv);
    selectedInvoiceId = id;
    logEvent("invoice", id, "draft_created", true, `${type} · ${customerName}`);
    saveState();
    toast("Draft saved locally (never retype).", "ok");
    renderAll();
  });

  document.getElementById("importInvBtn").addEventListener("click", () => {
    document.getElementById("importInvFile").click();
  });
  document.getElementById("importInvFile").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const src = parsed.invoice || parsed;
      if (!src.customerName || !Array.isArray(src.lineItems)) throw new Error("Invalid invoice JSON");
      src.id = genId("inv");
      src.status = "draft";
      src.checksum = await sha256Short(JSON.stringify(src.lineItems) + src.id);
      state.invoices.push(src);
      selectedInvoiceId = src.id;
      saveState();
      toast("Imported invoice draft.", "ok");
      renderAll();
    } catch {
      toast("Invalid draft JSON file.", "err");
    }
    e.target.value = "";
  });

  // Jobs
  document.getElementById("createJobBtn").addEventListener("click", () => {
    if (!guardPerm("jobs:write", "jobs")) return;
    const id = document.getElementById("jobIdInput").value.trim() || genId("job");
    if (state.jobs.find((j) => j.id === id)) {
      toast("Job ID already exists.", "warn");
      return;
    }
    state.jobs.push({
      id,
      title: document.getElementById("jobTitleInput").value.trim() || "Field Service Job",
      customerName: document.getElementById("jobCustomerInput").value.trim() || "Customer",
      status: "scheduled",
      checklist: [
        { id: genId("chk"), label: "Safety & site check", completed: false, required: true },
        { id: genId("chk"), label: "Upload completion photos", completed: false, required: true },
        { id: genId("chk"), label: "Log technician summary note", completed: false, required: true },
      ],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    selectedJobId = id;
    logEvent("job", id, "job_created", true);
    saveState();
    toast(`Registered ${id}.`, "ok");
    renderAll();
  });

  // Search & Export
  document.getElementById("runSearchBtn").addEventListener("click", renderSearch);
  document.getElementById("searchQueryInput").addEventListener("input", renderSearch);
  document.getElementById("searchTypeSelect").addEventListener("change", renderSearch);
  document.getElementById("searchStatusSelect").addEventListener("change", renderSearch);

  document.getElementById("exportJsonBtn").addEventListener("click", () => {
    if (!guardPerm("data:export", "all")) return;
    downloadJson(JSON.stringify({ exportedAt: new Date().toISOString(), ...state }, null, 2), "ruggedsync-export.json");
  });
  document.getElementById("exportCsvBtn").addEventListener("click", () => {
    if (!guardPerm("data:export", "all")) return;
    const rows = [
      ["type", "id", "jobId", "title", "status", "updatedAt"].join(","),
      ...state.media.map((m) => ["media", m.id, m.jobId, m.localUri, m.status, new Date(m.updatedAt).toISOString()].map(escapeCsvCell).join(",")),
      ...state.notes.map((n) => ["note", n.id, n.jobId, n.title, n.status, new Date(n.updatedAt).toISOString()].map(escapeCsvCell).join(",")),
      ...state.invoices.map((i) => ["invoice", i.id, i.jobId, i.customerName, i.status, new Date(i.updatedAt).toISOString()].map(escapeCsvCell).join(",")),
    ];
    downloadJson(rows.join("\n"), "ruggedsync-export.csv", "text/csv;charset=utf-8");
  });

  // Reliability & Security
  function runSafeRecoveryUI(includeDeadLetter = false) {
    if (!guardPerm("reliability:recover", "reliability")) return;
    let recovered = 0;
    for (const m of state.media) {
      if (m.status === "uploading" || (includeDeadLetter && m.status === "dead_letter")) {
        m.status = "queued";
        m.retryCount = 0;
        m.lastError = "Recovered safely";
        m.updatedAt = Date.now();
        recovered++;
      }
    }
    logEvent("reliability", "self-healing", "safe_recovery_completed", true, `Recovered ${recovered} item(s)`);
    saveState();
    toast(`Safe recovery requeued ${recovered} item(s).`, "ok");
    renderAll();
  }
  document.getElementById("relRecoverSafeBtn").addEventListener("click", () => runSafeRecoveryUI(false));
  document.getElementById("relRecoverAllBtn").addEventListener("click", () => runSafeRecoveryUI(true));
  document.getElementById("rbacRoleSelect").addEventListener("change", (e) => {
    state.role = e.target.value;
    saveState();
    logEvent("security", "rbac", "role_changed", true, state.role);
    renderReliability();
  });

  document.getElementById("aiExplainBtn").addEventListener("click", () => {
    const raw = document.getElementById("aiErrorInput").value;
    const redacted = redactText(raw);
    const cat = classifyError(redacted);
    const guidance = {
      timeout: "The transfer stalled past the threshold. Run Safe Recovery to requeue without losing source data.",
      network: "Unstable or offline link prevented transfer. Items remain safely queued until connectivity is verified.",
      auth: "Session or API credential rejected. Renew sign-in or verify RUGGEDSYNC_API_KEY.",
      quota: "Local or remote storage limit reached. Lower image quality or sync uploaded assets.",
      integrity: "Checksum mismatch detected. Re-enqueue from the original uncorrupted source file.",
      conflict: "Concurrent modifications detected. Resolve explicitly via Three-Way Merge.",
      validation: "Input fields or MIME type failed validation rules.",
      unknown: "Review event log details and retry when connectivity stabilizes.",
    };
    const out = document.getElementById("aiExplainOut");
    out.style.display = "block";
    out.textContent = `[mode: offline-heuristic · redacted input: "${redacted}"]  Category: ${cat.toUpperCase()} — ${guidance[cat] || guidance.unknown}`;
  });

  document.getElementById("modalBackdrop").addEventListener("click", (e) => {
    if (e.target.id === "modalBackdrop") closeModal();
  });

  // Boot
  renderAll();
  fetchServerStatus();
})();
