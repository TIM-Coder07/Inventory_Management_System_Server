
const express = require("express");
const mongoose = require("mongoose");

const Product = require("../models/Product");
const Sale = require("../models/Sale");
const StockMovement = require("../models/StockMovement");
const Order = require("../models/Order");

const router = express.Router();

// Helper: round money to 2 decimal places
const roundMoney = (amount) =>
  Math.round((amount + Number.EPSILON) * 100) / 100;

// Generate invoice number
const generateInvoiceNumber = () => {
  return `INV-${Date.now()}-${Math.floor(Math.random() * 1000000)}`;
};

// ======================================
// POST /api/sales
// Create Sale + Deduct Stock + Movement
// ======================================

router.post("/", async (req, res) => {
  const { items, paymentMethod } = req.body || {};
  const discount = req.body?.discount ?? 0;

  // 1. Validate cart
  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({
      success: false,
      message: "Cart must contain at least one product",
    });
  }

  // 2. Validate payment method
  const allowedMethods = ["cash", "card", "mobile_banking"];

  if (!allowedMethods.includes(paymentMethod)) {
    return res.status(400).json({
      success: false,
      message: "Invalid payment method",
    });
  }

  // 3. Validate discount
  if (
    typeof discount !== "number" ||
    !Number.isFinite(discount) ||
    discount < 0
  ) {
    return res.status(400).json({
      success: false,
      message: "Discount must be a valid non-negative number",
    });
  }

  // 4. Validate and merge duplicate products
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
        message:
          "Each item requires a valid productId and positive integer quantity",
      });
    }

    const key = String(productId);
    const updatedQuantity = (quantityMap.get(key) || 0) + quantity;

    if (!Number.isSafeInteger(updatedQuantity)) {
      return res.status(400).json({
        success: false,
        message: "Product quantity is too large",
      });
    }

    quantityMap.set(key, updatedQuantity);
  }

  // 5. Start MongoDB transaction
  const session = await mongoose.startSession();

  try {
    let createdSale;

    await session.withTransaction(
      async () => {
        const saleItems = [];
        const movements = [];

        let subtotal = 0;

        // 6. Process every cart item
        for (const [productId, quantity] of quantityMap) {
          const product = await Product.findById(productId).session(session);

          if (!product) {
            const error = new Error(`Product not found: ${productId}`);
            error.statusCode = 404;
            throw error;
          }

          // Check available stock
          if (product.stock < quantity) {
            const error = new Error(
              `Insufficient stock for ${product.name}. Available: ${product.stock}`
            );
            error.statusCode = 400;
            throw error;
          }

          // Use database selling price
          const unitPrice = product.sellingPrice;
          const lineTotal = roundMoney(unitPrice * quantity);

          subtotal = roundMoney(subtotal + lineTotal);

          // Prepare sale item
          saleItems.push({
            productId: product._id,
            name: product.name,
            sku: product.sku,
            quantity,
            unitPrice,
            lineTotal,
          });

          // 7. Atomic stock deduction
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

          // 8. Prepare stock movement
          movements.push({
            productId: product._id,
            type: "sale",
            quantity: -quantity,
            previousStock: product.stock,
            newStock: updatedProduct.stock,
            note: "Sold through POS",
          });
        }

        // 9. Validate discount
        if (discount > subtotal) {
          const error = new Error("Discount cannot exceed subtotal");
          error.statusCode = 400;
          throw error;
        }

        // 10. Calculate final total
        const total = roundMoney(subtotal - discount);

        // 11. Create invoice
        const invoiceNumber = generateInvoiceNumber();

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

        // 12. Link movements with sale
        for (const movement of movements) {
          movement.referenceId = sale._id;
        }

        // 13. Save stock movement history
        await StockMovement.insertMany(movements, { session });

        createdSale = sale;
      },
      {
        readPreference: "primary",
        readConcern: { level: "snapshot" },
        writeConcern: { w: "majority" },
      }
    );

    // 14. Successful response
    return res.status(201).json({
      success: true,
      message: "Sale completed successfully",
      sale: createdSale,
    });
  } catch (error) {
    console.error("Checkout error:", error);

    const statusCode =
      error.statusCode || (error.code === 11000 ? 409 : 500);

    return res.status(statusCode).json({
      success: false,
      message:
        error.statusCode || error.code === 11000
          ? error.message || "Duplicate invoice number. Please retry."
          : "Failed to complete sale",
    });
  } finally {
    await session.endSession();
  }
});

