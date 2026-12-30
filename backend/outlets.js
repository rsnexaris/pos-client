"use strict";

// Seed data only. Strapi owns the outlet directory after creation.
const outlets = [
  {
    id: "coastal24",
    name: "Coastal 24",
    prefix: "",
    menu: require("./menus/coastal24.json"),
  },
  {
    id: "aisirveg",
    name: "Aisir Veg",
    prefix: "AISIR_",
    menu: require("./menus/aisirveg.json"),
  },
];

async function seedMenus(strapi, directory) {
  const dishes = strapi.db.query("api::dish.dish");
  for (const { id: code, menu } of outlets) {
    const outlet = directory.outlet(code);
    if (await dishes.count({ where: { outlet: { id: outlet } } })) continue;
    for (const [category, station, title, rupees] of menu) {
      await dishes.create({
        data: {
          outlet,
          category: await directory.resolve("category", category),
          station: await directory.resolve("station", station),
          title,
          price: rupees * 100,
          // The printed asterisk indicates a size-dependent rate.
          available: !title.endsWith("*"),
        },
      });
    }
  }
}

async function syncOutlets(strapi) {
  const table = strapi.db.query("api::outlet.outlet");
  for (const { id: code, name } of outlets) {
    const data = { code, name, currency: "INR", timezone: "Asia/Kolkata" };
    const current = await table.findOne({ where: { code } });
    if (!current) await table.create({ data });
  }
}
module.exports = { seedMenus, syncOutlets, outlets };
