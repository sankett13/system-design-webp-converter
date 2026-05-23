require("dotenv").config();
const express = require("express");
const path = require("path");
const morgan = require("morgan");
const rateLimit = require("./middleware/rateLimit");
const convertRoutes = require("./routes/convert");

const app = express();
const PORT = process.env.PORT || 3001;

app.use(morgan("combined"));
app.use(express.json());
app.use(rateLimit);
app.use(express.static(path.join(__dirname, "public")));

app.use("/convert", convertRoutes);
app.use("/status", convertRoutes);

app.get("/health", (req, res) => {
  res.json({ status: "ok", instance: process.env.HOSTNAME || `app-${PORT}` });
});

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
