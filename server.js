/*
 * CostManagerCostOperations microservice entry point.
 * Exposes POST /api/add for creating cost items and GET /api/report for
 * monthly reports grouped by category. Monthly reports follow the Computed
 * Design Pattern: they are cached in the reports collection and invalidated
 * whenever a new cost is added to the same user/year/month. Request and
 * endpoint logs are persisted via Pino into MongoDB Atlas.
 */
require('dotenv').config();
const express = require('express');
const mongoose = require('mongoose');
const pino = require('pino');
const Log = require('./models/log');
const Cost = require('./models/cost');
const Report = require('./models/report');

const { CATEGORIES } = Cost;

const app = express();
// Initialize Pino logger instance for structured server logging.
const logger = pino({ level: process.env.LOG_LEVEL || 'info' });

const port = Number(process.env.PORT) || 3005;
const mongoUri = process.env.MONGO_URI;

// Parse incoming JSON request bodies.
app.use(express.json());

/*
 * Custom error type carrying an HTTP status code and the error id that is
 * returned to the client in the { id, message } JSON shape.
 */
class ApiError extends Error {
    constructor(status, id, message) {
        super(message);
        this.status = status;
        this.id = id;
    }
}

/*
 * Helper that writes a log entry to both Pino stdout and MongoDB logs
 * collection without breaking the HTTP response if DB logging fails.
 */
async function writeLog(level, message, method, url, statusCode) {
    // Emit structured log to console via Pino.
    logger[level]({ method, url, statusCode }, message);

    // Skip database write when Mongoose is not currently connected.
    if (mongoose.connection.readyState !== 1) {
        return;
    }

    try {
        // Persist the log document into the shared logs collection.
        await Log.create({
            level,
            message,
            method,
            url,
            statusCode
        });
    } catch (err) {
        logger.error({ err: err.message }, 'Failed to save log to MongoDB');
    }
}

/*
 * Convert a request value to a Number. Missing values and empty strings
 * become NaN so that they fail validation instead of silently becoming 0.
 */
function toNumber(value) {
    if (value === undefined || value === null) {
        return NaN;
    }
    if (typeof value === 'string' && value.trim() === '') {
        return NaN;
    }
    return Number(value);
}

/*
 * Validate a year/month pair and return the exact UTC date range that
 * covers the whole month: [start of month, start of next month).
 */
function getMonthRange(year, month) {
    const start = new Date(Date.UTC(year, month - 1, 1));
    const end = new Date(Date.UTC(year, month, 1));
    return { start, end };
}

/*
 * Resolve the date of a new cost item from the request body.
 * Supported inputs (all interpreted in UTC so monthly queries are exact):
 *   - year / month / day fields (missing parts default to today's values)
 *   - date as an ISO string or timestamp
 *   - nothing at all, which defaults to the current date and time
 */
function resolveCostDate(body) {
    const hasParts = body.year !== undefined || body.month !== undefined || body.day !== undefined;

    if (hasParts) {
        const now = new Date();
        const year = body.year !== undefined ? toNumber(body.year) : now.getUTCFullYear();
        const month = body.month !== undefined ? toNumber(body.month) : now.getUTCMonth() + 1;
        const day = body.day !== undefined ? toNumber(body.day) : now.getUTCDate();

        if (!Number.isInteger(year) || year < 1) {
            throw new ApiError(400, 'INVALID_YEAR', 'year must be a positive integer');
        }
        if (!Number.isInteger(month) || month < 1 || month > 12) {
            throw new ApiError(400, 'INVALID_MONTH', 'month must be an integer between 1 and 12');
        }
        // Compute the number of days in the given month to validate the day.
        const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
        if (!Number.isInteger(day) || day < 1 || day > daysInMonth) {
            throw new ApiError(400, 'INVALID_DAY', `day must be an integer between 1 and ${daysInMonth}`);
        }
        return new Date(Date.UTC(year, month - 1, day));
    }

    if (body.date !== undefined && body.date !== null && body.date !== '') {
        const date = new Date(body.date);
        if (Number.isNaN(date.getTime())) {
            throw new ApiError(400, 'INVALID_DATE', 'date must be a valid ISO date string or timestamp');
        }
        return date;
    }

    return new Date();
}

