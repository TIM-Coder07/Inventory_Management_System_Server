
const express = require("express");
const mongoose = require("mongoose");

const Order = require("../models/Order");
const Customer = require("../models/Customer");
const Product = require("../models/Product");

const router = express.Router();

// ======================================
// Helpers
// ======================================

const roundMoney = (amount) =>
  Math.round((amount + Number.EPSILON) * 100) / 100;

const generateOrderNumber = () => {
  return `ORD-${Date.now()}-${Math.floor(Math.random() * 100000)}`;
};

const calculateChange = (currentValue, previousValue) => {
  if (previousValue === 0) return null;

  return Number(
    (((currentValue - previousValue) / previousValue) * 100).toFixed(2)
  );
};

// ======================================
// POST /api/orders
// Create New Order
// ======================================

router.post("/", async (req, res) => {
  try {
    const {
      customer,
      items,
      discount = 0,
      tax = 0,
      paymentMethod = "cash",
      paymentStatus = "unpaid",
      paidAmount = 0,
      notes = "",
    } = req.body || {};

    // 1. Validate customer ID
    if (!mongoose.isValidObjectId(customer)) {
      return res.status(400).json({
        success: false,
        message: "Valid customer ID is required",
      });
    }

    // 2. Validate items
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({
        success: false,
        message: "Order must contain at least one product",
      });
    }

    // 3. Validate discount and tax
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

    if (
      typeof tax !== "number" ||
      !Number.isFinite(tax) ||
      tax < 0
    ) {
      return res.status(400).json({
        success: false,
        message: "Tax must be a valid non-negative number",
      });
    }

    // 4. Validate payment method
    const allowedMethods = [
      "cash",
      "card",
      "mobile_banking",
      "bank_transfer",
    ];

    if (!allowedMethods.includes(paymentMethod)) {
      return res.status(400).json({
        success: false,
        message: "Invalid payment method",
      });
    }

    // 5. Validate payment status
    const allowedPaymentStatuses = [
      "unpaid",
      "partial",
      "paid",
    ];

    if (!allowedPaymentStatuses.includes(paymentStatus)) {
      return res.status(400).json({
        success: false,
        message: "Invalid payment status",
      });
    }

    if (
      typeof paidAmount !== "number" ||
      !Number.isFinite(paidAmount) ||
      paidAmount < 0
    ) {
      return res.status(400).json({
        success: false,
        message: "Paid amount must be a valid non-negative number",
      });
    }

    // 6. Validate customer
    const customerData = await Customer.findOne({
      _id: customer,
      isActive: true,
    }).lean();

    if (!customerData) {
      return res.status(404).json({
        success: false,
        message: "Customer not found or inactive",
      });
    }

    // 7. Merge duplicate products
    const quantityMap = new Map();

    for (const item of items) {
      const productId = item?.product;
      const quantity = item?.quantity;

      if (
        !mongoose.isValidObjectId(productId) ||
        !Number.isSafeInteger(quantity) ||
        quantity < 1
      ) {
        return res.status(400).json({
          success: false,
          message:
            "Each item requires a valid product ID and positive integer quantity",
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

    // 8. Fetch products from database
    const productIds = [...quantityMap.keys()];

    const products = await Product.find({
      _id: { $in: productIds },
    }).lean();

    if (products.length !== productIds.length) {
      return res.status(404).json({
        success: false,
        message: "One or more products were not found",
      });
    }

    // 9. Prepare order items
    const orderItems = [];
    let subtotal = 0;

    for (const product of products) {
      const quantity = quantityMap.get(String(product._id));

      if (!Number.isFinite(product.sellingPrice) || product.sellingPrice < 0) {
        return res.status(400).json({
          success: false,
          message: `Invalid selling price for ${product.name}`,
        });
      }

      // Important: Order creation does not deduct stock.
      const unitPrice = product.sellingPrice;
      const lineTotal = roundMoney(unitPrice * quantity);

      subtotal = roundMoney(subtotal + lineTotal);

      orderItems.push({
        product: product._id,
        name: product.name,
        sku: product.sku,
        barcode: product.barcode || "",
        quantity,
        price: unitPrice,
        lineTotal,
      });
    }

    // 10. Calculate final amount
    if (discount > subtotal) {
      return res.status(400).json({
        success: false,
        message: "Discount cannot exceed subtotal",
      });
    }

    const totalAmount = roundMoney(subtotal - discount + tax);

    if (paidAmount > totalAmount) {
      return res.status(400).json({
        success: false,
        message: "Paid amount cannot exceed order total",
      });
    }

    // 11. Validate payment status consistency
    if (
      (paymentStatus === "unpaid" && paidAmount !== 0) ||
      (paymentStatus === "paid" && paidAmount !== totalAmount) ||
      (paymentStatus === "partial" &&
        (paidAmount <= 0 || paidAmount >= totalAmount))
    ) {
      return res.status(400).json({
        success: false,
        message: "Payment status does not match paid amount",
      });
    }

    // 12. Create order
    const order = await Order.create({
      orderNumber: generateOrderNumber(),

      customer: customerData._id,

      customerSnapshot: {
        name: customerData.name,
        phone: customerData.phone,
        email: customerData.email || "",
        address: customerData.address || "",
      },

      items: orderItems,

      subtotal,
      discount,
      tax,
      totalAmount,

      paymentMethod,
      paymentStatus,
      paidAmount,

      status: "pending",

      notes,
    });

    return res.status(201).json({
      success: true,
      message: "Order created successfully",
      order,
    });
  } catch (error) {
    console.error("Create order error:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to create order",
    });
  }
});

// ======================================
// GET /api/orders
// Get All Orders with Search & Pagination
// ======================================

router.get("/", async (req, res) => {
  try {
    const page = Math.max(
      1,
      Number.parseInt(req.query.page, 10) || 1
    );

    const limit = Math.min(
      100,
      Math.max(1, Number.parseInt(req.query.limit, 10) || 10)
    );

    const search = String(req.query.search || "").trim();

    const filter = {};

    if (search) {
      const safeSearch = search.replace(
        /[.*+?^${}()|[\]\\]/g,
        "\\$&"
      );

      filter.$or = [
        {
          orderNumber: {
            $regex: safeSearch,
            $options: "i",
          },
        },
        {
          "customerSnapshot.name": {
            $regex: safeSearch,
            $options: "i",
          },
        },
        {
          "customerSnapshot.phone": {
            $regex: safeSearch,
            $options: "i",
          },
        },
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
      ];
    }

    const status = String(req.query.status || "");

    if (
      status &&
      ["pending", "confirmed", "processing", "ready", "completed", "cancelled"].includes(status)
    ) {
      filter.status = status;
    }

    const [orders, total] = await Promise.all([
      Order.find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),

      Order.countDocuments(filter),
    ]);

    return res.status(200).json({
      success: true,
      orders,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (error) {
    console.error("Get orders error:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to load orders",
    });
  }
});

// ======================================
// GET /api/orders/:id
// Get Single Order
// ======================================

router.get("/:id", async (req, res) => {
  try {
    const { id } = req.params;

    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid order ID",
      });
    }

    const order = await Order.findById(id).lean();

    if (!order) {
      return res.status(404).json({
        success: false,
        message: "Order not found",
      });
    }

    return res.status(200).json({
      success: true,
      order,
    });
  } catch (error) {
    console.error("Get order details error:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to load order details",
    });
  }
});

