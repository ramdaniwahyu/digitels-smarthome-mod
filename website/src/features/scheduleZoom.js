export function renderScheduleImage({ image, title, escapeHtml, icon }) {
  if (!image) return "";
  return `
    <button class="schedule-preview" type="button" data-schedule-zoom-open aria-label="Perbesar ${escapeHtml(title)}">
      <img class="schedule-image" src="${escapeHtml(image)}" alt="${escapeHtml(title)}">
      <span class="schedule-zoom-hint">${icon("zoom_in")}Perbesar jadwal</span>
    </button>
    <p class="empty-state" data-schedule-image-error hidden>Gambar jadwal tidak dapat dimuat.</p>
  `;
}

export function bindScheduleZoom(root) {
  const trigger = root.querySelector("[data-schedule-zoom-open]");
  const preview = trigger?.querySelector("img");
  if (!preview) return;

  const showPreviewError = () => {
    trigger.hidden = true;
    root.querySelector("[data-schedule-image-error]").hidden = false;
  };
  preview.addEventListener("error", showPreviewError);
  if (preview.complete && !preview.naturalWidth) showPreviewError();

  trigger.addEventListener("click", () => {
    const dialog = document.createElement("dialog");
    dialog.className = "schedule-zoom-dialog";
    dialog.dataset.scheduleZoomDialog = "";
    dialog.setAttribute("aria-labelledby", "schedule-zoom-title");
    dialog.innerHTML = `
      <div class="schedule-zoom-header">
        <h2 id="schedule-zoom-title">Jadwal Operasional</h2>
        <button class="btn-secondary" type="button" data-schedule-close>Tutup</button>
      </div>
      <div class="schedule-zoom-controls" aria-label="Kontrol perbesaran">
        <button class="btn-secondary" type="button" data-schedule-zoom-out aria-label="Perkecil jadwal">−</button>
        <output data-schedule-zoom-level aria-live="polite">100%</output>
        <button class="btn-secondary" type="button" data-schedule-zoom-in aria-label="Perbesar jadwal">+</button>
        <button class="btn-secondary" type="button" data-schedule-zoom-reset>Reset</button>
        <span>Gunakan tombol zoom dan geser gambar untuk melihat bagian lain.</span>
      </div>
      <div class="schedule-zoom-viewport" data-schedule-viewport tabindex="0" aria-label="Gambar jadwal, geser untuk melihat bagian lain">
        <img class="schedule-zoom-image" alt="">
        <p class="empty-state" data-schedule-zoom-error hidden>Gambar jadwal tidak dapat dimuat.</p>
      </div>
    `;
    const image = dialog.querySelector(".schedule-zoom-image");
    const viewport = dialog.querySelector("[data-schedule-viewport]");
    const level = dialog.querySelector("[data-schedule-zoom-level]");
    const zoomOut = dialog.querySelector("[data-schedule-zoom-out]");
    const zoomIn = dialog.querySelector("[data-schedule-zoom-in]");
    const reset = dialog.querySelector("[data-schedule-zoom-reset]");
    let zoom = 100;

    const setZoom = (value) => {
      const next = Math.min(400, Math.max(100, value));
      const centerX = (viewport.scrollLeft + viewport.clientWidth / 2) / zoom;
      const centerY = (viewport.scrollTop + viewport.clientHeight / 2) / zoom;
      zoom = next;
      image.style.width = `${zoom}%`;
      viewport.scrollLeft = centerX * zoom - viewport.clientWidth / 2;
      viewport.scrollTop = centerY * zoom - viewport.clientHeight / 2;
      level.textContent = `${zoom}%`;
      zoomOut.disabled = zoom === 100;
      zoomIn.disabled = zoom === 400;
      reset.disabled = zoom === 100;
    };

    image.addEventListener("error", () => {
      image.hidden = true;
      dialog.querySelector("[data-schedule-zoom-error]").hidden = false;
      zoomOut.disabled = true;
      zoomIn.disabled = true;
      reset.disabled = true;
    });
    zoomOut.addEventListener("click", () => setZoom(zoom - 50));
    zoomIn.addEventListener("click", () => setZoom(zoom + 50));
    reset.addEventListener("click", () => setZoom(100));
    dialog.querySelector("[data-schedule-close]").addEventListener("click", () => dialog.close());
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) dialog.close();
    });
    dialog.addEventListener("close", () => {
      dialog.remove();
      root.querySelector("[data-schedule-zoom-open]")?.focus({ preventScroll: true });
    });
    image.src = preview.currentSrc || preview.src;
    image.alt = preview.alt;
    document.body.append(dialog);
    setZoom(100);
    dialog.showModal();
  });
}
