
const express = require("express");
const mongoose = require("mongoose");
const Product = require("../models/Product");
const verifyToken = require("../middleware/authMiddleware");

const router = express.Router();

// Protect all product routes
// router.use(verifyToken);

// ==================================
// GET ALL PRODUCTS
// GET /api/products
// ==================================
router.get("/", async (req, res) => {
  try {
    const { search, category, page = 1, limit = 10 } = req.query;

    const filter = {};

    if (search) {
      filter.name = {
        $regex: search,
        $options: "i",
      };
    }

    if (category) {
      filter.category = category;
    }

    const pageNumber = Math.max(1, Number(page) || 1);
    const limitNumber = Math.min(100, Math.max(1, Number(limit) || 10));

    const totalProducts = await Product.countDocuments(filter);

    const products = await Product.find(filter)
      .sort({ createdAt: -1 })
      .skip((pageNumber - 1) * limitNumber)
      .limit(limitNumber);

    res.status(200).json({
      success: true,
      totalProducts,
      currentPage: pageNumber,
      totalPages: Math.ceil(totalProducts / limitNumber),
      products,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Failed to fetch products",
      error: error.message,
    });
  }
});

// ==================================
// GET SINGLE PRODUCT
// GET /api/products/:id
// ==================================
router.get("/:id", async (req, res) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid product ID",
      });
    }

    const product = await Product.findById(id);

    if (!product) {
      return res.status(404).json({
        success: false,
        message: "Product not found",
      });
    }

    res.status(200).json({
      success: true,
      product,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Failed to fetch product",
    });
  }
});

// ==================================
// CREATE PRODUCT
// POST /api/products
// ==================================
router.post("/", async (req, res) => {
  try {
    const {
      name,
      sku,
      category,
      buyingPrice,
      sellingPrice,
      stock,
      lowStockThreshold,
    } = req.body;

    if (
      !name ||
      !sku ||
      !category ||
      buyingPrice === undefined ||
      sellingPrice === undefined
    ) {
      return res.status(400).json({
        success: false,
        message: "Please provide all required product fields",
      });
    }

    const existingProduct = await Product.findOne({
      sku: sku.trim(),
    });

    if (existingProduct) {
      return res.status(409).json({
        success: false,
        message: "Product SKU already exists",
      });
    }

    const product = await Product.create({
      name,
      sku,
      category,
      buyingPrice,
      sellingPrice,
      stock: stock ?? 0,
      lowStockThreshold: lowStockThreshold ?? 5,
    });

    res.status(201).json({
      success: true,
      message: "Product created successfully",
      product,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Failed to create product",
      error: error.message,
    });
  }
});

// ==================================
// UPDATE PRODUCT
// PATCH /api/products/:id
// ==================================
router.patch("/:id", async (req, res) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid product ID",
      });
    }

    const allowedFields = [
      "name",
      "sku",
      "category",
      "buyingPrice",
      "sellingPrice",
      "lowStockThreshold",
    ];

    const updates = {};

    for (const field of allowedFields) {
      if (req.body[field] !== undefined) {
        updates[field] = req.body[field];
      }
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({
        success: false,
        message: "No valid fields provided for update",
      });
    }

    if (updates.sku) {
      updates.sku = updates.sku.trim();

      const existingProduct = await Product.findOne({
        sku: updates.sku.toUpperCase(),
        _id: { $ne: id },
      });

      if (existingProduct) {
        return res.status(409).json({
          success: false,
          message: "Product SKU already exists",
        });
      }
    }

    const product = await Product.findById(id);

    if (!product) {
      return res.status(404).json({
        success: false,
        message: "Product not found",
      });
    }

    Object.assign(product, updates);

    await product.save();

    res.status(200).json({
      success: true,
      message: "Product updated successfully",
      product,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Failed to update product",
      error: error.message,
    });
  }
});

// ==================================
// DELETE PRODUCT
// DELETE /api/products/:id
// ==================================
router.delete("/:id", async (req, res) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid product ID",
      });
    }

    const product = await Product.findByIdAndDelete(id);

    if (!product) {
      return res.status(404).json({
        success: false,
        message: "Product not found",
      });
    }

    res.status(200).json({
      success: true,
      message: "Product deleted successfully",
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Failed to delete product",
      error: error.message,
    });
  }
});

module.exports = router;