// ======================================
// PATCH /api/orders/:id
// Update Order Notes / Discount / Tax
// ======================================

router.patch("/:id", async (req, res) => {
  try {
    const { id } = req.params;

    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid order ID",
      });
    }

    const order = await Order.findById(id);

    if (!order) {
      return res.status(404).json({
        success: false,
        message: "Order not found",
      });
    }

    if (order.convertedToSale || order.sale) {
      return res.status(400).json({
        success: false,
        message: "Converted orders cannot be updated",
      });
    }

    if (["completed", "cancelled"].includes(order.status)) {
      return res.status(400).json({
        success: false,
        message: "Completed or cancelled orders cannot be updated",
      });
    }

    const allowedFields = ["notes", "discount", "tax"];

    for (const field of Object.keys(req.body || {})) {
      if (!allowedFields.includes(field)) {
        return res.status(400).json({
          success: false,
          message: `Field '${field}' cannot be updated through this endpoint`,
        });
      }
    }

    if (req.body.discount !== undefined) {
      if (
        typeof req.body.discount !== "number" ||
        !Number.isFinite(req.body.discount) ||
        req.body.discount < 0
      ) {
        return res.status(400).json({
          success: false,
          message: "Invalid discount",
        });
      }

      order.discount = req.body.discount;
    }

    if (req.body.tax !== undefined) {
      if (
        typeof req.body.tax !== "number" ||
        !Number.isFinite(req.body.tax) ||
        req.body.tax < 0
      ) {
        return res.status(400).json({
          success: false,
          message: "Invalid tax",
        });
      }

      order.tax = req.body.tax;
    }

    if (req.body.notes !== undefined) {
      if (typeof req.body.notes !== "string") {
        return res.status(400).json({
          success: false,
          message: "Notes must be a string",
        });
      }

      order.notes = req.body.notes;
    }

    if (order.discount > order.subtotal) {
      return res.status(400).json({
        success: false,
        message: "Discount cannot exceed subtotal",
      });
    }

    order.totalAmount = roundMoney(
      order.subtotal - order.discount + order.tax
    );

    if (order.paidAmount > order.totalAmount) {
      return res.status(400).json({
        success: false,
        message: "Updated total cannot be less than paid amount",
      });
    }

    if (order.paidAmount === order.totalAmount) {
      order.paymentStatus = "paid";
    } else if (order.paidAmount > 0) {
      order.paymentStatus = "partial";
    } else {
      order.paymentStatus = "unpaid";
    }

    await order.save();

    return res.status(200).json({
      success: true,
      message: "Order updated successfully",
      order,
    });
  } catch (error) {
    console.error("Update order error:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to update order",
    });
  }
});

