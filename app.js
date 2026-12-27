const $ = (id) => document.getElementById(id);
let paragraphs = [];
let currentIndex = 0;
let currentBook = "";
let touchStartX = null;
let toastTimer;

function toast(message) {
  const el = $("toast");
  el.textContent = message;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2600);
}
function cleanText(node) {
  return (node.textContent || "").replace(/\u00a0/g, " ").replace(/[ \t]+\n/g, "\n").replace(/\s+/g, " ").trim();
}
function resolvePath(base, relative) {
  const parts = (base + relative).split("/");
  const out = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") out.pop(); else out.push(part);
  }
  return out.join("/");
}
async function importEpub(file) {
  if (!window.JSZip) throw new Error("Não foi possível carregar o leitor de arquivos EPUB. Verifique sua conexão e tente novamente.");
  const zip = await JSZip.loadAsync(file);
  const containerFile = zip.file("META-INF/container.xml");
  if (!containerFile) throw new Error("Este arquivo não parece ser um EPUB válido.");
  const containerXml = new DOMParser().parseFromString(await containerFile.async("text"), "application/xml");
  const rootfile = containerXml.getElementsByTagName("rootfile")[0];
  const opfPath = rootfile?.getAttribute("full-path");
  if (!opfPath) throw new Error("Não foi possível localizar o conteúdo do EPUB.");
  const opfFile = zip.file(opfPath);
  if (!opfFile) throw new Error("Arquivo OPF não encontrado.");
  const opf = new DOMParser().parseFromString(await opfFile.async("text"), "application/xml");
  const opfDir = opfPath.includes("/") ? opfPath.slice(0, opfPath.lastIndexOf("/") + 1) : "";
  const manifest = new Map();
  for (const item of Array.from(opf.getElementsByTagName("item"))) {
    manifest.set(item.getAttribute("id"), item.getAttribute("href"));
  }
  const titleNode = opf.getElementsByTagName("dc:title")[0];
  currentBook = titleNode?.textContent?.trim() || file.name.replace(/\.epub$/i, "");
  const spine = Array.from(opf.getElementsByTagName("itemref"));
  const found = [];
  for (const ref of spine) {
    const href = manifest.get(ref.getAttribute("idref"));
    if (!href) continue;
    const path = resolvePath(opfDir, decodeURIComponent(href.split("#")[0]));
    const entry = zip.file(path);
    if (!entry) continue;
    const doc = new DOMParser().parseFromString(await entry.async("text"), "text/html");
    const chapterName = doc.querySelector("h1, h2, title")?.textContent?.trim() || "";
    let nodes = Array.from(doc.querySelectorAll("p"));
    if (!nodes.length) {
      nodes = Array.from(doc.body?.children || []).filter(n => ["DIV","SECTION","BLOCKQUOTE"].includes(n.tagName));
    }
    for (const node of nodes) {
      const text = cleanText(node);
      if (text) found.push({ text, chapter: chapterName });
    }
  }
  if (!found.length) throw new Error("Não encontrei parágrafos neste EPUB. O formato pode usar uma estrutura não compatível com esta primeira versão.");
  paragraphs = found;
  currentIndex = 0;
  $("bookTitle").textContent = currentBook;
  $("recentBook").textContent = currentBook + " — " + paragraphs.length + " parágrafos";
  $("emptyState").hidden = true;
  $("paragraph").hidden = false;
  render();
  toast(`Livro importado: ${paragraphs.length} parágrafos.`);
}
function render() {
  if (!paragraphs.length) return;
  const item = paragraphs[currentIndex];
  $("paragraph").textContent = item.text;
  $("chapterTitle").textContent = item.chapter || "Leitura";
  $("progressText").textContent = `${currentIndex + 1} / ${paragraphs.length}`;
  $("progressBar").style.width = `${((currentIndex + 1) / paragraphs.length) * 100}%`;
  $("prevBtn").disabled = currentIndex === 0;
  $("nextBtn").disabled = currentIndex === paragraphs.length - 1;
  $("reader").scrollTop = 0;
  $("paragraph").scrollTop = 0;
  try { localStorage.setItem("epubReaderProgress", JSON.stringify({ name: currentBook, index: currentIndex })); } catch {}
}
function move(delta) {
  if (!paragraphs.length) return;
  const next = Math.max(0, Math.min(paragraphs.length - 1, currentIndex + delta));
  if (next !== currentIndex) { currentIndex = next; render(); }
}
function openPicker() { $("fileInput").click(); }

$("openFileBtn").addEventListener("click", openPicker);
$("panelOpenBtn").addEventListener("click", openPicker);
$("fileInput").addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  try { await importEpub(file); $("libraryPanel").hidden = true; }
  catch (err) { toast(err.message || "Não foi possível abrir este EPUB."); }
  e.target.value = "";
});
$("prevBtn").addEventListener("click", () => move(-1));
$("nextBtn").addEventListener("click", () => move(1));
$("libraryBtn").addEventListener("click", () => $("libraryPanel").hidden = false);
$("settingsBtn").addEventListener("click", () => $("settingsPanel").hidden = false);
document.querySelectorAll("[data-close]").forEach(btn => btn.addEventListener("click", () => $(btn.dataset.close).hidden = true));
$("fontSize").addEventListener("input", e => {
  document.documentElement.style.setProperty("--font-size", `${e.target.value}px`);
  $("fontSizeValue").textContent = `${e.target.value} px`;
});
$("lineHeight").addEventListener("input", e => {
  const v = Number(e.target.value) / 100;
  document.documentElement.style.setProperty("--line-height", v);
  $("lineHeightValue").textContent = v.toFixed(2).replace(".", ",");
});
$("fontFamily").addEventListener("change", e => document.documentElement.style.setProperty("--reader-font", e.target.value));
document.addEventListener("keydown", e => {
  if (e.key === "ArrowRight" || e.key === " " || e.key === "PageDown") { e.preventDefault(); move(1); }
  if (e.key === "ArrowLeft" || e.key === "PageUp") { e.preventDefault(); move(-1); }
});
$("reader").addEventListener("touchstart", e => { touchStartX = e.changedTouches[0].screenX; }, { passive: true });
$("reader").addEventListener("touchend", e => {
  if (touchStartX === null) return;
  const dx = e.changedTouches[0].screenX - touchStartX;
  if (Math.abs(dx) > 55) move(dx < 0 ? 1 : -1);
  touchStartX = null;
}, { passive: true });

if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
  window.addEventListener("load", () => navigator.serviceWorker.register("./sw.js").catch(() => {}));
}
