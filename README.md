# CostManagerCostOperations

Microservice for the **Cost Manager** project (Asynchronous Server-Side Development), handling cost item creation and cached monthly reporting using the **Computed Design Pattern**.

## Live Service

- Base URL: `https://costmanagercostoperations.onrender.com`
- Endpoints: `POST /api/add` and `GET /api/report?id=<userid>&year=<year>&month=<month>`

## Tech Stack

- Node.js & Express.js
- MongoDB Atlas & Mongoose (`costs`, `reports`, `logs` collections)
- Pino (request and operation logging)
- Render (Web Service)

## Environment Variables

Create a `.env` file (or configure in Render Environment):

    MONGO_URI=mongodb+srv://<user>:<password>@<cluster>.mongodb.net/cost_manager?retryWrites=true&w=majority
    PORT=3005
    LOG_LEVEL=info

## Run Locally

    npm install
    node server.js

## API Usage

- `POST /api/add` — Adds a cost item (`userid`, `description`, `category`, `sum`, `year`, `month`, `day`) and invalidates cached reports for that month.
- `GET /api/report` — Returns expenses grouped by `food`, `health`, `housing`, `sport`, `education` (empty categories return `[]`), using the `reports` cache.
