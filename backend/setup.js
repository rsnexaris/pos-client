const key = () => require("node:crypto").randomBytes(32).toString("hex");
const lines = [
  "ADMIN_JWT_SECRET",
  "API_TOKEN_SALT",
  "TRANSFER_TOKEN_SALT",
  "ENCRYPTION_KEY",
].map((k) => k + "=" + key());
require("node:fs").writeFileSync(
  ".env",
  [
    ...lines,
    "APP_KEYS=" + [key(), key(), key(), key()].join(","),
    "SEED_MENUS=true",
    "",
  ].join("\n"),
  { flag: "wx", mode: 0o600 },
);
