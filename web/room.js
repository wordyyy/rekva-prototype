const form = document.querySelector("#roomForm");
const statusLine = document.querySelector("#generationStatus");
const comparison = document.querySelector("#comparison");
const original = document.querySelector("#original");
const edited = document.querySelector("#edited");
const preview = document.querySelector("#editedPreview");
const download = document.querySelector("#download");
document.querySelector("#backToRepair").href = `index.html${location.search}`;
const submit = form.querySelector("button");
const limit = 10 * 1024 * 1024;
let originalUrl;
let resultUrl;

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const photo = document.querySelector("#photo").files[0];
  if (!photo || !["image/jpeg", "image/png"].includes(photo.type) || photo.size > limit) {
    statusLine.textContent = "Выберите JPG или PNG размером до 10 МиБ.";
    return;
  }
  if (!["127.0.0.1", "localhost"].includes(location.hostname)) {
    statusLine.textContent = "Для генерации откройте локальный MVP через Python-сервер с токеном Hugging Face.";
    return;
  }

  URL.revokeObjectURL(originalUrl);
  URL.revokeObjectURL(resultUrl);
  originalUrl = URL.createObjectURL(photo);
  original.src = originalUrl;
  comparison.hidden = false;
  preview.hidden = true;
  download.hidden = true;
  submit.disabled = true;
  statusLine.textContent = "Готовим вариант. Hugging Face может поставить запрос в очередь.";

  try {
    const preferences = new URLSearchParams(new FormData(form));
    const response = await fetch(`/api/room-edit?${preferences}`, {
      method: "POST",
      body: photo,
      headers: { "Content-Type": photo.type },
    });
    const contentType = response.headers.get("Content-Type") || "";
    if (!response.ok || !contentType.startsWith("image/png")) {
      throw new Error(contentType.startsWith("text/plain")
        ? await response.text()
        : "Запустите локальный MVP командой python3 mvp/ml/serve_mvp.py и повторите.");
    }

    resultUrl = URL.createObjectURL(await response.blob());
    edited.src = resultUrl;
    download.href = resultUrl;
    preview.hidden = false;
    download.hidden = false;
    statusLine.textContent = "Вариант готов. Сравните его с исходным фото.";
  } catch (error) {
    statusLine.textContent = error instanceof TypeError
      ? "Связь с сервером прервалась. Проверьте запуск MVP и повторите."
      : error.message;
  } finally {
    submit.disabled = false;
  }
});
