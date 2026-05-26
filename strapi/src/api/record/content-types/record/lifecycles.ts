import type { Core } from "@strapi/strapi";
import { getOpenAI } from "../../../../utils/openai";
import { errors } from "@strapi/utils";

const { ApplicationError } = errors;

type Extracted = {
  hasReceipt: boolean;
  receiptNo: string | null;
  receiptDate: string | null;
  receiptTime: string | null;
  sellerId: string | null;
  extractedReceiptItems: string | null;
  extractedExtraChance: boolean;
};

function digitsOnly(v: unknown) {
  return String(v ?? "").replace(/\D+/g, "");
}

function normEmail(v: unknown) {
  return String(v ?? "").trim().toLowerCase();
}

function normPhone(v: unknown) {
  return digitsOnly(v);
}

function normSellerId(v: unknown) {
  return String(v ?? "")
      .toUpperCase()
      .replace(/\s+/g, "")
      .replace(/[^A-Z0-9]/g, "");
}

function toISODateOnly(value: unknown): string | null {
  if (!value) return null;

  if (value instanceof Date) {
    if (isNaN(value.getTime())) return null;
    return value.toISOString().slice(0, 10);
  }

  if (typeof value === "string") {
    const s = value.trim();
    const firstPart = s.split(/\s+/)[0];

    let m = firstPart.match(/^(\d{4}-\d{2}-\d{2})$/);
    if (m) return m[1];

    m = firstPart.match(/^(\d{4})[.\-\/](\d{2})[.\-\/](\d{2})$/);
    if (m) return `${m[1]}-${m[2]}-${m[3]}`;

    m = firstPart.match(/^(\d{2})[.\-\/](\d{2})[.\-\/](\d{4})$/);
    if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  }

  return null;
}

