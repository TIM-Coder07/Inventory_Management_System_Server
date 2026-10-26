const express = require("express");
const mongoose = require("mongoose");

const Product = require("../models/Product");
const Sale = require("../models/Sale");
const StockMovement = require("../models/StockMovement");

const router = express.Router();

// POST /api/sales
router.post("/", async (req, res) => {
  const { items, discount = 0, paymentMethod } = req.body;

  // Basic validation
  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({
      success: false,
      message: "Cart must contain at least one product",
    });
  }

  if (
    !["cash", "card", "mobile_banking"].includes(paymentMethod)
  ) {
    return res.status(400).json({
      success: false,
      message: "Invalid payment method",
    });
  }

  if (
    !Number.isFinite(discount) ||
    discount < 0
  ) {
    return res.status(400).json({
      success: false,
      message: "Discount must be a valid non-negative number",
    });
  }

  // Merge duplicate product IDs in the cart
  const quantityMap = new Map();

  for (const item of items) {
    const productId = item?.productId;
    const quantity = item?.quantity;

    if (
      !mongoose.isValidObjectId(productId) ||
      !Number.isSafeInteger(quantity) ||
      quantity < 1
    ) {
      return res.status(400).json({
        success: false,
        message: "Each item needs a valid productId and positive integer quantity",
      });
    }

    const key = String(productId);
    quantityMap.set(
      key,
      (quantityMap.get(key) || 0) + quantity
    );

    if (!Number.isSafeInteger(quantityMap.get(key))) {
      return res.status(400).json({
        success: false,
        message: "Quantity is too large",
      });
    }
  }

  // MongoDB transactions require a replica set or sharded cluster.
  const session = await mongoose.startSession();

  try {
    let createdSale;

    await session.withTransaction(async () => {
      const saleItems = [];
      const movements = [];
      let subtotal = 0;

      for (const [productId, quantity] of quantityMap) {
        // Read the actual product from the database
        const product = await Product.findById(productId)
          .session(session);

        if (!product) {
          const error = new Error(`Product not found: ${productId}`);
          error.statusCode = 404;
          throw error;
        }

        if (product.stock < quantity) {
          const error = new Error(
            `Insufficient stock for ${product.name}. Available: ${product.stock}`
          );
          error.statusCode = 400;
          throw error;
        }

        const unitPrice = product.sellingPrice;
        const lineTotal = Math.round(
          (unitPrice * quantity + Number.EPSILON) * 100
        ) / 100;

        subtotal = Math.round(
          (subtotal + lineTotal + Number.EPSILON) * 100
        ) / 100;

        saleItems.push({
          productId: product._id,
          name: product.name,
          sku: product.sku,
          quantity,
          unitPrice,
          lineTotal,
        });

        // Atomic stock update; prevents selling unavailable stock.
        const updatedProduct = await Product.findOneAndUpdate(
          {
            _id: product._id,
            stock: { $gte: quantity },
          },
          {
            $inc: { stock: -quantity },
          },
          {
            new: true,
            session,
            runValidators: true,
          }
        );

        if (!updatedProduct) {
          const error = new Error(
            `Stock changed during checkout for ${product.name}. Please retry.`
          );
          error.statusCode = 409;
          throw error;
        }

        movements.push({
          productId: product._id,
          type: "sale",
          quantity: -quantity,
          previousStock: product.stock,
          newStock: updatedProduct.stock,
          note: "Sold through POS",
        });
      }

      if (discount > subtotal) {
        const error = new Error(
          "Discount cannot exceed subtotal"
        );
        error.statusCode = 400;
        throw error;
      }

      const total = Math.round(
        (subtotal - discount + Number.EPSILON) * 100
      ) / 100;

      const invoiceNumber =
        `INV-${Date.now()}-${Math.floor(Math.random() * 10000)}`;

      const [sale] = await Sale.create(
        [
          {
            invoiceNumber,
            items: saleItems,
            subtotal,
            discount,
            total,
            paymentMethod,
            status: "completed",
          },
        ],
        { session }
      );

      for (const movement of movements) {
        movement.referenceId = sale._id;
      }

      await StockMovement.insertMany(movements, { session });

      createdSale = sale;
    });

    return res.status(201).json({
      success: true,
      message: "Sale completed successfully",
      sale: createdSale,
    });
  } catch (error) {
    console.error("Checkout error:", error);

    return res.status(error.statusCode || 500).json({
      success: false,
      message:
        error.statusCode
          ? error.message
          : "Failed to complete sale",
    });
  } finally {
    await session.endSession();
  }
});

// GET /api/sales - sales history
router.get("/", async (req, res) => {
  try {
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(
      100,
      Math.max(1, Number.parseInt(req.query.limit, 10) || 10)
    );

    const filter = { status: "completed" };

    const [sales, total] = await Promise.all([
      Sale.find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      Sale.countDocuments(filter),
    ]);

    return res.json({
      success: true,
      sales,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (error) {
    console.error("Sales history error:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to load sales history",
    });
  }
});

// GET /api/sales/:id - single sale details
router.get("/:id", async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid sale ID",
      });
    }

    const sale = await Sale.findById(req.params.id).lean();

    if (!sale) {
      return res.status(404).json({
        success: false,
        message: "Sale not found",
      });
    }

    return res.json({ success: true, sale });
  } catch (error) {
    console.error("Sale details error:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to load sale details",
    });
  }
});

module.exports = router;