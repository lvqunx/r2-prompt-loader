import { app } from "../../../scripts/app.js";
import { api } from "../../../scripts/api.js";

const NODE_ID = "R2PromptLoader";
const API_BASE = "/r2-prompt-loader/api";

function getWidget(node, name) {
    for (const w of node.widgets || []) {
        if (w.name === name) return w;
    }
    return null;
}

function credsFrom(node) {
    return {
        endpoint: getWidget(node, "endpoint")?.value || "",
        access_key: getWidget(node, "access_key")?.value || "",
        secret_key: getWidget(node, "secret_key")?.value || "",
        bucket: getWidget(node, "bucket")?.value || "z-image-turbo",
    };
}

async function apiPost(route, body) {
    const resp = await api.fetchApi(`${API_BASE}/${route}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
    });
    if (!resp.ok) {
        const text = await resp.text();
        let msg = text;
        try { const j = JSON.parse(text); msg = j.error || j[0] || text; } catch (_) {}
        throw new Error(msg);
    }
    return resp.json();
}

function setOptions(widget, opts) {
    if (!widget) return;
    widget.options.values = opts;
    if (opts.length > 0) {
        if (!widget.value || !opts.includes(widget.value)) {
            widget.value = opts[0];
        }
    } else {
        widget.value = "";
    }
    if (widget.callback) widget.callback(widget.value);
}

app.registerExtension({
    name: "Comfy.R2PromptLoader",

    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== NODE_ID) return;

        const orig = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            const ret = orig?.apply(this, arguments);

            const dirW = getWidget(this, "directory");
            const fileW = getWidget(this, "file");
            const imgW = getWidget(this, "image_file");

            const doRefreshDirs = async () => {
                const d = credsFrom(this);
                d.directory = "";
                try {
                    setOptions(dirW, await apiPost("list_dirs", d));
                } catch (e) {
                    console.warn("R2 list_dirs:", e);
                    app.ui.dialog.show("List dirs failed: " + e.message);
                }
            };

            const doRefreshFiles = async () => {
                const d = credsFrom(this);
                d.directory = dirW?.value || "";
                try {
                    setOptions(fileW, await apiPost("list_txt", d));
                } catch (e) {
                    console.warn("R2 list_txt:", e);
                    app.ui.dialog.show("List files failed: " + e.message);
                }
            };

            let _galleryKeys = [];
            let _galleryStart = 0;
            let _galleryEnd = 0;
            let _galleryLoading = false;
            const BATCH = 8;

            async function _fetchBatch(node, batchKeys) {
                const cells = [];
                for (const key of batchKeys) {
                    const cell = document.createElement("div");
                    cell.style.cssText = "aspect-ratio:1;overflow:hidden;border-radius:3px;border:2px solid transparent;cursor:pointer;background:#2a2a2a;position:relative;";
                    cell.title = key;
                    const img = document.createElement("img");
                    img.style.cssText = "width:100%;height:100%;object-fit:cover;display:block;";
                    cell.appendChild(img);
                    cell._img = img;
                    cell.onclick = () => {
                        if (imgW) { imgW.value = key; if (imgW.callback) imgW.callback(key); }
                        delImgBtn.disabled = false;
                        galleryGrid.querySelectorAll(".r2-gal-sel").forEach(el => {
                            el.style.borderColor = "transparent";
                            el.classList.remove("r2-gal-sel");
                        });
                        cell.style.borderColor = "#4a6fa5";
                        cell.classList.add("r2-gal-sel");
                    };
                    const label = document.createElement("div");
                    label.textContent = key.split("/").pop();
                    label.style.cssText = "position:absolute;bottom:0;left:0;right:0;font-size:8px;background:rgba(0,0,0,0.7);color:#ccc;padding:1px 3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;";
                    cell.appendChild(label);
                    cells.push({ cell, key });
                }
                _status.textContent = `Fetching ${cells.length} thumbnails...`;
                const d = credsFrom(node);
                d.bucket = d.bucket || "z-image-turbo";
                const TIMEOUT_MS = 15000;
                const results = await Promise.allSettled(cells.map(({ key }) => {
                    const dd = {...d, key};
                    const ac = new AbortController();
                    const timer = setTimeout(() => ac.abort(), TIMEOUT_MS);
                    return api.fetchApi(`${API_BASE}/get_thumbnail`, {
                        method: "POST", headers: { "Content-Type": "application/json" },
                        body: JSON.stringify(dd), signal: ac.signal,
                    }).then(r => { clearTimeout(timer); return r.ok ? r.blob() : r.text().then(t => { throw new Error(t); }); });
                }));
                let ok = 0, fail = 0;
                for (let i = 0; i < cells.length; i++) {
                    const r = results[i];
                    if (r.status === "fulfilled") {
                        cells[i].cell._img.src = URL.createObjectURL(r.value);
                        ok++;
                    } else {
                        cells[i].cell._img.style.background = "#444";
                        console.warn("R2 get_image:", cells[i].key, r.reason?.message || r.reason);
                        fail++;
                    }
                }
                _status.textContent = `OK ${ok}/${cells.length}, fail ${fail}`;
                return cells;
            }

            function _updateLoadBtn() {
                const total = _galleryKeys.length;
                if (total === 0) {
                    loadMoreBtn.textContent = "No images";
                    loadMoreBtn.disabled = true;
                    showPrevBtn();
                    return;
                }
                const loaded = _galleryEnd - _galleryStart;
                if (loaded >= total) {
                    loadMoreBtn.textContent = `All ${total} images`;
                    loadMoreBtn.disabled = true;
                } else {
                    loadMoreBtn.textContent = `Showing ${loaded}/${total}`;
                    loadMoreBtn.disabled = false;
                }
                showPrevBtn();
            }

            const loadPrevBatch = async () => {
                if (_galleryLoading || _galleryStart <= 0) return;
                _galleryLoading = true;
                const node = this;
                const start = Math.max(0, _galleryStart - BATCH);
                const batch = _galleryKeys.slice(start, _galleryStart);
                const cells = await _fetchBatch(node, batch);
                const prevScrollH = galleryRoot.scrollHeight;
                galleryGrid.prepend(...cells.map(c => c.cell));
                _galleryStart = start;
                galleryRoot.scrollTop += galleryRoot.scrollHeight - prevScrollH;
                _updateLoadBtn();
                _galleryLoading = false;
                if (galleryRoot.scrollTop < 100) loadPrevBatch();
            };

            const loadNextBatch = async () => {
                if (_galleryLoading || _galleryEnd >= _galleryKeys.length) return;
                _galleryLoading = true;
                const node = this;
                const batch = _galleryKeys.slice(_galleryEnd, _galleryEnd + BATCH);
                const cells = await _fetchBatch(node, batch);
                cells.forEach(c => galleryGrid.appendChild(c.cell));
                _galleryEnd += cells.length;
                _updateLoadBtn();
                _galleryLoading = false;
                const selKey = imgW?.value || "";
                for (const { cell, key } of cells) {
                    if (key === selKey) { cell.scrollIntoView({ block: "nearest" }); break; }
                }
                if (galleryRoot.scrollHeight - galleryRoot.scrollTop - galleryRoot.clientHeight < 200) {
                    loadNextBatch();
                }
            };

            const populateGallery = async (keys) => {
                _galleryKeys = keys;
                const curKey = imgW?.value || "";
                const idx = curKey ? keys.indexOf(curKey) : -1;
                _galleryStart = idx >= 0 ? Math.floor(idx / BATCH) * BATCH : 0;
                _galleryEnd = _galleryStart;
                _galleryLoading = false;
                galleryGrid.innerHTML = "";
                galleryWrapper.style.display = keys.length > 0 ? "block" : "none";
                loadMoreBtn.textContent = keys.length > 0 ? `Loading... (0/${keys.length})` : "No images";
                loadMoreBtn.disabled = true;
                delImgBtn.disabled = !(curKey && keys.includes(curKey));
                if (keys.length > 0) {
                    await loadNextBatch();
                    if (_galleryStart > 0) await loadPrevBatch();
                }
                showPrevBtn();
            };

            let _refreshImagesLock = false;

            const doRefreshImages = async () => {
                if (_refreshImagesLock) return;
                _refreshImagesLock = true;
                const d = credsFrom(this);
                d.directory = "";
                try {
                    const keys = await apiPost("list_images", d);
                    setOptions(imgW, keys);
                    await populateGallery(keys);
                } catch (e) {
                    console.warn("R2 list_images:", e);
                    app.ui.dialog.show("List images failed: " + e.message);
                } finally {
                    _refreshImagesLock = false;
                }
            };
            
            const doTest = async () => {
                try {
                    const r = await apiPost("test", credsFrom(this));
                    if (r && r[0] === "OK") {
                        app.ui.dialog.show("R2 OK");
                        await doRefreshDirs();
                        await doRefreshFiles();
                        await doRefreshImages();
                    } else {
                        app.ui.dialog.show("R2 FAIL: " + (r?.error || "?"));
                    }
                } catch (e) {
                    app.ui.dialog.show("R2 ERR: " + e.message);
                }
            };
            
            if (dirW) {
                const cb = dirW.callback;
                dirW.callback = function (v) {
                    cb?.(v);
                    doRefreshFiles();
                    doRefreshImages();
                };
            }

            if (imgW) {
                const cb = imgW.callback;
                imgW.callback = async function (v) {
                    cb?.(v);
                    const cell = galleryGrid.querySelector(`[title="${CSS.escape(v)}"]`);
                    if (cell) {
                        cell.scrollIntoView({ block: "nearest" });
                        return;
                    }
                    const keys = _galleryKeys;
                    const idx = keys.indexOf(v);
                    if (idx < 0) return;
                    _galleryStart = Math.floor(idx / BATCH) * BATCH;
                    _galleryEnd = _galleryStart;
                    galleryGrid.innerHTML = "";
                    loadMoreBtn.textContent = `Loading... (0/${keys.length})`;
                    loadMoreBtn.disabled = true;
                    await loadNextBatch();
                    if (_galleryStart > 0) await loadPrevBatch();
                    showPrevBtn();
                };
            }

            const loginW = this.addWidget("button", "登录", null, () => {
                doTest();
            });
            const loginIdx = this.widgets.indexOf(loginW);
            if (loginIdx > 4) {
                this.widgets.splice(loginIdx, 1);
                this.widgets.splice(4, 0, loginW);
            }

            const doDelete = async () => {
                const file = fileW?.value || "";
                if (!file) {
                    app.ui.dialog.show("No file selected");
                    return;
                }
                if (!confirm("Delete " + file + "?")) return;
                const d = credsFrom(this);
                d.file_key = file;
                try {
                    await apiPost("delete_txt", d);
                    app.ui.dialog.show("Deleted: " + file);
                    if (fileW) {
                        fileW.value = "";
                        fileW.options.values = [];
                    }
                    doRefreshFiles();
                } catch (e) {
                    app.ui.dialog.show("Delete failed: " + e.message);
                }
            };

            const doWrite = async () => {
                const d = credsFrom(this);
                const textW = getWidget(this, "text_to_save");
                const nameW = getWidget(this, "save_filename");
                const text = textW?.value || "";
                if (!text) {
                    app.ui.dialog.show("Text to Save is empty");
                    return;
                }
                let fileKey = nameW?.value || "";
                if (!fileKey) {
                    const now = new Date();
                    const pad = (n) => String(n).padStart(2, "0");
                    const ts = now.getFullYear() + pad(now.getMonth()+1) + pad(now.getDate())
                        + "_" + pad(now.getHours()) + pad(now.getMinutes()) + pad(now.getSeconds());
                    fileKey = (dirW?.value || "prompts/") + "prompt_" + ts + ".txt";
                }
                d.file_key = fileKey;
                d.content = text;
                try {
                    await apiPost("write_txt", d);
                    app.ui.dialog.show("Saved: " + fileKey);
                    doRefreshFiles();
                } catch (e) {
                    app.ui.dialog.show("Save failed: " + e.message);
                }
            };

            const writeW = this.addWidget("button", "写入", null, () => {
                doWrite();
            });
            const delW = this.addWidget("button", "删除", null, () => {
                doDelete();
            });
            const saveFilenameW_pos = this.widgets.indexOf(getWidget(this, "save_filename"));
            const writeIdx = this.widgets.indexOf(writeW);
            if (writeIdx > saveFilenameW_pos) {
                this.widgets.splice(writeIdx, 1);
                this.widgets.splice(saveFilenameW_pos + 1, 0, writeW);
                const delIdx = this.widgets.indexOf(delW);
                this.widgets.splice(delIdx, 1);
                this.widgets.splice(saveFilenameW_pos + 2, 0, delW);
            }

            const galleryWrapper = document.createElement("div");
            galleryWrapper.style.cssText = "width:100%;display:none;";

            const galleryRoot = document.createElement("div");
            galleryRoot.style.cssText = "width:100%;overflow-y:auto;background:#1a1a1a;border:1px solid #333;border-radius:4px;padding:3px;box-sizing:border-box;";
            galleryWrapper.appendChild(galleryRoot);

            const galleryGrid = document.createElement("div");
            galleryGrid.style.cssText = "display:grid;grid-template-columns:repeat(4,1fr);gap:3px;";
            galleryRoot.appendChild(galleryGrid);

            let _prevBtn = null;
            const showPrevBtn = () => {
                if (!_prevBtn) {
                    _prevBtn = document.createElement("div");
                    _prevBtn.textContent = "\u25B2 Load previous";
                    _prevBtn.style.cssText = "width:100%;padding:4px;font-size:10px;cursor:pointer;text-align:center;border:1px solid #555;border-radius:3px;background:#2a2a2a;color:#aaa;margin-bottom:2px;box-sizing:border-box;";
                    _prevBtn.onclick = loadPrevBatch;
                    galleryGrid.parentNode.insertBefore(_prevBtn, galleryGrid);
                }
                _prevBtn.style.display = _galleryStart > 0 ? "block" : "none";
            };

            galleryRoot.onscroll = () => {
                if (_galleryLoading) return;
                if (galleryRoot.scrollTop < 100) loadPrevBatch();
                if (galleryRoot.scrollHeight - galleryRoot.scrollTop - galleryRoot.clientHeight < 200) loadNextBatch();
            };

            const loadMoreBtn = document.createElement("button");
            loadMoreBtn.textContent = "Gallery";
            loadMoreBtn.style.cssText = "width:100%;padding:2px;margin-top:2px;font-size:10px;cursor:pointer;border:1px solid #555;border-radius:3px;background:#2a2a2a;color:#aaa;";
            loadMoreBtn.onclick = loadNextBatch;
            galleryRoot.appendChild(loadMoreBtn);

            const _status = document.createElement("div");
            _status.style.cssText = "font-size:9px;color:#888;padding:2px;display:none;";
            galleryRoot.appendChild(_status);

            const delImgBtn = document.createElement("button");
            delImgBtn.textContent = "删图";
            delImgBtn.style.cssText = "width:100%;padding:2px;margin-top:2px;font-size:10px;cursor:pointer;border:1px solid #a33;border-radius:3px;background:#3a1a1a;color:#e55;font-weight:bold;box-sizing:border-box;";
            delImgBtn.title = "Delete selected image from R2";
            delImgBtn.disabled = true;
            galleryWrapper.appendChild(delImgBtn);

            const doDeleteImage = async () => {
                const key = imgW?.value || "";
                if (!key) {
                    app.ui.dialog.show("No image selected");
                    return;
                }
                if (!confirm(`Delete "${key}" from R2?`)) return;
                const d = credsFrom(this);
                d.key = key;
                try {
                    await apiPost("delete_image", d);
                    const idx = _galleryKeys.indexOf(key);
                    if (idx >= 0) _galleryKeys.splice(idx, 1);
                    const cell = galleryGrid.querySelector(`[title="${CSS.escape(key)}"]`);
                    if (cell) cell.remove();
                    if (_galleryEnd > _galleryKeys.length) _galleryEnd = _galleryKeys.length;
                    if (imgW) {
                        const opts = imgW.options?.values || [];
                        const oi = opts.indexOf(key);
                        if (oi >= 0) opts.splice(oi, 1);
                        if (imgW.value === key) {
                            imgW.value = opts.length > 0 ? opts[Math.min(oi, opts.length - 1)] : "";
                        }
                        if (imgW.callback) imgW.callback(imgW.value);
                    }
                    delImgBtn.disabled = !(imgW?.value && _galleryKeys.includes(imgW.value));
                    _updateLoadBtn();
                    if (_galleryKeys.length === 0) galleryWrapper.style.display = "none";
                } catch (e) {
                    app.ui.dialog.show("Delete image failed: " + e.message);
                }
            };
            delImgBtn.onclick = doDeleteImage;

            const saveImageBtn = document.createElement("button");
            saveImageBtn.textContent = "存图";
            saveImageBtn.style.cssText = "width:100%;padding:2px;margin-top:2px;font-size:10px;cursor:pointer;border:1px solid #369;border-radius:3px;background:#1a2a4a;color:#6af;font-weight:bold;box-sizing:border-box;";
            saveImageBtn.title = "Re-run workflow to upload connected image to R2";
            let _pendingSave = false;
            const onStatus = (e) => {
                if (!_pendingSave) return;
                const qr = e.detail?.status?.exec_info?.queue_remaining;
                if (qr !== undefined && qr <= 0) {
                    _pendingSave = false;
                    doRefreshImages();
                }
            };
            api.addEventListener("status", onStatus);

            saveImageBtn.onclick = async () => {
                saveImageBtn.textContent = "队列中...";
                saveImageBtn.disabled = true;
                try {
                    await app.queuePrompt(1);
                    app.ui.dialog.show("已加入队列，执行完成后自动保存到 R2");
                    _pendingSave = true;
                } catch (e) {
                    app.ui.dialog.show("加入队列失败: " + e.message);
                }
                saveImageBtn.textContent = "存图";
                saveImageBtn.disabled = false;
            };
            galleryWrapper.appendChild(saveImageBtn);

            const tryAppend = () => {
                const de = dirW?.inputEl?.parentNode;
                const fe = fileW?.inputEl?.parentNode;
                if (de && fe) {
                    const b1 = document.createElement("button");
                    b1.textContent = "\u21BB Dir";
                    b1.style.cssText = "font-size:10px;padding:1px 5px;margin-left:4px;cursor:pointer;border:1px solid #666;border-radius:3px;background:#3a3a3a;color:#ccc;";
                    b1.title = "List directories";
                    b1.onclick = doRefreshDirs;
                    de.appendChild(b1);

                    const b2 = document.createElement("button");
                    b2.textContent = "\u21BB Files";
                    b2.style.cssText = "font-size:10px;padding:1px 5px;margin-left:4px;cursor:pointer;border:1px solid #666;border-radius:3px;background:#3a3a3a;color:#ccc;";
                    b2.title = "List .txt files";
                    b2.onclick = doRefreshFiles;
                    fe.appendChild(b2);
                } else {
                    setTimeout(tryAppend, 150);
                }
            };
            tryAppend();

            this.addDOMWidget("image_gallery", "custom", galleryWrapper, {
                serialize: false,
                hideOnZoom: false,
            });

            const updateGalleryHeight = () => {
                const nodeH = this.size?.[1] || 500;
                let widgetH = 35;
                for (const w of this.widgets || []) {
                    if (w.name === "image_gallery") continue;
                    widgetH += w.computeSize?.()?.[1] || 28;
                }
                const avail = Math.max(80, nodeH - widgetH - 20);
                galleryRoot.style.maxHeight = `${avail}px`;
            };
            this._galleryRoot = galleryRoot;
            this._updateGalleryHeight = updateGalleryHeight;
            requestAnimationFrame(updateGalleryHeight);

            return ret;
        };

        const origOnResize = nodeType.prototype.onResize;
        nodeType.prototype.onResize = function (size) {
            origOnResize?.apply(this, arguments);
            this._updateGalleryHeight?.();
        };
    },
});
