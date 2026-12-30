/// <reference types="vitest" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { viteStaticCopy } from "vite-plugin-static-copy";
import courseSources from "./courses/courses.json" with { type: "json" };

const isProduction = process.env.NODE_ENV === "production";

// Filter courses based on environment
const coursesToCopy = courseSources
  .filter((course) => !isProduction || !course.devOnly)
  .map((course) => `courses/${course.directory}`);

export default defineConfig({
  base: "/",
  server: {
    headers: {
      "Cross-Origin-Opener-Policy": "same-origin-allow-popups",
    },
  },
  plugins: [
    react(),
    viteStaticCopy({
      targets: [
        ...coursesToCopy.map((course) => ({
          src: course,
          dest: "data",
          rename: { stripBase: 1 }, // drop "courses/"
        })),
        {
          src: "src/assets/images",
          dest: ".",
          rename: { stripBase: 2 }, // drop "src/assets/"
        },
        {
          src: "public/404.html",
          dest: ".",
          rename: { stripBase: 1 }, // drop "public/"
        },
      ],
    }),
  ],

  // Merged Vitest configuration
  test: {
    globals: true,
    environment: "jsdom",
    setupFiles: "./test-setup.ts",
    exclude: ["node_modules", "dist", "e2e/**"],
    coverage: {
      provider: "v8", // or 'istanbul'
      reporter: ["text", "json", "html"], // Generate multiple report formats
      reportsDirectory: "./.coverage", // Where to store the reports
      include: ["src/**/*.{ts,tsx}"], // Files to include in coverage
      exclude: [
        "src/assets/**",
        "src/main.tsx",
        "src/vite-env.d.ts",
        "src/types/**",
        "src/mocks/**",
        "src/contexts/PyodideContext.tsx", // Exclude files that are hard to test
      ],
    },
    css: {
      modules: {
        classNameStrategy: "non-scoped",
      },
    },
  },
});
