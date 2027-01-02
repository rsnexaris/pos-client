const { errors } = require("@strapi/utils");
const { seedMenus, syncOutlets } = require("../outlets");
const { catalog, importLegacy, resolveDishLinks } = require("../pos/catalog");
const install = require("../pos/constraints");
const views = {
  "dish-cost": ["dish", "unitCost", "createdAt"],
  "expense-category": ["id", "name"],
  expense: [
    "spentOn",
    "outlet",
    "category",
    "description",
    "amount",
    "voidedAt",
  ],
  "pos-user": [
    "name",
    "persona",
    "outlet",
    "stations",
    "defaultCounter",
    "active",
  ],
  outlet: ["name", "code", "currency", "timezone"],
  dish: ["title", "outlet", "category", "station", "price", "available"],
  category: ["id", "name"],
  station: ["id", "name"],
  ticket: ["id", "outlet", "source", "tableNumber", "stage", "createdAt"],
  "ticket-line": [
    "ticket",
    "position",
    "soldTitle",
    "quantity",
    "unitPrice",
    "station",
  ],
  payment: ["id", "ticket", "method", "amount", "paidAt"],
};
const uid = (name) => `api::${name}.${name}`;
const protectedModels = new Set(
  [
    "ticket",
    "ticket-line",
    "payment",
    "dish-cost",
    "expense-category",
    "expense",
  ].map(uid),
);
const readActions = new Set(["findOne", "findFirst", "findMany", "count"]);

async function configureViews(strapi) {
  const types = strapi.plugin("content-manager").service("content-types");
  const store = strapi.store({ type: "app", name: "pos" });
  const key = "admin-views-v5";
  if (await store.get({ key })) return;
  for (const [name, columns] of Object.entries(views)) {
    const model = types.findContentType(uid(name));
    const config = await types.findConfiguration(model);
    if (protectedModels.has(model.uid)) {
      for (const meta of Object.values(config.metadatas)) {
        if (meta.edit) meta.edit.editable = false;
      }
      config.settings.bulkable = false;
      config.settings.defaultSortBy = "id";
      config.settings.defaultSortOrder = "DESC";
    }
    if (name === "outlet") {
      for (const field of columns) {
        const edit = config.metadatas[field]?.edit;
        if (edit) edit.editable = true;
      }
    }
    if (name === "pos-user") {
      config.settings.mainField = "name";
      const defaultEdit = config.metadatas.defaultCounter?.edit;
      if (defaultEdit)
        defaultEdit.description =
          "One main kitchen counter per outlet. Receives every station without an active secondary counter.";
      const stationsEdit = config.metadatas.stations?.edit;
      if (stationsEdit)
        stationsEdit.description =
          "Select one or more stations for a secondary counter. The main counter needs no selection.";
      const edit = config.metadatas.passkey?.edit;
      if (edit) {
        edit.label = "Passkey";
        edit.description =
          "Required for new users. Use at least 8 characters. Leave empty to keep the current passkey.";
      }
    }
    config.layouts.list = columns;
    if (name === "dish") config.settings.mainField = "title";
    for (const [field, label] of Object.entries({
      price: "Price (paise)",
      unitPrice: "Unit price (paise)",
      amount: "Amount (paise)",
      unitCost: "Unit cost (paise)",
      tableNumber: "Table (blank for takeaway)",
      stage: "Kitchen stage",
    })) {
      const meta = config.metadatas[field];
      if (meta) meta.list.label = meta.edit.label = label;
    }
    if (["ticket", "payment"].includes(name)) config.settings.mainField = "id";
    await types.updateConfiguration(model, config);
  }
  await store.set({ key, value: true });
}

module.exports = {
  register({ strapi }) {
    require("../office/routes")(strapi);
    strapi.documents.use(async (ctx, next) => {
      if (
        [uid("outlet"), uid("pos-user")].includes(ctx.uid) &&
        !readActions.has(ctx.action)
      ) {
        const actor = strapi.requestContext.get()?.state?.user;
        if (actor && !actor.roles?.some((r) => r.code === "strapi-super-admin"))
          throw new errors.ForbiddenError("Super Admin required");
      }
      if (ctx.uid === uid("outlet") && !readActions.has(ctx.action)) {
        if (!["create", "update"].includes(ctx.action))
          throw new errors.ForbiddenError(
            "Read only. Outlet deletion is disabled.",
          );
        const data = ctx.params.data;
        if (ctx.action === "update" && data.code !== undefined) {
          const old = await strapi.db
            .query(ctx.uid)
            .findOne({ where: { documentId: ctx.params.documentId } });
          if (old?.code !== data.code)
            throw new errors.ValidationError("The outlet code cannot change.");
        }
        if (data.name !== undefined && !data.name?.trim())
          throw new errors.ValidationError("Enter an outlet name.");
        if (
          (data.currency ?? "INR") !== "INR" ||
          (data.timezone ?? "Asia/Kolkata") !== "Asia/Kolkata"
        )
          throw new errors.ValidationError(
            "This pilot uses INR and Asia/Kolkata.",
          );
      }
      if (ctx.uid === uid("pos-user") && !readActions.has(ctx.action))
        await require("../pos/users").validate(strapi, ctx);
      if (protectedModels.has(ctx.uid) && !readActions.has(ctx.action))
        throw new errors.ForbiddenError(
          "Read only. Manage orders in the POS app.",
        );
      if (ctx.uid === uid("dish") && ["create", "update"].includes(ctx.action))
        await resolveDishLinks(strapi, ctx.params.data);
      return next();
    });
  },
  async bootstrap({ strapi }) {
    await strapi.db.transaction(async ({ trx }) => {
      await install(trx);
      await syncOutlets(strapi);
      await require("../pos/users").install(strapi, trx);
      const directory = await catalog(strapi);
      await importLegacy(strapi, trx, directory);
      await require("../pos/preparation").install(trx);
      await require("../pos/pickups").install(trx);
      if (process.env.SEED_MENUS === "true") await seedMenus(strapi, directory);
      if ((await trx.raw("PRAGMA foreign_key_check")).length)
        throw Error("Foreign key violation");
    });
    await configureViews(strapi);
  },
};
