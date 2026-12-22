const express = require("express");
const path = require("path");

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = "0.0.0.0";
const demoDir = path.join(__dirname, "demo");

app.use(express.static(demoDir));

app.use((_req, res) => {
  res.sendFile(path.join(demoDir, "index.html"));
});

app.listen(PORT, HOST, () => {
  console.log(`RUGGEDSYNC demo server listening at http://${HOST}:${PORT}`);
});