/*
 * Validate the POST /api/add request body and build a clean cost object.
 * Accepts either userid or user_id, but always stores the userid field.
 */
function buildCostFromBody(body) {
    if (!body || typeof body !== 'object') {
        throw new ApiError(400, 'INVALID_BODY', 'Request body must be a JSON object');
    }

    const { description, category, sum } = body;

    if (typeof description !== 'string' || description.trim() === '') {
        throw new ApiError(400, 'INVALID_DESCRIPTION', 'description is required and must be a non-empty string');
    }

    if (typeof category !== 'string' || !CATEGORIES.includes(category.trim().toLowerCase())) {
        throw new ApiError(400, 'INVALID_CATEGORY', `category is required and must be one of: ${CATEGORIES.join(', ')}`);
    }

    const userid = toNumber(body.userid !== undefined ? body.userid : body.user_id);
    if (!Number.isInteger(userid)) {
        throw new ApiError(400, 'INVALID_USERID', 'userid is required and must be an integer');
    }

    const numericSum = toNumber(sum);
    if (!Number.isFinite(numericSum) || numericSum < 0) {
        throw new ApiError(400, 'INVALID_SUM', 'sum is required and must be a number greater than or equal to 0');
    }

    return {
        description: description.trim(),
        category: category.trim().toLowerCase(),
        userid,
        sum: numericSum,
        date: resolveCostDate(body)
    };
}

/*
 * Validate the GET /api/report query string. Accepts id or userid for the
 * user identifier together with year and month.
 */
function parseReportQuery(query) {
    const userid = toNumber(query.id !== undefined ? query.id : query.userid);
    const year = toNumber(query.year);
    const month = toNumber(query.month);

    if (!Number.isInteger(userid)) {
        throw new ApiError(400, 'INVALID_USERID', 'id (or userid) query parameter is required and must be an integer');
    }
    if (!Number.isInteger(year) || year < 1) {
        throw new ApiError(400, 'INVALID_YEAR', 'year query parameter is required and must be a positive integer');
    }
    if (!Number.isInteger(month) || month < 1 || month > 12) {
        throw new ApiError(400, 'INVALID_MONTH', 'month query parameter is required and must be an integer between 1 and 12');
    }

    return { userid, year, month };
}

/*
 * Aggregate the costs of a user for an exact month and group them into
 * all five categories, keeping empty categories as empty arrays.
 */
async function computeMonthlyCosts(userid, year, month) {
    const { start, end } = getMonthRange(year, month);

    // Fetch only the cost items that fall inside the requested month.
    const items = await Cost.find({
        userid,
        date: { $gte: start, $lt: end }
    })
        .sort({ date: 1 })
        .lean();

    // Prepare an empty bucket for every category.
    const grouped = {};
    CATEGORIES.forEach((category) => {
        grouped[category] = [];
    });

    // Place every cost item into its category bucket.
    items.forEach((item) => {
        if (grouped[item.category]) {
            grouped[item.category].push({
                sum: item.sum,
                description: item.description,
                day: new Date(item.date).getUTCDate()
            });
        }
    });

    // Convert to the required array-of-single-key-objects format.
    return CATEGORIES.map((category) => ({ [category]: grouped[category] }));
}

// Shape a report document into the public response format.
function formatReport(report) {
    return {
        userid: report.userid,
        year: report.year,
        month: report.month,
        costs: report.costs
    };
}

// Log every incoming HTTP request received by the server.
app.use((req, res, next) => {
    const fullUrl = req.originalUrl || req.url;
    writeLog('info', 'Incoming HTTP request', req.method, fullUrl, null);
    next();
});