// ======================================
// PATCH /api/orders/:id/status
// Update Order Status
// ======================================

router.patch("/:id/status", async (req, res) => {
  try {
    const { id } = req.params;
    const { status } = req.body || {};

    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid order ID",
      });
    }

    const allowedStatuses = [
      "pending",
      "confirmed",
      "processing",
      "ready",
      "completed",
      "cancelled",
    ];

    if (!allowedStatuses.includes(status)) {
      return res.status(400).json({
        success: false,
        message: "Invalid order status",
      });
    }

    const order = await Order.findById(id);

    if (!order) {
      return res.status(404).json({
        success: false,
        message: "Order not found",
      });
    }

    if (order.convertedToSale || order.sale) {
      return res.status(400).json({
        success: false,
        message: "Converted orders cannot change status",
      });
    }

    if (["completed", "cancelled"].includes(order.status)) {
      return res.status(400).json({
        success: false,
        message: "This order is already completed or cancelled",
      });
    }

    order.status = status;

    await order.save();

    return res.status(200).json({
      success: true,
      message: "Order status updated successfully",
      order,
    });
  } catch (error) {
    console.error("Update order status error:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to update order status",
    });
  }
});

// ======================================
// DELETE /api/orders/:id
// Cancel Order
// ======================================

router.delete("/:id", async (req, res) => {
  try {
    const { id } = req.params;

    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid order ID",
      });
    }

    const order = await Order.findById(id);

    if (!order) {
      return res.status(404).json({
        success: false,
        message: "Order not found",
      });
    }

    if (order.convertedToSale || order.sale) {
      return res.status(400).json({
        success: false,
        message: "A converted order cannot be cancelled",
      });
    }

    if (order.status === "completed") {
      return res.status(400).json({
        success: false,
        message: "Completed order cannot be cancelled",
      });
    }

    if (order.status === "cancelled") {
      return res.status(400).json({
        success: false,
        message: "Order is already cancelled",
      });
    }

    // Soft cancellation: preserve order history
    order.status = "cancelled";

    await order.save();

    return res.status(200).json({
      success: true,
      message: "Order cancelled successfully",
      order,
    });
  } catch (error) {
    console.error("Cancel order error:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to cancel order",
    });
  }
});

module.exports = router;
