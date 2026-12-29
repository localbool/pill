// The page's words in the language the app is in (`script::failure_words`): none
// in English, which is written in the page.
const words = window.__pillFailureWords;
if (words) {
  document.documentElement.lang = words.lang;
  document.querySelector("h1").textContent = words.title;
  document.getElementById("again").textContent = words.again;
}

// The one thing this page can ask the app: start again. The answer comes once
// that start has ended; if it failed again this page is shown again, ready.
document.getElementById("again").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    await window.__TAURI_INTERNALS__.invoke("retry");
  } finally {
    button.disabled = false;
  }
});
