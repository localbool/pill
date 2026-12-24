// The calls `pdf.worker.ts` answers: `pill-pdf-wasm`'s exports, nothing else.

export const PDF_METHODS = ["engine_version", "inspect_pdf", "apply_pdf_ops", "diff_pdfs"] as const;

export type PdfMethod = (typeof PDF_METHODS)[number];
