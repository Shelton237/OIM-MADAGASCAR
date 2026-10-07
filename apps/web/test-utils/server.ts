import { setupServer } from "msw/node";

/** Shared MSW server; each test registers the API responses it needs with server.use(). */
export const server = setupServer();
