import { defineConfig } from "vite";

export default defineConfig({
	"base": "./",
	"build": {
		"rolldownOptions": {
			"input": ["index.html", "with-web-awesome.html", "without-web-awesome.html"]
		}
	}
});
