// Safari's preprocessing for "Share to Pill" (NSExtensionJavaScriptPreprocessingFile): hands the share extension the
// page's address, its title and any text selected on it, nothing else. It runs only when the person shares a page to
// Pill, and changes nothing on the page (finalize is a no-op).
var ExtensionPreprocessingJS = {
  run: function (args) {
    var selection = "";
    try {
      selection = String(window.getSelection ? window.getSelection() : "");
    } catch (e) {
      selection = "";
    }
    args.completionFunction({ url: String(document.URL || ""), title: String(document.title || ""), selection: selection });
  },
  finalize: function () {},
};
