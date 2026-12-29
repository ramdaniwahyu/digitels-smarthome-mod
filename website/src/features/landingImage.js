function readDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error || new Error("Gagal membaca gambar."));
    reader.onabort = () => reject(new Error("Pembacaan gambar dibatalkan."));
    reader.readAsDataURL(file);
  });
}

export async function landingImageDataUrl(file, maxBytes, maxSide) {
  if (!file.type.startsWith("image/")) throw new Error(`File "${file.name}" bukan gambar.`);
  if (file.size <= maxBytes) return readDataUrl(file);

  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error(`Gambar "${file.name}" tidak dapat dibaca oleh browser.`));
      image.src = url;
    });
    const scale = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Browser tidak dapat memproses gambar.");
    for (let attempt = 0; attempt < 8; attempt += 1) {
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const quality = Math.max(0.45, 0.85 - attempt * 0.08);
      const blob = await new Promise((resolve, reject) => {
        canvas.toBlob((result) => result ? resolve(result) : reject(new Error("Kompresi gambar gagal.")), "image/jpeg", quality);
      });
      if (blob.size <= maxBytes) return readDataUrl(blob);
      canvas.width = Math.max(1, Math.round(canvas.width * 0.8));
      canvas.height = Math.max(1, Math.round(canvas.height * 0.8));
    }
    throw new Error(`Gambar "${file.name}" tidak dapat dikompres hingga ukuran yang dibutuhkan.`);
  } finally {
    URL.revokeObjectURL(url);
  }
}
