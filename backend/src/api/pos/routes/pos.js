module.exports = {
  routes: [
    ["GET", "/pos/notifications", "notifications"],
    ["POST", "/pos/login", "login"],
    ["POST", "/pos/logout", "logout"],
    ["POST", "/pos/pickup", "pickup"],
    ["GET", "/pos/station", "station"],
    ["POST", "/pos/station", "station"],
    ["GET", "/pos", "read"],
    ["GET", "/pos/receipts/:id", "receipt"],
    ["POST", "/pos", "order"],
    ["POST", "/pos/sync", "sync"],
    ["POST", "/pos/:id/table", "move"],
    ["POST", "/pos/:id/edit", "edit"],
    ["POST", "/pos/:id", "update"],
  ].map(([method, path, action]) => ({
    method,
    path,
    handler: "pos." + action,
    config: { auth: false },
  })),
};
