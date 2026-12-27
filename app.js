const $ = (id) => document.getElementById(id);
let paragraphs = [];
let chapters = [];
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
function getTocTitles(zip, manifest, opfDir) {
  return (async () => {
    const titles = new Map();
    const navItem = [...manifest.values()].find(item => (item.properties || "").split(/\s+/).includes("nav"));
    if (navItem) {
      const navPath = resolvePath(opfDir, decodeURIComponent(navItem.href.split("#")[0]));
      const navFile = zip.file(navPath);
      if (navFile) {
        const doc = new DOMParser().parseFromString(await navFile.async("text"), "text/html");
        const links = [...doc.querySelectorAll("a[href]")];
        for (const link of links) {
          const href = link.getAttribute("href");
          if (!href) continue;
          const path = resolvePath(navPath.includes("/") ? navPath.slice(0, navPath.lastIndexOf("/") + 1) : "", decodeURIComponent(href.split("#")[0]));
          const label = cleanText(link);
          if (path && label && !titles.has(path)) titles.set(path, label);
        }
      }
    }
    if (!titles.size) {
      const ncxItem = [...manifest.values()].find(item => /\.ncx(?:$|\?)/i.test(item.href || ""));
      if (ncxItem) {
        const ncxPath = resolvePath(opfDir, decodeURIComponent(ncxItem.href.split("#")[0]));
        const ncxFile = zip.file(ncxPath);
        if (ncxFile) {
          const doc = new DOMParser().parseFromString(await ncxFile.async("text"), "application/xml");
          for (const point of [...doc.getElementsByTagName("navPoint")]) {
            const label = cleanText(point.getElementsByTagName("text")[0] || document.createElement("span"));
            const src = point.getElementsByTagName("content")[0]?.getAttribute("src");
            if (!src || !label) continue;
            const path = resolvePath(ncxPath.includes("/") ? ncxPath.slice(0, ncxPath.lastIndexOf("/") + 1) : "", decodeURIComponent(src.split("#")[0]));
            if (!titles.has(path)) titles.set(path, label);
          }
        }
      }
    }
    return titles;
  })();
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
  for (const item of [...opf.getElementsByTagName("item")]) {
    manifest.set(item.getAttribute("id"), {
      href: item.getAttribute("href"),
      properties: item.getAttribute("properties") || ""
    });
  }
  const titleNode = opf.getElementsByTagName("dc:title")[0];
  currentBook = titleNode?.textContent?.trim() || file.name.replace(/\.epub$/i, "");
  const tocTitles = await getTocTitles(zip, manifest, opfDir);
  const spine = [...opf.getElementsByTagName("itemref")];
  const found = [];
  let chapterSequence = 0;

  for (const ref of spine) {
    const item = manifest.get(ref.getAttribute("idref"));
    if (!item?.href) continue;
    const path = resolvePath(opfDir, decodeURIComponent(item.href.split("#")[0]));
    const entry = zip.file(path);
    if (!entry) continue;
    const doc = new DOMParser().parseFromString(await entry.async("text"), "text/html");
    const tocTitle = tocTitles.get(path) || "";
    const docTitle = cleanText(doc.querySelector("title") || document.createElement("span"));
    const initialTitle = tocTitle || doc.querySelector("h1, h2, h3")?.textContent?.trim() || (docTitle && docTitle !== currentBook ? docTitle : "");
    let activeTitle = initialTitle;
    let activeChapterId = null;
    const contentNodes = [...doc.querySelectorAll("h1, h2, h3, p, blockquote")].filter(
      node => !(node.tagName === "BLOCKQUOTE" && node.querySelector("p"))
    );

    for (const node of contentNodes) {
      if (/^H[1-3]$/.test(node.tagName)) {
        const heading = cleanText(node);
        if (heading) {
          activeTitle = heading;
          activeChapterId = null;
        }
        continue;
      }
      const text = cleanText(node);
      if (!text) continue;
      if (activeChapterId === null) {
        chapterSequence += 1;
        activeChapterId = `chapter-${chapterSequence}`;
      }
      found.push({ text, chapter: activeTitle || `Capítulo ${chapterSequence}`, chapterId: activeChapterId });
    }

    // Alguns EPUBs não usam tags de parágrafo convencionais.
    if (!contentNodes.length) {
      const fallbackNodes = [...(doc.body?.children || [])].filter(n => ["DIV", "SECTION"].includes(n.tagName));
      for (const node of fallbackNodes) {
        const text = cleanText(node);
        if (!text) continue;
        if (activeChapterId === null) {
          chapterSequence += 1;
          activeChapterId = `chapter-${chapterSequence}`;
        }
        found.push({ text, chapter: activeTitle || `Capítulo ${chapterSequence}`, chapterId: activeChapterId });
      }
    }
  }
  if (!found.length) throw new Error("Não encontrei parágrafos neste EPUB. O formato pode usar uma estrutura não compatível com esta primeira versão.");

  // Agrupa capítulos na ordem em que aparecem no livro.
  const chapterMap = new Map();
  found.forEach((item, index) => {
    if (!chapterMap.has(item.chapterId)) {
      chapterMap.set(item.chapterId, { id: item.chapterId, title: item.chapter, start: index, count: 0 });
    }
    chapterMap.get(item.chapterId).count += 1;
  });
  paragraphs = found;
  chapters = [...chapterMap.values()];
  currentIndex = 0;
  $("bookTitle").textContent = currentBook;
  $("recentBook").textContent = `${currentBook} — ${chapters.length} capítulos`;
  $("emptyState").hidden = true;
  $("paragraph").hidden = false;
  render();
  toast(`Livro importado: ${chapters.length} capítulos.`);
}
function getCurrentChapter() {
  return chapters.find(ch => currentIndex >= ch.start && currentIndex < ch.start + ch.count) || chapters[0];
}
function render() {
  if (!paragraphs.length) return;
  const item = paragraphs[currentIndex];
  const chapter = getCurrentChapter();
  const chapterIndex = chapters.indexOf(chapter);
  const paragraphInChapter = currentIndex - chapter.start + 1;
  $("paragraph").textContent = item.text;
  $("chapterTitle").textContent = chapter.title || `Capítulo ${chapterIndex + 1}`;
  $("progressText").textContent = `Capítulo ${chapterIndex + 1} de ${chapters.length} · parágrafo ${paragraphInChapter} de ${chapter.count}`;
  $("progressBar").style.width = `${((currentIndex + 1) / paragraphs.length) * 100}%`;
  $("prevBtn").disabled = currentIndex === 0;
  $("nextBtn").disabled = currentIndex === paragraphs.length - 1;
  $("reader").scrollTop = 0;
  $("paragraph").scrollTop = 0;
  try { localStorage.setItem("epubReaderProgress", JSON.stringify({ name: currentBook, index: currentIndex, chapter: chapterIndex + 1 })); } catch {}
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