// ======================================
// GET /api/sales
// Sales History with Pagination
// ======================================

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

    return res.status(200).json({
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

// ======================================
// GET /api/sales/revenue
// Revenue + Total Orders + Product Search
// ======================================

router.get("/revenue", async (req, res) => {
  try {
    const search = String(req.query.search || "").trim();

    const now = new Date();

    // Current month
    const currentStart = new Date(
      now.getFullYear(),
      now.getMonth(),
      1
    );

    const currentEnd = new Date(
      now.getFullYear(),
      now.getMonth() + 1,
      1
    );

    // Previous month
    const previousStart = new Date(
      now.getFullYear(),
      now.getMonth() - 1,
      1
    );

    const previousEnd = currentStart;

    // Escape special regex characters
    const safeSearch = search.replace(
      /[.*+?^${}()|[\]\\]/g,
      "\\$&"
    );

    // ======================================
    // Order count filter
    // ======================================

    const getOrderFilter = (startDate, endDate) => {
      const filter = {
        createdAt: {
          $gte: startDate,
          $lt: endDate,
        },
      };

      // Search orders by item name or SKU
      if (search) {
        filter.items = {
          $elemMatch: {
            $or: [
              {
                name: {
                  $regex: safeSearch,
                  $options: "i",
                },
              },
              {
                sku: {
                  $regex: safeSearch,
                  $options: "i",
                },
              },
            ],
          },
        };
      }

      return filter;
    };

    // ======================================
    // Revenue aggregation pipeline
    // ======================================

    const getRevenuePipeline = (startDate, endDate) => {
      const pipeline = [
        {
          $match: {
            status: "completed",
            createdAt: {
              $gte: startDate,
              $lt: endDate,
            },
          },
        },
      ];

      if (search) {
        pipeline.push(
          {
            $unwind: "$items",
          },
          {
            $match: {
              $or: [
                {
                  "items.name": {
                    $regex: safeSearch,
                    $options: "i",
                  },
                },
                {
                  "items.sku": {
                    $regex: safeSearch,
                    $options: "i",
                  },
                },
              ],
            },
          },
          {
            $group: {
              _id: null,

              totalQuantity: {
                $sum: "$items.quantity",
              },

              totalRevenue: {
                $sum: {
                  $subtract: [
                    "$items.lineTotal",
                    {
                      $cond: [
                        { $gt: ["$subtotal", 0] },
                        {
                          $multiply: [
                            "$items.lineTotal",
                            {
                              $divide: [
                                { $ifNull: ["$discount", 0] },
                                "$subtotal",
                              ],
                            },
                          ],
                        },
                        0,
                      ],
                    },
                  ],
                },
              },

              saleIds: {
                $addToSet: "$_id",
              },
            },
          },
          {
            $project: {
              _id: 0,
              totalRevenue: {
                $round: ["$totalRevenue", 2],
              },
              totalQuantity: 1,
              totalSales: {
                $size: "$saleIds",
              },
            },
          }
        );
      } else {
        pipeline.push(
          {
            $group: {
              _id: null,

              totalRevenue: {
                $sum: "$total",
              },

              totalSales: {
                $sum: 1,
              },
            },
          },
          {
            $project: {
              _id: 0,
              totalRevenue: {
                $round: ["$totalRevenue", 2],
              },
              totalSales: 1,
            },
          }
        );
      }

      return pipeline;
    };

    // ======================================
    // Fetch revenue and order counts
    // ======================================

    const [
      currentResult,
      previousResult,
      currentOrders,
      previousOrders,
    ] = await Promise.all([
      Sale.aggregate(
        getRevenuePipeline(currentStart, currentEnd)
      ),

      Sale.aggregate(
        getRevenuePipeline(previousStart, previousEnd)
      ),

      Order.countDocuments(
        getOrderFilter(currentStart, currentEnd)
      ),

      Order.countDocuments(
        getOrderFilter(previousStart, previousEnd)
      ),
    ]);

    const current = currentResult[0] || {
      totalRevenue: 0,
      totalSales: 0,
      ...(search ? { totalQuantity: 0 } : {}),
    };

    const previous = previousResult[0] || {
      totalRevenue: 0,
      totalSales: 0,
      ...(search ? { totalQuantity: 0 } : {}),
    };

    // ======================================
    // Calculate percentage change
    // ======================================

    const calculateChange = (currentValue, previousValue) => {
      if (previousValue === 0) {
        return null;
      }

      return Number(
        (
          ((currentValue - previousValue) / previousValue) *
          100
        ).toFixed(2)
      );
    };

    // ======================================
    // Dashboard summary
    // ======================================

    const summary = {
      // Revenue
      totalRevenue: current.totalRevenue,
      previousRevenue: previous.totalRevenue,

      changePercent: calculateChange(
        current.totalRevenue,
        previous.totalRevenue
      ),

      // Sales
      totalSales: current.totalSales,
      previousSales: previous.totalSales,

      salesChangePercent: calculateChange(
        current.totalSales,
        previous.totalSales
      ),

      // Orders
      totalOrders: currentOrders,
      previousOrders,

      ordersChangePercent: calculateChange(
        currentOrders,
        previousOrders
      ),

      // Product search data
      ...(search
        ? {
            totalQuantity: current.totalQuantity,
            previousQuantity: previous.totalQuantity,
          }
        : {}),
    };

    return res.status(200).json({
      success: true,
      search,
      period: "This Month vs Last Month",
      summary,
    });
  } catch (error) {
    console.error("Revenue calculation error:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to calculate revenue",
    });
  }
});

// ======================================
// GET /api/sales/:id
// Single Sale Details
// ======================================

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

    return res.status(200).json({
      success: true,
      sale,
    });
  } catch (error) {
    console.error("Sale details error:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to load sale details",
    });
  }
});

module.exports = router;
