
const path = require("path");
const express = require("express");
const cors = require("cors");
const connectDB = require("./config/db");

// ==============================
// Environment Configuration
// ==============================
require("dotenv").config({
  path: path.join(__dirname, "../.env"),
});

const app = express();
const PORT = process.env.PORT || 5000;

// ==============================
// Environment Validation
// ==============================
if (!process.env.JWT_SECRET) {
  throw new Error("JWT_SECRET is missing from .env");
}

console.log("JWT_SECRET loaded:", Boolean(process.env.JWT_SECRET));

// ==============================
// Global Middleware
// ==============================
app.use(
  cors({
    origin: process.env.CLIENT_URL || "http://localhost:3000",
  })
);

// app.use(express.json());

app.use(express.json());

app.use((req, res, next) => {
  console.log("METHOD:", req.method);
  console.log("CONTENT-TYPE:", req.headers["content-type"]);
  console.log("BODY:", req.body);

  next();
});

// ==============================
// API Routes
// ==============================

// Authentication
app.use("/api/auth", require("./routes/authRoutes"));

// Products
app.use("/api/products", require("./routes/productRoutes"));

// Sales
app.use("/api/sales", require("./routes/salesRoutes"));

// Customers
app.use("/api/customers", require("./routes/customerRoutes"));

// Order
app.use("/api/orders", require("./routes/orderRoutes"));


// ==============================
// Root Route
// ==============================
app.get("/", (req, res) => {
  res.status(200).send("Inventory Management API is running");
});

// ==============================
// Server Initialization
// ==============================
const startServer = async () => {
  try {
    await connectDB();

    app.listen(PORT, () => {
      console.log(`Server running on port ${PORT}`);
    });
  } catch (error) {
    console.error("Server startup failed:", error.message);
    process.exit(1);
  }
};

startServer();
