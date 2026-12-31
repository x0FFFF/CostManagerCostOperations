/*
 * Mongoose schema and model for cost items stored in the shared
 * MongoDB Atlas costs collection.
 */
const mongoose = require('mongoose');

// Allowed cost categories, shared with the report model and the server.
const CATEGORIES = ['food', 'health', 'housing', 'sport', 'education'];

// Define the structure of each cost document stored in MongoDB.
const costSchema = new mongoose.Schema(
    {
        // Short free-text description of the cost item.
        description: {
            type: String,
            required: true,
            trim: true
        },
        // Cost category, normalized to lowercase and restricted to the enum.
        category: {
            type: String,
            required: true,
            lowercase: true,
            trim: true,
            enum: CATEGORIES
        },
        // Numeric identifier of the user who owns this cost item.
        userid: {
            type: Number,
            required: true
        },
        // Amount of the cost item; negative values are rejected.
        sum: {
            type: Number,
            required: true,
            min: 0
        },
        // Date of the cost item; defaults to the moment it was created.
        date: {
            type: Date,
            default: Date.now
        }
    },
    {
        // Explicitly bind this model to the costs collection.
        collection: 'costs'
    }
);

// Speed up monthly report queries that filter by user and date range.
costSchema.index({ userid: 1, date: 1 });

// Export the Cost model and the category list for use across the microservice.
module.exports = mongoose.model('Cost', costSchema);
module.exports.CATEGORIES = CATEGORIES;
