/*
 * Mongoose schema and model for pre-computed monthly reports
 * (Computed Design Pattern) stored in the reports collection.
 */
const mongoose = require('mongoose');

// Define the structure of each cached report document stored in MongoDB.
const reportSchema = new mongoose.Schema(
    {
        // Numeric identifier of the user the report belongs to.
        userid: {
            type: Number,
            required: true
        },
        // Calendar year of the report.
        year: {
            type: Number,
            required: true
        },
        // Calendar month of the report (1-12).
        month: {
            type: Number,
            required: true,
            min: 1,
            max: 12
        },
        /*
         * Cost items grouped by category, in a fixed order:
         * [{ food: [...] }, { health: [...] }, { housing: [...] },
         *  { sport: [...] }, { education: [...] }]
         * where every item has the shape { sum, description, day }.
         */
        costs: {
            type: [mongoose.Schema.Types.Mixed],
            default: []
        },
        // Timestamp when the report was computed.
        computedAt: {
            type: Date,
            default: Date.now
        }
    },
    {
        // Explicitly bind this model to the reports collection.
        collection: 'reports'
    }
);

// Guarantee a single cached report per user, year and month.
reportSchema.index({ userid: 1, year: 1, month: 1 }, { unique: true });

// Export the Report model for use across the microservice.
module.exports = mongoose.model('Report', reportSchema);
