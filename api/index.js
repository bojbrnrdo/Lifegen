// Vercel's single Node function. The same Express app is used by npm start;
// Vercel's route transform preserves the original request path for the app.
export { default } from '../src/app.js';
