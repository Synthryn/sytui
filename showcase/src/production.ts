import process from "node:process";

// React picks its development or production build as it loads, so this module is imported first.
process.env.NODE_ENV ??= "production";
