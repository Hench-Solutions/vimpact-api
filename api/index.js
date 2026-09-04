import { createApp } from '../src/app.js';

// Vercel serverless entry — Express app exported as the handler
const app = await createApp();
export default app;
