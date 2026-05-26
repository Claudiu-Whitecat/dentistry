import { factories } from "@strapi/strapi";

export default factories.createCoreController(
  "api::record.record",
  ({ strapi }) => ({
    async create(ctx) {
      const body = ctx.request.body as any;
      let deadline = new Date('2026-02-28T23:59:59') // adjust timezone if needed
      const now = new Date();
      const locale = ctx.query.locale;
      if(locale === "hu") {
        deadline = new Date('2026-03-01T00:59:59')
      }
      const campaignEndMessage =
          locale === "hu"
              ? "A Durex ‘Játssz biztonságosan, és nyerj!’ nyereményjáték lezárult!"
              : "Din păcate campania DurexVday s-a încheiat, dar te așteptăm la următoarea cu același interes!";
      if (now > deadline) {
        return ctx.badRequest(campaignEndMessage);
      }
      const rawData = body?.data;


      if (!rawData) {
        return ctx.badRequest('Missing "data" field');
      }

      let parsedData: any;
      try {
        parsedData =
          typeof rawData === "string" ? JSON.parse(rawData) : rawData;
      } catch {
        return ctx.badRequest('Invalid JSON in "data" field');
      }


      const files = (ctx.request as any).files;
      const receiptPic = files?.receiptPic || files?.["files.receiptPic"];

      if (!receiptPic) {
        return ctx.badRequest('Missing required file "receiptPic"');
      }

      const filesArray = Array.isArray(receiptPic) ? receiptPic : [receiptPic];

      const uploadedFiles = await strapi
        .plugin("upload")
        .service("upload")
        .upload({
          data: {},
          files: filesArray,
        });

      if (!uploadedFiles?.length) {
        return ctx.badRequest("File upload failed");
      }

      parsedData.receiptPic = uploadedFiles[0].id;

      if (
        parsedData.receiptDate &&
        typeof parsedData.receiptDate !== "string"
      ) {
        parsedData.receiptDate = String(parsedData.receiptDate);
      }

      ctx.request.body = {
        data: parsedData,
      };

      return await super.create(ctx);
    },
  }),
);
