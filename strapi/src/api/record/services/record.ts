"use strict";

const fs = require("fs/promises");
const path = require("path");
const vision = require("@google-cloud/vision");
const { factories } = require("@strapi/strapi");

function createVisionClient() {
  if (process.env.GOOGLE_APPLICATION_CREDENTIALS) {
    return new vision.ImageAnnotatorClient();
  }
  throw new Error(
    "Missing Google Vision credentials. Set GOOGLE_APPLICATION_CREDENTIALS or GOOGLE_VISION_CREDENTIALS_JSON.",
  );
}

async function readLocalUploadAsBuffer(file) {
  if (!file?.url) throw new Error("Upload file missing url");
  const localPath = path.join(strapi.dirs.static.public, file.url);
  return await fs.readFile(localPath);
}

function stripDiacritics(s: string) {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

function normalizeOcrText(input: string) {
  return stripDiacritics(input || "")
    .toUpperCase()
    .replace(/\s+/g, " ")
    .trim();
}

function findBestDate(text: string) {
  const dmy = [
    ...text.matchAll(
      /\b(0?[1-9]|[12]\d|3[01])[./-](0?[1-9]|1[0-2])[./-]((19|20)\d{2})\b/g,
    ),
  ].map((m) => m[0]);

  const ymd = [
    ...text.matchAll(
      /\b((19|20)\d{2})[./-](0?[1-9]|1[0-2])[./-](0?[1-9]|[12]\d|3[01])\b/g,
    ),
  ].map((m) => m[0]);

  return (dmy[0] || ymd[0]) ?? null;
}

function findDocumentNumber(text: string) {
  const anchors = [
    /(?:\bNR[ .]*BON\b|\bBON\b|\bBON FISCAL\b|\bNUMAR BON\b|\bNR[ .]*DOCUMENT\b)/,
    /(?:\bFACTURA\b|\bFACTURA NR\b|\bNR[ .]*FACTURA\b|\bSERIA\b)/,
    /(?:\bNYUGTA\b|\bNYUGTASZAM\b|\bBIZONYLATSZAM\b|\bBLOKK SZAMA\b|\bSORSZAM\b)/,
    /(?:\bSZAMLA\b|\bSZAMLA SZAMA\b|\bSZAMLA SORSZAMA\b)/,
  ];

  // caută expresii de forma "ANCHOR ... VALUE"
  for (const a of anchors) {
    const m = text.match(
      new RegExp(a.source + String.raw`\s*[:#\-]?\s*([A-Z0-9\/\-]{4,})`),
    );
    if (m?.[1]) return m[1];
  }

  // fallback: "NR: XXXXX"
  const nr = text.match(/\bNR[ .:]*([A-Z0-9\/\-]{4,})\b/);
  if (nr?.[1]) return nr[1];

  return null;
}

// Convertește "DD.MM.YYYY" etc. la "YYYY-MM-DD"
function toIsoDate(dateStr: string): string | null {
  if (!dateStr) return null;
  const s = dateStr.trim();

  const dmy = s.match(/^(\d{1,2})[./-](\d{1,2})[./-]((19|20)\d{2})$/);
  if (dmy) {
    const dd = dmy[1].padStart(2, "0");
    const mm = dmy[2].padStart(2, "0");
    const yyyy = dmy[3];
    return `${yyyy}-${mm}-${dd}`;
  }

  const ymd = s.match(/^((19|20)\d{2})[./-](\d{1,2})[./-](\d{1,2})$/);
  if (ymd) {
    const yyyy = ymd[1];
    const mm = ymd[3].padStart(2, "0");
    const dd = ymd[4].padStart(2, "0");
    return `${yyyy}-${mm}-${dd}`;
  }

  return null;
}

// Normalizează nr (scoate spații, puncte, prefixe)
function normalizeDocNo(s: string) {
  return (s || "")
    .toUpperCase()
    .replace(/\s+/g, "")
    .replace(/[.]/g, "")
    .replace(/^NR[:\-]?/i, "");
}

module.exports = factories.createCoreService(
  "api::record.record",
  ({ strapi }) => ({
    async extractFromReceiptPic(file) {
      const client = createVisionClient();
      const buffer = await readLocalUploadAsBuffer(file);

      const [result] = await client.textDetection({
        image: { content: buffer.toString("base64") },
      });

      const fullText =
        result?.fullTextAnnotation?.text ||
        result?.textAnnotations?.[0]?.description ||
        "";

      const normalized = normalizeOcrText(fullText);

      const docDateRaw = findBestDate(normalized);
      const docNoRaw = findDocumentNumber(normalized);

      return {
        rawText: fullText,
        docDateIso: docDateRaw ? toIsoDate(docDateRaw) : null,
        docNoNorm: docNoRaw ? normalizeDocNo(docNoRaw) : null,
      };
    },
  }),
);
