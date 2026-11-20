const cfg = window.__YTMP3_CONFIG__ || {};
const API_BASE = (cfg.apiBase || "").replace(/\/+$/, "");

const $ = (id) => document.getElementById(id);
const form = $("form");
const urlInput = $("url");
const qualitySelect = $("quality");
const submitBtn = $("submit");
const pasteBtn = $("paste");
const preview = $("preview");
const statusBox = $("status");
const bar = $("bar");
const statusText = $("status-text");
const statusMeta = $("status-meta");
const cancelBtn = $("cancel");
const errorBox = $("error");
const resultBox = $("result");
const resultThumb = $("result-thumb");
const resultTitle = $("result-title");
const resultMeta = $("result-meta");
const downloadLink = $("download");
const historySection = $("history-section");
const historyList = $("history");

const HIDE_HINT_KEY = "ytmp3.hint.hidden";
const HISTORY_KEY = "ytmp3.history";
let currentJob = null;
let pollTimer = null;
let infoTimer = null;
let infoRequest = 0;

function api(path) {
  return `${API_BASE}/${path.replace(/^\/+/, "")}`;
}

function youtubeId(input) {
  const raw = String(input || "").trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(raw)) return raw;
  let url;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^www\./, "").toLowerCase();
  if (!["youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be", "youtube-nocookie.com"].includes(host)) return null;
  let id = url.hostname === "youtu.be" ? url.pathname.split("/").filter(Boolean)[0] : null;
  if (!id && url.pathname === "/watch") id = url.searchParams.get("v");
  if (!id) {
    const m = url.pathname.match(/^\/(?:shorts|embed|live|v)\/([A-Za-z0-9_-]{11})/);
    if (m) id = m[1];
  }
  return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
}

function show(el, visible = true) {
  el.classList.toggle("hidden", !visible);
}

function setError(message) {
  if (!message) {
    show(errorBox, false);
    errorBox.textContent = "";
    return;
  }
  errorBox.textContent = message;
  show(errorBox);
}

function fmtDuration(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
}

function setBusy(busy) {
  submitBtn.disabled = busy;
  submitBtn.classList.toggle("busy", busy);
  submitBtn.querySelector(".label").textContent = busy ? "Converting…" : "Convert to MP3";
  cancelBtn.classList.toggle("hidden", !busy);
}

async function readError(res) {
  try {
    const data = await res.json();
    return data.error || `Request failed (${res.status}).`;
  } catch {
    return `Request failed (${res.status}).`;
  }
}

/* ------------------------------------------------------------------ preview */
async function loadPreview() {
  clearTimeout(infoTimer);
  const raw = urlInput.value.trim();
  if (!youtubeId(raw)) {
    show(preview, false);
    return;
  }
  infoTimer = setTimeout(async () => {
    const token = ++infoRequest;
    try {
      const res = await fetch(api("api/info"), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: raw }),
      });
      if (!res.ok) throw new Error(await readError(res));
      const info = await res.json();
      if (token !== infoRequest) return;
      $("preview-thumb").src = info.thumbnail || "";
      $("preview-thumb").alt = info.title || "";
      $("preview-title").textContent = info.title || "Untitled";
      const bits = [info.uploader, info.duration ? fmtDuration(info.duration) : null].filter(Boolean);
      $("preview-meta").textContent = bits.join(" · ");
      show(preview);
      urlInput.dataset.meta = JSON.stringify({
        title: info.title,
        thumbnail: info.thumbnail,
        duration: info.duration,
        uploader: info.uploader,
      });
    } catch {
      // Preview failures are not worth interrupting the user; convert reports real errors.
    }
  }, 550);
}

/* -------------------------------------------------------------------- jobs */
function stageLabel(job) {
  if (job.status === "queued") return "Queued…";
  switch (job.stage) {
    case "starting":
      return "Fetching audio stream…";
    case "downloading":
      return "Downloading audio…";
    case "converting":
      return `Converting to ${job.quality} kbps MP3…`;
    case "done":
      return "Done";
    default:
      return "Working…";
  }
}

function renderJob(job) {
  currentJob = job;
  show(statusBox);
  show(preview, false);
  if (job.status === "error") {
    show(statusBox, false);
    setBusy(false);
    setError(job.error || "Conversion failed.");
    return;
  }

  const converting = job.stage === "converting";
  bar.classList.toggle("indeterminate", converting);
  if (!converting) bar.style.width = `${job.progress || 0}%`;

  statusText.textContent = stageLabel(job);
  const meta = [];
  if (!converting && job.progress) meta.push(`${job.progress}%`);
  if (job.speed) meta.push(job.speed);
  if (job.eta) meta.push(`ETA ${job.eta}`);
  statusMeta.textContent = meta.join("  ·  ");

  if (job.status === "done") {
    setBusy(false);
    show(statusBox, false);
    resultThumb.src = job.thumbnail || "";
    resultThumb.alt = job.title || "";
    resultTitle.textContent = job.title || job.filename || "Your MP3";
    resultMeta.textContent = `${job.quality} kbps · MP3${job.duration ? ` · ${fmtDuration(job.duration)}` : ""}`;
    downloadLink.href = api(`api/jobs/${job.id}/file`);
    downloadLink.setAttribute("download", job.filename || "audio.mp3");
    show(resultBox);
    resultBox.scrollIntoView({ behavior: "smooth", block: "nearest" });
    addHistory({
      url: job.url,
      title: job.title,
      thumbnail: job.thumbnail,
      quality: job.quality,
      duration: job.duration,
    });
  }
}

