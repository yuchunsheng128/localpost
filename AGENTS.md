# LocalPostman Architecture Overview

## 1. Project Overview
LocalPostman is a cross-platform API client (similar to Postman) designed for testing and debugging HTTP and gRPC requests. It features a React-based frontend and a dual-backend architecture:
- **Web/Development**: A Node.js Express server acts as a proxy to bypass CORS restrictions for HTTP.
- **Desktop**: A Tauri wrapper provides a native MacOS/Windows/Linux experience, using a Rust-based proxy backend for both HTTP and gRPC.

The application allows users to organize requests into collections, manage environments/variables, and inspect responses with syntax highlighting. gRPC support requires the desktop application and involves dynamic proto compilation.

## 2. Protocol Support
- **HTTP**: Standard support for GET, POST, PUT, DELETE, PATCH via both Node.js and Rust proxies.
- **gRPC**: Supported in the desktop version. Users provide the server URL (e.g., `http://localhost:50051`), Service Name, Method Name, and Proto definition. The backend compiles the proto dynamically and executes the unary call.

## 3. Build & Commands
Commands are managed primarily through the root `package.json` and the Tauri CLI.

### Development
- `npm run start`: Runs the Express server and Vite frontend concurrently.
- `npm run client`: Starts the Vite development server (port 5173).
- `npm run server`: Starts the Express proxy server (port 3001).
- `npx tauri dev`: Launches the Tauri desktop application in development mode.

### Production Build
- `npm run build` (inside `client/`): Builds the production assets for the web frontend.
- `npx tauri build`: Compiles the Rust backend and bundles the application for distribution.
  - For MacOS ARM: `npx tauri build --target aarch64-apple-darwin`

## 3. Code Style
- **Frontend**: Written in **TypeScript** using **React 19**. Uses **Tailwind CSS 4** for styling and **Lucide-React** for icons.
- **Backend (Web)**: Simple **Express.js** using CommonJS.
- **Backend (Desktop)**: **Rust** with Tauri 2.0.
- **Naming Conventions**: PascalCase for React components, camelCase for variables and functions (except in Rust where snake_case is standard).

## 4. Testing
- **Status**: There are currently no automated tests implemented in the codebase.
- **Guideline**: If adding tests, prefer **Vitest** for the frontend and standard **Cargo test** for the Rust backend.

## 5. Security
- **Proxy Safety**: The Express server binds to `0.0.0.0` by default. In a production/shared environment, this should be restricted to `localhost`.
- **CORS**: The proxy architecture specifically bypasses browser CORS for testing purposes.
- **Tauri Capabilities**: IPC permissions are managed in `src-tauri/capabilities/default.json`.

## 6. Configuration
- **Tauri**: Configuration is located in `src-tauri/tauri.conf.json`.
- **Frontend**: Managed via `vite.config.ts` and standard environment variables.
- **Proxy**: The frontend identifies its environment by checking `window.__TAURI_INTERNALS__` to decide whether to route requests through the Node.js proxy or the Tauri Rust command.
