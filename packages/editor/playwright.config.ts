import { defineConfig } from "@playwright/test";

// `npx playwright test file-links`, in the editor's terminal: the specs, on the editor this workspace's code makes, where
// Run File has them on the one it runs in.
export default defineConfig({
	"testDir": "./test/in-editor",
	"use": { "baseURL": "http://localhost:5173" },
	"webServer": { "command": "npm run dev", "url": "http://localhost:5173", "reuseExistingServer": true, "timeout": 300_000 }
});