async function pollJob(id) {
  clearTimeout(pollTimer);
  try {
    const res = await fetch(api(`api/jobs/${id}`), { cache: "no-store" });
    if (res.status === 404) throw new Error("This conversion expired. Please try again.");
    if (!res.ok) throw new Error(await readError(res));
    const job = await res.json();
    renderJob(job);
    if (job.status === "queued" || job.status === "running") {
      pollTimer = setTimeout(() => pollJob(id), 700);
    }
  } catch (err) {
    setBusy(false);
    show(statusBox, false);
    setError(err.message || "Lost contact with the server.");
  }
}

async function startConversion() {
  clearTimeout(pollTimer);
  clearTimeout(infoTimer);
  setError("");
  show(resultBox, false);
  show(preview, false);
  show(statusBox, false);

  const raw = urlInput.value.trim();
  if (!youtubeId(raw)) {
    setError("Paste a valid YouTube video link first.");
    urlInput.focus();
    return;
  }

  setBusy(true);
  show(statusBox);
  bar.classList.remove("indeterminate");
  bar.style.width = "0%";
  statusText.textContent = "Queued…";
  statusMeta.textContent = "";

  let meta = {};
  try {
    meta = JSON.parse(urlInput.dataset.meta || "{}");
  } catch {
    meta = {};
  }

  try {
    const res = await fetch(api("api/convert"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: raw, quality: qualitySelect.value, meta }),
    });
    if (!res.ok) throw new Error(await readError(res));
    const job = await res.json();
    renderJob(job);
    pollJob(job.id);
  } catch (err) {
    setBusy(false);
    show(statusBox, false);
    setError(err.message || "Could not start the conversion.");
  }
}

/* ----------------------------------------------------------------- history */
function readHistory() {
  try {
    const list = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function addHistory(item) {
  const list = readHistory().filter((old) => old.url !== item.url || old.quality !== item.quality);
  list.unshift({ ...item, at: Date.now() });
  localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, 8)));
  renderHistory();
}

function renderHistory() {
  const list = readHistory();
  show(historySection, list.length > 0);
  historyList.replaceChildren(
    ...list.map((item) => {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.addEventListener("click", () => {
        urlInput.value = item.url;
        urlInput.dataset.meta = JSON.stringify({
          title: item.title,
          thumbnail: item.thumbnail,
          duration: item.duration,
        });
        if (item.quality) qualitySelect.value = item.quality;
        startConversion();
      });

      if (item.thumbnail) {
        const img = document.createElement("img");
        img.src = item.thumbnail;
        img.alt = "";
        img.loading = "lazy";
        btn.appendChild(img);
      }
      const text = document.createElement("div");
      text.className = "h-text";
      const title = document.createElement("div");
      title.className = "h-title";
      title.textContent = item.title || item.url;
      const meta = document.createElement("div");
      meta.className = "h-meta";
      meta.textContent = `${item.quality || 320} kbps · tap to convert again`;
      text.append(title, meta);
      btn.appendChild(text);
      li.appendChild(btn);
      return li;
    }),
  );
}

/* ------------------------------------------------------------------ events */
form.addEventListener("submit", (event) => {
  event.preventDefault();
  startConversion();
});

urlInput.addEventListener("input", () => {
  delete urlInput.dataset.meta;
  setError("");
  loadPreview();
});

urlInput.addEventListener("paste", () => setTimeout(loadPreview, 50));

pasteBtn.addEventListener("click", async () => {
  try {
    const text = await navigator.clipboard.readText();
    if (text) {
      urlInput.value = text.trim();
      loadPreview();
    }
  } catch {
    urlInput.focus();
  }
});

cancelBtn.addEventListener("click", async () => {
  if (!currentJob) return;
  clearTimeout(pollTimer);
  setBusy(false);
  show(statusBox, false);
  statusText.textContent = "";
  try {
    await fetch(api(`api/jobs/${currentJob.id}`), { method: "DELETE" });
  } catch {
    /* ignore */
  }
  currentJob = null;
});

$("quality-hint").addEventListener("click", () => {
  qualitySelect.value = "192";
  localStorage.setItem(HIDE_HINT_KEY, "1");
  $("quality-hint").closest("p").textContent =
    "Quality set to 192 kbps — same audible result for most YouTube audio, smaller files.";
});

/* --------------------------------------------------------------- maintenance */
async function loadMaintenance() {
  const el = $("maint");
  try {
    const res = await fetch(api("api/maintenance"), { cache: "no-store" });
    if (!res.ok) return;
    const m = await res.json();
    if (!m.checkedAt) return;

    const when = new Date(m.checkedAt);
    const stamp = Number.isNaN(when.getTime())
      ? ""
      : when.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
    const good = m.status === "ok";
    const warn = m.status === "degraded";

    const dot = document.createElement("span");
    dot.className = "dot";
    const text = document.createElement("span");
    text.textContent = [
      `Daily self-check ${good ? "OK" : warn ? "degraded" : "failed"}`,
      stamp,
      m.ytdlp ? `yt-dlp ${m.ytdlp}` : null,
    ]
      .filter(Boolean)
      .join(" · ");

    el.replaceChildren(dot, text);
    el.classList.toggle("warn", warn);
    el.classList.toggle("bad", !good && !warn);
    show(el);
  } catch {
    /* status line is optional */
  }
}

renderHistory();
loadMaintenance();
if (localStorage.getItem(HIDE_HINT_KEY)) {
  $("quality-hint").closest("p").textContent =
    "Files are stored on your server for 6 hours, then cleaned up automatically.";
}