function normalizeTime(value: unknown): string | null {
  if (!value) return null;

  const s = String(value).trim();
  const m = s.match(
      /\b([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?(?:\.(\d{1,3}))?\b/,
  );
  if (!m) return null;

  const hh = m[1];
  const mm = m[2];
  const ss = m[3] ?? "00";
  const ms = (m[4] ?? "0").padEnd(3, "0").slice(0, 3);

  return `${hh}:${mm}:${ss}.${ms}`;
}

function getResponseJson<T>(response: any): T {
  if (typeof response.output_text === "string" && response.output_text.trim()) {
    return JSON.parse(response.output_text) as T;
  }

  const msg = (response.output || []).find((o: any) => o.type === "message");
  const outText = (msg?.content || []).find((c: any) => c.type === "output_text")?.text;

  if (!outText) throw new Error("No output_text returned by OpenAI");
  return JSON.parse(outText) as T;
}

async function fetchFileAsBase64DataUrl(strapi: Core.Strapi, fileId: number) {
  const file = await strapi.entityService.findOne("plugin::upload.file", fileId, {
    fields: ["url", "mime"],
  });

  if (!file?.url) throw new Error("Missing receipt image URL");

  const base = process.env.PUBLIC_URL;
  if (!base) throw new Error("Missing PUBLIC_URL env");

  const absoluteUrl = file.url.startsWith("http") ? file.url : `${base}${file.url}`;

  const res = await fetch(absoluteUrl);
  if (!res.ok) throw new Error(`Failed to download receipt image (${res.status})`);

  const buf = Buffer.from(await res.arrayBuffer());
  const mime = file.mime || "image/jpeg";

  return `data:${mime};base64,${buf.toString("base64")}`;
}

async function extractFromReceipt(imageDataUrl: string): Promise<Extracted> {
  const openai = getOpenAI();

  const response = await openai.responses.create({
    model: "gpt-5-mini",
    service_tier: "priority",
    input: [
      {
        role: "user",
        content: [
          {
            type: "input_text",
            text: `
You are analyzing an image that may or may not be a fiscal receipt.
The receipt can be Hungarian (HU) or Romanian (RO).

First, decide if the image contains a fiscal receipt.
- Set hasReceipt=true only if the image clearly contains a fiscal receipt.
- If hasReceipt=false: return ALL other fields as null, extractedExtraChance must be false.

If hasReceipt=true, extract ONLY the following fields and return JSON only.
If a field is not clearly visible, return null.
Do NOT guess or infer missing data.

FIELDS:

hasReceipt (boolean)

1) receiptNo
   - HU (Hungary):
     • Use NYUGTASZÁM (receipt number), often near the barcode or at the bottom of the receipt.
   - RO (Romania):
     • Extract the number printed next to any of the following labels:
      - BON FISCAL
      - BF
      - B.F.
      - NUMAR BF
     • This is usually a short numeric value and may appear:
      - Near the bottom of the receipt
      - Printed vertically or sideways
      - In light or faint text
     • Return only that number, exactly as printed.
     • If no such number is clearly visible, return null

   - Do NOT use:
     • TID, TXID, MID, OPID
     • Authorization codes
     • Barcode values
     • Dates or times
   - receiptNo must NOT be the date.

2) receiptDate
   - The transaction date.
   - HU labels: DÁTUM
   - RO labels: DATA
   - Format strictly as YYYY-MM-DD.

3) receiptTime
   - The transaction time, usually printed next to the date.
   - Format as HH:MM or HH:MM:SS.

4) sellerId
   - HU:
     • ADÓSZÁM (tax number), usually near the top of the receipt.
     • Format example: 21588017-2-44
   4) sellerId
    - RO:
      • Match a string that:
        - Starts with "RO" or common OCR misread "R0", followed by digits
        - Example: "RO12345678" or "R012345678" (acceptable OCR variant)
      • Do not rely solely on labels (like CIF / CUI / Cod Fiscal / Cod identificare fiscala)
      • Accept if found anywhere near the top of the receipt, even if not labeled
    - Return exactly as printed.

5) extractedReceiptItems
   - Extract ONLY the receipt line items that are DUREX brand products.
   - Return as plain text: one product per line, EXACTLY as printed on the receipt line.
   - Do NOT include quantities/price/totals unless they are part of the product line itself.
   - If there are no Durex products on the receipt, return null.

Eligible Durex products:

Condoms:
- Durex Prezervative
- Durex Óvszerek
- Durex Pleasure Me 3 or 12 pack
- Durex Feel Thin 3 or 12 or 18 pack
- Durex Feel Intimate 12 or 18 pack
- Durex Extended Pleasure 3 or 10 pack
- Durex Feel Ultra Thin Excel 10 pack
- Durex Feel Thin XL 10 pack
- Durex Feel Thin Slim Fit 10 pack
- Durex Real Feel 3 or 10 or 16 pack
- Durex Mutual Pleasure 3 or 10 or 16 pack
- Durex Intense 3 or 10 or 16 pack
- Durex Invisible 10 pack

Lubricants:
- Durex Lubrifiant
- Durex Síkosító
- Durex Play Feel/Original 50ml
- Durex Play Warming 50ml
- Durex Play Strawberry 50ml
- Durex Extra Sensitive 100ml
- Durex Naturals H20 100ml
- Durex 2in1 Massage Aloe Vera
- Durex 2in1 Massage Yland Ylang
- Durex Gel Intense Orgasmic 10ml

Matching rules for items:
- Match case-insensitively.
- Allow receipt abbreviations and minor truncations, but ONLY if clearly the same product.
- Do NOT include non-Durex products.

6) extractedExtraChance (boolean)
- True if ANY lubricant product (from the Lubricants list above) is present in extractedReceiptItems.
- False otherwise.
- If extractedReceiptItems is null, extractedExtraChance MUST be false.

---

RULES (MANDATORY):
- Return values exactly as printed for receiptNo/Date/Time/sellerId and extractedReceiptItems lines.
- NEVER invent, infer, or normalize values.
- If unsure, return null (except extractedExtraChance rules above).
- NEVER return multiple values for receiptNo/date/time/sellerId.
- NEVER truncate long numbers.
- Before returning, verify that receiptNo is NOT equal to receiptDate (ignoring separators).
- Ignore totals, VAT breakdowns, and non-brand product lists.

OUTPUT:
- Return JSON ONLY.
- Match the required schema exactly.
- Do not include explanations or extra fields.
`.trim(),
          },
          { type: "input_image", image_url: imageDataUrl, detail: "auto" },
        ],
      },
    ],
    text: {
      format: {
        type: "json_schema",
        name: "receipt_extract_ro_hu_v3",
        strict: true,
        schema: {
          type: "object",
          additionalProperties: false,
          properties: {
            hasReceipt: { type: "boolean" },
            receiptNo: { type: ["string", "null"] },
            receiptDate: { type: ["string", "null"] },
            receiptTime: { type: ["string", "null"] },
            sellerId: { type: ["string", "null"] },
            extractedReceiptItems: { type: ["string", "null"] },
            extractedExtraChance: { type: "boolean" },
          },
          required: [
            "hasReceipt",
            "receiptNo",
            "receiptDate",
            "receiptTime",
            "sellerId",
            "extractedReceiptItems",
            "extractedExtraChance",
          ],
        },
      },
    },
  });

  return getResponseJson<Extracted>(response as any);
}

function getReceiptPicIdFromCreateData(data: any): number | null {
  const rp = data?.receiptPic;
  if (!rp) return null;

  if (typeof rp === "number") return rp;
  if (typeof rp === "string" && /^\d+$/.test(rp)) return Number(rp);

  if (typeof rp === "object") {
    if (rp.id != null) return Number(rp.id);
    const connect0 = rp?.connect?.[0];
    if (connect0?.id != null) return Number(connect0.id);
  }

  return null;
}

async function findDuplicatesByUserInput(
    strapi: Core.Strapi,
    key: {
      receiptNo: string;
      receiptDate: string;
      email?: string | null;
      phone?: string | null;
    },
) {
  const or: any[] = [];
  if (key.email) or.push({ email: key.email });
  if (key.phone) or.push({ phone: key.phone });

  const filters: any = {
    $and: [{ receiptNo: key.receiptNo }, { receiptDate: key.receiptDate }],
  };

  if (or.length) filters.$and.push({ $or: or });

  return (await strapi.entityService.findMany("api::record.record", {
    filters,
    fields: ["id", "createdAt"],
    sort: { createdAt: "desc" },
    limit: 1,
  })) as any[];
}

async function findDuplicatesByExtracted(
    strapi: Core.Strapi,
    key: {
      receiptNo: string;
      receiptDate: string;
      receiptTime: string;
      sellerId: string;
    },
) {
  return (await strapi.entityService.findMany("api::record.record", {
    filters: {
      extractedReceiptNo: key.receiptNo,
      extractedReceiptDate: key.receiptDate,
      extractedReceiptTime: key.receiptTime,
      extractedReceiptSellerId: key.sellerId,
    },
    fields: ["id", "createdAt"],
    sort: { createdAt: "desc" },
    limit: 5,
  })) as any[];
}

async function processIncomingData(strapi: Core.Strapi, data: any) {
  const receiptPicId = getReceiptPicIdFromCreateData(data);
  if (!receiptPicId) {
    data.validationStatus = "error";
    data.validationReason = "Missing receiptPic";
    return;
  }

  data.validationStatus = "pending";
  data.validationReason = null;

  try {
    const imageDataUrl = await fetchFileAsBase64DataUrl(strapi, receiptPicId);
    const extracted = await extractFromReceipt(imageDataUrl);

    data.hasReceipt = extracted.hasReceipt;

    if (!extracted.hasReceipt) {
      data.validationStatus = "no_receipt";
      data.validationReason = "Image does not contain a fiscal receipt";
      data.extractedReceiptNo = null;
      data.extractedReceiptDate = null;
      data.extractedReceiptTime = null;
      data.extractedReceiptSellerId = null;
      data.extractedReceiptItems = null;
      data.extractedExtraChance = false;
      return;
    }

    const extractedNoDigits = digitsOnly(extracted.receiptNo);
    const extractedDateISO = toISODateOnly(extracted.receiptDate);
    const extractedTimeNorm =
        normalizeTime(extracted.receiptTime) || normalizeTime(extracted.receiptDate);
    const extractedSellerIdNorm = extracted.sellerId ? normSellerId(extracted.sellerId) : null;

    const itemsText =
        typeof extracted.extractedReceiptItems === "string" &&
        extracted.extractedReceiptItems.trim()
            ? extracted.extractedReceiptItems.trim()
            : null;

    const extraChance =
        typeof extracted.extractedExtraChance === "boolean" ? extracted.extractedExtraChance : false;

    data.extractedReceiptNo = extractedNoDigits || null;
    data.extractedReceiptDate = extractedDateISO || null;
    data.extractedReceiptTime = extractedTimeNorm || null;
    data.extractedReceiptSellerId = extractedSellerIdNorm;
    data.extractedReceiptItems = itemsText;
    data.extractedExtraChance = extraChance;

    const missing: string[] = [];
    if (!extractedNoDigits) missing.push("receiptNo");
    if (!extractedDateISO) missing.push("receiptDate");
    if (!extractedTimeNorm) missing.push("receiptTime");
    if (!extractedSellerIdNorm) missing.push("sellerId");

    if (missing.length) {
      data.validationStatus = "missing_data";
      data.validationReason = `Missing extracted fields: ${missing.join(", ")}`;
      return;
    }

    const dupes = await findDuplicatesByExtracted(strapi, {
      receiptNo: extractedNoDigits!,
      receiptDate: extractedDateISO!,
      receiptTime: extractedTimeNorm!,
      sellerId: extractedSellerIdNorm!,
    });

    if (dupes.length) {
      data.validationStatus = "needs_review";
      data.validationReason = `Possible duplicate. Matches record(s): ${dupes
          .map((d) => d.id)
          .join(", ")}`;
      return;
    }

    if (!itemsText) {
      data.validationStatus = "no_brand_items";
      data.validationReason = "No eligible Durex products found on receipt";
      return;
    }

    if(data.extraChance && !extraChance) {
      data.validationStatus = "no_extra_chance";
      data.validationReason = "No eligible Durex lubricant products found on receipt";
      return;
    }

    data.validationStatus = "valid";
    data.validationReason = "No duplicate found for extracted receipt data";
  } catch (err: any) {
    data.validationStatus = "error";
    data.validationReason = err?.message || "OpenAI extraction/duplicate check failed";
  }
}

export default {
  async beforeCreate(event) {
    const data = event.params.data as any;

    const locale = data.locale;
    const receiptNoNorm = digitsOnly(data.receiptNo);
    const receiptDateNorm = toISODateOnly(data.receiptDate);
    const emailNorm = normEmail(data.email);
    const phoneNorm = normPhone(data.phone);

    if (!receiptNoNorm || !receiptDateNorm) {
      throw new ApplicationError("Missing receiptNo or receiptDate");
    }

    data.receiptNo = receiptNoNorm;
    data.receiptDate = receiptDateNorm;
    data.email = emailNorm;
    data.phone = phoneNorm;

    const existing = await findDuplicatesByUserInput(strapi, {
      receiptNo: receiptNoNorm,
      receiptDate: receiptDateNorm,
      email: emailNorm || null,
      phone: phoneNorm || null,
    });

    if (existing?.length) {
      const msg =
          locale === "hu"
              ? "Ez a nyugtaszám már korábban rögzítésre került. Újabb nyerési esélyekért kérjük, próbálkozz újra egy új nyugtával."
              : "Acest nr. de bon fiscal/factură fiscală a mai fost înscris. Pentru noi șanse la premii te rugăm să reîncerci cu un nou bon fiscal/factură fiscală.";
      throw new ApplicationError(msg);
    }

    await processIncomingData(strapi, data);

    if (data.validationStatus === "error") {
      throw new ApplicationError(data.validationReason || "Receipt processing failed");
    }

    event.params.data = data;
  },

  async afterCreate() {},

  afterFindMany(event) {
    const { result, params } = event;

    const locale =
        params?.locale ||
        params?.query?.locale ||
        'ro'; // fallback

    const baseUrl = process.env.PUBLIC_URL || 'http://localhost:1337';

    // For RO & HU → semicolon CSV delimiter
    const delimiter = '; ';

    result.forEach((item) => {
      // Normalize media URL
      if (item.receiptPic?.url) {
        item.receiptPic = `${baseUrl}${item.receiptPic.url}`;
      }

      // Normalize extracted items for CSV export
      if (typeof item.extractedReceiptItems === 'string') {
        item.extractedReceiptItems = normalizeTextList(
            item.extractedReceiptItems,
            delimiter
        );
      }

      // Localize numbers (example)
      if (item.total != null) {
        item.total = new Intl.NumberFormat(locale, {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        }).format(item.total);
      }

      // Localize dates (example)
      if (item.createdAt) {
        item.createdAt = new Intl.DateTimeFormat(locale).format(
            new Date(item.createdAt)
        );
      }
    });
  },
};

function normalizeTextList(input, delimiter) {
  return input
      .replace(/<[^>]*>?/gm, delimiter)
      .replace(/(\r\n|\n|\r)/gm, delimiter)
      .replace(/;\s*;/g, delimiter)
      .replace(/\s+/g, ' ')
      .replace(/^;\s*|;\s*$/g, '')
      .trim();
}