// Create a new cost item and invalidate the cached report for its month.
app.post(['/api/add', '/api/add/'], async (req, res) => {
    const fullUrl = req.originalUrl || req.url;

    // Validate input and build the cost document (throws ApiError on failure).
    const costData = buildCostFromBody(req.body);
    const cost = await Cost.create(costData);

    // Computed Design Pattern: remove the stale cached report for this month.
    const year = cost.date.getUTCFullYear();
    const month = cost.date.getUTCMonth() + 1;
    const { deletedCount } = await Report.deleteOne({ userid: cost.userid, year, month });
    if (deletedCount > 0) {
        await writeLog('info', `Invalidated cached report for userid ${cost.userid} ${year}-${month}`, req.method, fullUrl, null);
    }

    await writeLog('info', 'Accessed /api/add endpoint - cost item created', req.method, fullUrl, 201);
    return res.status(201).json({
        _id: cost._id,
        description: cost.description,
        category: cost.category,
        userid: cost.userid,
        sum: cost.sum,
        date: cost.date
    });
});

// Return the monthly report of a user, using the cached version when present.
app.get(['/api/report', '/api/report/'], async (req, res) => {
    const fullUrl = req.originalUrl || req.url;
    const { userid, year, month } = parseReportQuery(req.query);

    // Computed Design Pattern lookup: try the pre-computed report first.
    const cached = await Report.findOne({ userid, year, month }).lean();
    if (cached) {
        await writeLog('info', 'Accessed /api/report endpoint - served from cache', req.method, fullUrl, 200);
        return res.status(200).json(formatReport(cached));
    }

    // Cache miss: compute the report from the costs collection.
    const costs = await computeMonthlyCosts(userid, year, month);

    // Store the computed report (upsert guards against concurrent requests).
    await Report.updateOne(
        { userid, year, month },
        { $set: { costs, computedAt: new Date() } },
        { upsert: true }
    );

    await writeLog('info', 'Accessed /api/report endpoint - computed and cached', req.method, fullUrl, 200);
    return res.status(200).json(formatReport({ userid, year, month, costs }));
});

// Handle unknown routes with the required error JSON shape.
app.use(async (req, res) => {
    const fullUrl = req.originalUrl || req.url;
    await writeLog('warn', 'Route not found', req.method, fullUrl, 404);
    return res.status(404).json({
        id: 'NOT_FOUND',
        message: 'Requested endpoint does not exist'
    });
});

/*
 * Central error handler that converts every error into the required
 * { id, message } JSON shape with a proper HTTP status code.
 */
// eslint-disable-next-line no-unused-vars
app.use(async (err, req, res, next) => {
    const fullUrl = req.originalUrl || req.url;
    let status = 500;
    let id = 'SERVER_ERROR';
    let message = 'Internal server error';

    if (err instanceof ApiError) {
        // Known validation errors raised by our own helpers.
        status = err.status;
        id = err.id;
        message = err.message;
    } else if (err.type === 'entity.parse.failed') {
        // Malformed JSON in the request body.
        status = 400;
        id = 'INVALID_JSON';
        message = 'Request body contains invalid JSON';
    } else if (err instanceof mongoose.Error.ValidationError || err instanceof mongoose.Error.CastError) {
        // Schema-level validation failures from Mongoose.
        status = 400;
        id = 'VALIDATION_ERROR';
        message = err.message;
    }

    await writeLog(status >= 500 ? 'error' : 'warn', `${id}: ${status >= 500 ? err.message : message}`, req.method, fullUrl, status);
    return res.status(status).json({ id, message });
});

// Connect to MongoDB Atlas (if configured) and start the Express server.
async function startServer() {
    if (mongoUri) {
        try {
            // Connect Mongoose to the shared MongoDB Atlas cluster.
            await mongoose.connect(mongoUri);
            logger.info('Connected to MongoDB Atlas');
        } catch (err) {
            logger.error({ err: err.message }, 'MongoDB connection error');
        }
    } else {
        logger.warn('MONGO_URI is not set; running without DB persistence');
    }

    // Start listening for HTTP requests on the configured port.
    app.listen(port, () => {
        logger.info({ port }, 'CostManagerCostOperations service is running');
    });
}

startServer();
