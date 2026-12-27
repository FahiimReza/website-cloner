import * as fs from "fs/promises";
import * as path from "path";
import { v4 as uuidv4 } from "uuid";
import pino from "pino";
import { SiteSpec, DesignTokens, PageRoute, Component, ApiEndpoint, GenerationConfig } from "../types/site-spec.js";
import { AgentTools, createAgentTools } from "./tools.js";

const logger = pino({ name: "generator" });

export interface GeneratorOptions {
  siteSpec: SiteSpec;
  config: GenerationConfig;
  workspacePath: string;
  outputPath: string;
  llmProvider: "openai" | "anthropic" | "kilo-gateway";
  llmModel: string;
  llmApiKey?: string;
  llmBaseUrl?: string;
}

export interface GenerationResult {
  success: boolean;
  outputPath: string;
  filesGenerated: number;
  errors: string[];
  warnings: string[];
}

export class Generator {
  private options: GeneratorOptions;
  private tools: AgentTools;
  private generatedFiles: Set<string> = new Set();
  private errors: string[] = [];
  private warnings: string[] = [];

  constructor(options: GeneratorOptions) {
    this.options = options;
    this.tools = createAgentTools(options.workspacePath, options.outputPath);
  }

  async generate(): Promise<GenerationResult> {
    logger.info("Starting code generation pipeline");

    try {
      await this.setupProjectStructure();
      await this.generateConfiguration();
      await this.generateDesignSystem();
      await this.generateAtomicComponents();
      await this.generateLayoutComponents();
      await this.generateCompositeComponents();
      await this.generateSectionComponents();
      await this.generateApiRoutes();
      await this.generatePages();
      await this.copyAssets();
      await this.generateManifest();

      logger.info({ filesGenerated: this.generatedFiles.size }, "Generation completed");

      return {
        success: this.errors.length === 0,
        outputPath: this.options.outputPath,
        filesGenerated: this.generatedFiles.size,
        errors: this.errors,
        warnings: this.warnings,
      };
    } catch (error) {
      this.errors.push(String(error));
      logger.error({ error: String(error) }, "Generation failed");
      return {
        success: false,
        outputPath: this.options.outputPath,
        filesGenerated: this.generatedFiles.size,
        errors: this.errors,
        warnings: this.warnings,
      };
    }
  }

  private async setupProjectStructure(): Promise<void> {
    const dirs = [
      "app",
      "app/api",
      "components/ui",
      "components/layout",
      "components/sections",
      "components/composite",
      "lib",
      "lib/api",
      "lib/mocks",
      "lib/utils",
      "hooks",
      "types",
      "styles",
      "public/assets/images",
      "public/assets/fonts",
      "public/assets/icons",
    ];

    for (const dir of dirs) {
      await fs.mkdir(path.join(this.options.outputPath, dir), { recursive: true });
    }
  }

  private async generateConfiguration(): Promise<void> {
    await this.generatePackageJson();
    await this.generateTsConfig();
    await this.generateTailwindConfig();
    await this.generateNextConfig();
    await this.generateEnvExample();
    await this.generateEslintConfig();
    await this.generatePrettierConfig();
    await this.generateGitignore();
  }

  private async generatePackageJson(): Promise<void> {
    const pkg = {
      name: "cloned-site",
      version: "1.0.0",
      private: true,
      scripts: {
        dev: "next dev",
        build: "next build",
        start: "next start",
        lint: "next lint",
        typecheck: "tsc --noEmit",
      },
      dependencies: {
        next: "^14.2.0",
        react: "^18.3.0",
        "react-dom": "^18.3.0",
        "lucide-react": "^0.400.0",
        clsx: "^2.1.0",
        "tailwind-merge": "^2.3.0",
        zod: "^3.23.0",
      },
      devDependencies: {
        "@types/node": "^20.14.0",
        "@types/react": "^18.3.0",
        "@types/react-dom": "^18.3.0",
        typescript: "^5.5.0",
        tailwindcss: "^3.4.0",
        postcss: "^8.4.38",
        autoprefixer: "^10.4.19",
        eslint: "^8.57.0",
        "eslint-config-next": "^14.2.0",
        prettier: "^3.3.0",
        "prettier-plugin-tailwindcss": "^0.6.0",
      },
    };

    await this.writeFile("package.json", JSON.stringify(pkg, null, 2));
  }

  private async generateTsConfig(): Promise<void> {
    const tsconfig = {
      compilerOptions: {
        lib: ["dom", "dom.iterable", "esnext"],
        allowJs: true,
        skipLibCheck: true,
        strict: true,
        noEmit: true,
        esModuleInterop: true,
        module: "esnext",
        moduleResolution: "bundler",
        resolveJsonModule: true,
        isolatedModules: true,
        jsx: "preserve",
        incremental: true,
        plugins: [{ name: "next" }],
        paths: {
          "@/*": ["./*"],
        },
        baseUrl: ".",
      },
      include: ["next-env.d.ts", "**/*.ts", "**/*.tsx", ".next/types/**/*.ts"],
      exclude: ["node_modules"],
    };

    await this.writeFile("tsconfig.json", JSON.stringify(tsconfig, null, 2));
  }

  private async generateTailwindConfig(): Promise<void> {
    const tokens = this.options.siteSpec.designTokens;
    const cssVars = this.options.siteSpec.cssVariables;

    const colors: Record<string, string> = {};
    for (const token of tokens.colors) {
      if (token.cssVariable) {
        const name = token.cssVariable.replace("--color-", "");
        colors[name] = `var(${token.cssVariable})`;
      }
    }

    const fontFamily: Record<string, string[]> = {};
    for (const token of tokens.fonts) {
      if (token.cssVariable) {
        const name = token.cssVariable.replace("--font-", "");
        fontFamily[name] = [`var(${token.cssVariable})`, "system-ui", "sans-serif"];
      }
    }

    const spacing: Record<string, string> = {};
    for (const token of tokens.spacing) {
      if (token.cssVariable) {
        const name = token.cssVariable.replace("--spacing-", "");
        spacing[name] = `var(${token.cssVariable})`;
      }
    }

    const borderRadius: Record<string, string> = {};
    for (const token of tokens.borderRadius) {
      if (token.cssVariable) {
        const name = token.cssVariable.replace("--radius-", "");
        borderRadius[name] = `var(${token.cssVariable})`;
      }
    }

    const boxShadow: Record<string, string> = {};
    for (const token of tokens.shadows) {
      if (token.cssVariable) {
        const name = token.cssVariable.replace("--shadow-", "");
        boxShadow[name] = `var(${token.cssVariable})`;
      }
    }

    const zIndex: Record<string, string> = {};
    for (const token of tokens.zIndices) {
      if (token.cssVariable) {
        const name = token.cssVariable.replace("--z-", "");
        zIndex[name] = `var(${token.cssVariable})`;
      }
    }

    const transitionDuration: Record<string, string> = {};
    const transitionTimingFunction: Record<string, string> = {};
    for (const token of tokens.transitions) {
      if (token.cssVariable) {
        const name = token.cssVariable.replace("--transition-", "");
        transitionDuration[name] = `var(${token.cssVariable})`;
        transitionTimingFunction[name] = "ease";
      }
    }

    const screens: Record<string, string> = {};
    for (const token of tokens.breakpoints) {
      if (token.minWidth) {
        screens[token.name] = `${token.minWidth}px`;
      }
    }

    const config = `/** @type {import('tailwindcss').Config} */
module.exports = {
  darkMode: "class",
  content: [
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: ${JSON.stringify(colors, null, 6)},
      fontFamily: ${JSON.stringify(fontFamily, null, 6)},
      spacing: ${JSON.stringify(spacing, null, 6)},
      borderRadius: ${JSON.stringify(borderRadius, null, 6)},
      boxShadow: ${JSON.stringify(boxShadow, null, 6)},
      zIndex: ${JSON.stringify(zIndex, null, 6)},
      transitionDuration: ${JSON.stringify(transitionDuration, null, 6)},
      transitionTimingFunction: ${JSON.stringify(transitionTimingFunction, null, 6)},
      screens: ${JSON.stringify(screens, null, 6)},
    },
  },
  plugins: [],
};`;

    await this.writeFile("tailwind.config.ts", config);
  }

  private async generateNextConfig(): Promise<void> {
    const config = `/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: '**',
      },
    ],
    formats: ['image/avif', 'image/webp'],
  },
  experimental: {
    optimizePackageImports: ['lucide-react'],
  },
};

module.exports = nextConfig;`;

    await this.writeFile("next.config.js", config);
  }

  private async generateEnvExample(): Promise<void> {
    const content = `# Database
DATABASE_URL=

# Auth
NEXTAUTH_SECRET=
NEXTAUTH_URL=

# API
NEXT_PUBLIC_API_URL=

# Analytics
NEXT_PUBLIC_GA_ID=

# Feature flags
NEXT_PUBLIC_ENABLE_FEATURE_X=false`;

    await this.writeFile(".env.example", content);
  }

  private async generateEslintConfig(): Promise<void> {
    const config = `module.exports = {
  extends: ["next/core-web-vitals"],
  rules: {
    "@typescript-eslint/no-unused-vars": "warn",
    "react/no-unescaped-entities": "off",
  },
};`;

    await this.writeFile("eslint.config.js", config);
  }

  private async generatePrettierConfig(): Promise<void> {
    const config = `module.exports = {
  plugins: ["prettier-plugin-tailwindcss"],
  semi: true,
  singleQuote: true,
  tabWidth: 2,
  trailingComma: "es5",
  printWidth: 100,
};`;

    await this.writeFile("prettier.config.js", config);
  }

  private async generateGitignore(): Promise<void> {
    const content = `# dependencies
node_modules
.pnp
.pnp.js

# testing
coverage

# next.js
.next/
out/
build

# production
dist

# misc
.DS_Store
*.pem

# debug
npm-debug.log*
yarn-debug.log*
yarn-error.log*

# local env files
.env*.local
.env

# vercel
.vercel

# typescript
*.tsbuildinfo
next-env.d.ts

# IDE
.idea
.vscode
*.swp
*.swo`;

    await this.writeFile(".gitignore", content);
  }

  private async generateDesignSystem(): Promise<void> {
    await this.generateCssVariables();
    await this.generateGlobalStyles();
    await this.generateUtils();
    await this.generateThemeProvider();
  }

  private async generateCssVariables(): Promise<void> {
    const tokens = this.options.siteSpec.designTokens;
    let css = ":root {\n";

    for (const token of tokens.colors) {
      if (token.cssVariable) {
        css += `  ${token.cssVariable}: ${token.value};\n`;
      }
    }

    for (const token of tokens.fonts) {
      if (token.cssVariable) {
        css += `  ${token.cssVariable}: ${token.family}, system-ui, sans-serif;\n`;
      }
    }

    for (const token of tokens.spacing) {
      if (token.cssVariable) {
        css += `  ${token.cssVariable}: ${token.value}${token.unit};\n`;
      }
    }

    for (const token of tokens.borderRadius) {
      if (token.cssVariable) {
        css += `  ${token.cssVariable}: ${token.value};\n`;
      }
    }

    for (const token of tokens.shadows) {
      if (token.cssVariable) {
        css += `  ${token.cssVariable}: ${token.value};\n`;
      }
    }

    for (const token of tokens.zIndices) {
      if (token.cssVariable) {
        css += `  ${token.cssVariable}: ${token.value};\n`;
      }
    }

    for (const token of tokens.transitions) {
      if (token.cssVariable) {
        css += `  ${token.cssVariable}: ${token.value};\n`;
      }
    }

    css += "}\n\n";

    css += ".dark {\n";
    for (const token of tokens.colors) {
      if (token.cssVariable && token.semanticRole) {
        const darkVar = token.cssVariable.replace("--color-", "--color-dark-");
        css += `  ${darkVar}: ${token.value};\n`;
      }
    }
    css += "}\n";

    await this.writeFile("styles/variables.css", css);
  }

  private async generateGlobalStyles(): Promise<void> {
    const content = `@tailwind base;
@tailwind components;
@tailwind utilities;

@import "./variables.css";

* {
  box-sizing: border-box;
  padding: 0;
  margin: 0;
}

html {
  scroll-behavior: smooth;
}

body {
  color: var(--color-text);
  background: var(--color-background);
  font-family: var(--font-sans), system-ui, sans-serif;
  font-size: 16px;
  line-height: 1.5;
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
}

:focus-visible {
  outline: 2px solid var(--color-focus);
  outline-offset: 2px;
}

::selection {
  background-color: var(--color-primary);
  color: var(--color-primary-foreground);
}

img {
  max-width: 100%;
  height: auto;
  display: block;
}

a {
  color: inherit;
  text-decoration: none;
}

button {
  font-family: inherit;
  font-size: inherit;
  line-height: inherit;
}

input, textarea, select {
  font-family: inherit;
  font-size: inherit;
  line-height: inherit;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}`;

    await this.writeFile("styles/globals.css", content);
  }

  private async generateUtils(): Promise<void> {
    const content = `import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatCurrency(amount: number, currency = "USD"): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
  }).format(amount);
}

export function formatDate(date: string | Date, options?: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat("en-US", options).format(new Date(date));
}

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^\\w\\s-]/g, "")
    .replace(/[\\s_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function debounce<T extends (...args: unknown[]) => unknown>(
  fn: T,
  delay: number
): (...args: Parameters<T>) => void {
  let timeoutId: NodeJS.Timeout;
  return (...args: Parameters<T>) => {
    clearTimeout(timeoutId);
    timeoutId = setTimeout(() => fn(...args), delay);
  };
}`;

    await this.writeFile("lib/utils.ts", content);
  }

  private async generateThemeProvider(): Promise<void> {
    const content = `"use client";

import { createContext, useContext, useEffect, useState, ReactNode } from "react";

type Theme = "light" | "dark" | "system";

interface ThemeContextType {
  theme: Theme;
  setTheme: (theme: Theme) => void;
  resolvedTheme: "light" | "dark";
}

const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<Theme>("system");
  const [resolvedTheme, setResolvedTheme] = useState<"light" | "dark">("light");
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
    const stored = localStorage.getItem("theme") as Theme | null;
    if (stored) {
      setTheme(stored);
    }
  }, []);

  useEffect(() => {
    if (!mounted) return;

    const root = window.document.documentElement;
    root.classList.remove("light", "dark");

    let resolved: "light" | "dark";

    if (theme === "system") {
      resolved = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    } else {
      resolved = theme;
    }

    root.classList.add(resolved);
    setResolvedTheme(resolved);
    localStorage.setItem("theme", theme);
  }, [theme, mounted]);

  useEffect(() => {
    if (!mounted || theme !== "system") return;

    const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
    const handleChange = () => {
      const root = window.document.documentElement;
      root.classList.remove("light", "dark");
      const resolved = mediaQuery.matches ? "dark" : "light";
      root.classList.add(resolved);
      setResolvedTheme(resolved);
    };

    mediaQuery.addEventListener("change", handleChange);
    return () => mediaQuery.removeEventListener("change", handleChange);
  }, [theme, mounted]);

  if (!mounted) {
    return <>{children}</>;
  }

  return (
    <ThemeContext.Provider value={{ theme, setTheme, resolvedTheme }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  const context = useContext(ThemeContext);
  if (context === undefined) {
    throw new Error("useTheme must be used within a ThemeProvider");
  }
  return context;
}`;

    await this.writeFile("components/providers/ThemeProvider.tsx", content);
  }

  private async generateAtomicComponents(): Promise<void> {
    await this.generateButton();
    await this.generateInput();
    await this.generateCard();
    await this.generateBadge();
    await this.generateAvatar();
    await this.generateIconComponent();
    await this.generateIndexExports("ui");
  }

  private async generateButton(): Promise<void> {
    const content = `"use client";

import { forwardRef, ButtonHTMLAttributes } from "react";
import { cn } from "@/lib/utils";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "secondary" | "outline" | "ghost" | "destructive";
  size?: "sm" | "md" | "lg" | "xl";
  loading?: boolean;
  icon?: React.ReactNode;
  iconPosition?: "left" | "right";
  fullWidth?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = "primary", size = "md", loading, icon, iconPosition = "left", fullWidth, disabled, children, ...props }, ref) => {
    const baseStyles = "inline-flex items-center justify-center font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50";
    
    const variants = {
      primary: "bg-[var(--color-primary)] text-[var(--color-primary-foreground)] hover:bg-[var(--color-primary)]/90",
      secondary: "bg-[var(--color-secondary)] text-[var(--color-secondary-foreground)] hover:bg-[var(--color-secondary)]/80",
      outline: "border border-[var(--color-border)] bg-transparent hover:bg-[var(--color-accent)] hover:text-[var(--color-accent-foreground)]",
      ghost: "hover:bg-[var(--color-accent)] hover:text-[var(--color-accent-foreground)]",
      destructive: "bg-[var(--color-destructive)] text-[var(--color-destructive-foreground)] hover:bg-[var(--color-destructive)]/90",
    };
    
    const sizes = {
      sm: "h-9 rounded-[var(--radius-sm)] px-3 text-sm",
      md: "h-10 rounded-[var(--radius-md)] px-4 py-2",
      lg: "h-11 rounded-[var(--radius-lg)] px-8 text-lg",
      xl: "h-12 rounded-[var(--radius-xl)] px-10 text-xl",
    };

    return (
      <button
        ref={ref}
        className={cn(baseStyles, variants[variant], sizes[size], fullWidth && "w-full", className)}
        disabled={disabled || loading}
        {...props}
      >
        {loading && (
          <svg className="mr-2 h-4 w-4 animate-spin" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
          </svg>
        )}
        {icon && iconPosition === "left" && <span className="mr-2">{icon}</span>}
        {children}
        {icon && iconPosition === "right" && <span className="ml-2">{icon}</span>}
      </button>
    );
  }
);

Button.displayName = "Button";`;

    await this.writeFile("components/ui/Button/Button.tsx", content);
  }

  private async generateInput(): Promise<void> {
    const content = `"use client";

import { forwardRef, InputHTMLAttributes, TextareaHTMLAttributes, SelectHTMLAttributes } from "react";
import { cn } from "@/lib/utils";

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  error?: string;
  helperText?: string;
  fullWidth?: boolean;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(
  ({ className, label, error, helperText, fullWidth, id, ...props }, ref) => {
    const inputId = id || label?.toLowerCase().replace(/\\s+/g, "-");

    return (
      <div className={cn("w-full", fullWidth && "w-full")}>
        {label && (
          <label htmlFor={inputId} className="block text-sm font-medium text-[var(--color-text)] mb-1.5">
            {label}
          </label>
        )}
        <input
          ref={ref}
          id={inputId}
          className={cn(
            "flex h-10 w-full rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-background)] px-3 py-2 text-[var(--color-text)] placeholder:text-[var(--color-text-muted)]",
            "focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)] focus:border-transparent",
            "disabled:cursor-not-allowed disabled:opacity-50",
            "transition-colors duration-200",
            error && "border-[var(--color-destructive)] focus:ring-[var(--color-destructive)]",
            className
          )}
          aria-invalid={error ? "true" : "false"}
          aria-describedby={error ? inputId + "-error" : helperText ? inputId + "-helper" : undefined}
          {...props}
        />
        {error && (
          <p id={inputId + "-error"} className="mt-1.5 text-sm text-[var(--color-destructive)]" role="alert">
            {error}
          </p>
        )}
        {helperText && !error && (
          <p id={inputId + "-helper"} className="mt-1.5 text-sm text-[var(--color-text-muted)]">
            {helperText}
          </p>
        )}
      </div>
    );
  }
);

Input.displayName = "Input";

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  label?: string;
  error?: string;
  helperText?: string;
  fullWidth?: boolean;
}

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(
  ({ className, label, error, helperText, fullWidth, id, ...props }, ref) => {
    const textareaId = id || label?.toLowerCase().replace(/\\s+/g, "-");

    return (
      <div className={cn("w-full", fullWidth && "w-full")}>
        {label && (
          <label htmlFor={textareaId} className="block text-sm font-medium text-[var(--color-text)] mb-1.5">
            {label}
          </label>
        )}
        <textarea
          ref={ref}
          id={textareaId}
          className={cn(
            "flex min-h-[80px] w-full rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-background)] px-3 py-2 text-[var(--color-text)] placeholder:text-[var(--color-text-muted)]",
            "focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)] focus:border-transparent",
            "disabled:cursor-not-allowed disabled:opacity-50",
            "transition-colors duration-200",
            error && "border-[var(--color-destructive)] focus:ring-[var(--color-destructive)]",
            className
          )}
          aria-invalid={error ? "true" : "false"}
          aria-describedby={error ? textareaId + "-error" : helperText ? textareaId + "-helper" : undefined}
          {...props}
        />
        {error && (
          <p id={textareaId + "-error"} className="mt-1.5 text-sm text-[var(--color-destructive)]" role="alert">
            {error}
          </p>
        )}
        {helperText && !error && (
          <p id={textareaId + "-helper"} className="mt-1.5 text-sm text-[var(--color-text-muted)]">
            {helperText}
          </p>
        )}
      </div>
    );
  }
);

Textarea.displayName = "Textarea";

export interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  label?: string;
  error?: string;
  helperText?: string;
  options: Array<{ value: string; label: string }>;
  placeholder?: string;
  fullWidth?: boolean;
}

export const Select = forwardRef<HTMLSelectElement, SelectProps>(
  ({ className, label, error, helperText, options, placeholder, fullWidth, id, ...props }, ref) => {
    const selectId = id || label?.toLowerCase().replace(/\\s+/g, "-");

    return (
      <div className={cn("w-full", fullWidth && "w-full")}>
        {label && (
          <label htmlFor={selectId} className="block text-sm font-medium text-[var(--color-text)] mb-1.5">
            {label}
          </label>
        )}
        <select
          ref={ref}
          id={selectId}
          className={cn(
            "flex h-10 w-full rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-background)] px-3 py-2 text-[var(--color-text)]",
            "focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)] focus:border-transparent",
            "disabled:cursor-not-allowed disabled:opacity-50",
            "transition-colors duration-200",
            error && "border-[var(--color-destructive)] focus:ring-[var(--color-destructive)]",
            className
          )}
          aria-invalid={error ? "true" : "false"}
          aria-describedby={error ? selectId + "-error" : helperText ? selectId + "-helper" : undefined}
          {...props}
        >
          {placeholder && (
            <option value="" disabled>
              {placeholder}
            </option>
          )}
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        {error && (
          <p id={selectId + "-error"} className="mt-1.5 text-sm text-[var(--color-destructive)]" role="alert">
            {error}
          </p>
        )}
        {helperText && !error && (
          <p id={selectId + "-helper"} className="mt-1.5 text-sm text-[var(--color-text-muted)]">
            {helperText}
          </p>
        )}
      </div>
    );
  }
);

Select.displayName = "Select";`;

    await this.writeFile("components/ui/Input/Input.tsx", content);
  }

  private async generateCard(): Promise<void> {
    const content = `"use client";

import { HTMLAttributes, forwardRef } from "react";
import { cn } from "@/lib/utils";

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  variant?: "default" | "outlined" | "elevated";
  padding?: "none" | "sm" | "md" | "lg";
  hover?: boolean;
}

export const Card = forwardRef<HTMLDivElement, CardProps>(
  ({ className, variant = "default", padding = "md", hover = false, children, ...props }, ref) => {
    const variants = {
      default: "bg-[var(--color-surface)] border border-[var(--color-border)]",
      outlined: "bg-transparent border-2 border-[var(--color-border)]",
      elevated: "bg-[var(--color-surface)] shadow-[var(--shadow-lg)] border-none",
    };

    const paddings = {
      none: "",
      sm: "p-4",
      md: "p-6",
      lg: "p-8",
    };

    return (
      <div
        ref={ref}
        className={cn(
          "rounded-[var(--radius-lg)] transition-all duration-200",
          variants[variant],
          paddings[padding],
          hover && "hover:shadow-[var(--shadow-xl)] hover:-translate-y-0.5",
          className
        )}
        {...props}
      >
        {children}
      </div>
    );
  }
);

Card.displayName = "Card";

export const CardHeader = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(
  ({ className, children, ...props }, ref) => (
    <div ref={ref} className={cn("mb-4", className)} {...props}>
      {children}
    </div>
  )
);
CardHeader.displayName = "CardHeader";

export const CardTitle = forwardRef<HTMLHeadingElement, HTMLAttributes<HTMLHeadingElement>>(
  ({ className, children, ...props }, ref) => (
    <h3 ref={ref} className={cn("text-xl font-semibold text-[var(--color-text)]", className)} {...props}>
      {children}
    </h3>
  )
);
CardTitle.displayName = "CardTitle";

export const CardDescription = forwardRef<HTMLParagraphElement, HTMLAttributes<HTMLParagraphElement>>(
  ({ className, children, ...props }, ref) => (
    <p ref={ref} className={cn("text-sm text-[var(--color-text-muted)] mt-1", className)} {...props}>
      {children}
    </p>
  )
);
CardDescription.displayName = "CardDescription";

export const CardContent = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(
  ({ className, children, ...props }, ref) => (
    <div ref={ref} className={cn("text-[var(--color-text)]", className)} {...props}>
      {children}
    </div>
  )
);
CardContent.displayName = "CardContent";

export const CardFooter = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(
  ({ className, children, ...props }, ref) => (
    <div ref={ref} className={cn("mt-4 flex items-center", className)} {...props}>
      {children}
    </div>
  )
);
CardFooter.displayName = "CardFooter";`;

    await this.writeFile("components/ui/Card/Card.tsx", content);
  }

  private async generateBadge(): Promise<void> {
    const content = `"use client";

import { HTMLAttributes, forwardRef } from "react";
import { cn } from "@/lib/utils";

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  variant?: "default" | "secondary" | "destructive" | "outline" | "success" | "warning" | "info";
  size?: "sm" | "md" | "lg";
  dot?: boolean;
}

export const Badge = forwardRef<HTMLSpanElement, BadgeProps>(
  ({ className, variant = "default", size = "md", dot, children, ...props }, ref) => {
    const variants = {
      default: "bg-[var(--color-primary)] text-[var(--color-primary-foreground)]",
      secondary: "bg-[var(--color-secondary)] text-[var(--color-secondary-foreground)]",
      destructive: "bg-[var(--color-destructive)] text-[var(--color-destructive-foreground)]",
      outline: "text-[var(--color-text)] border border-[var(--color-border)]",
      success: "bg-[var(--color-success)] text-[var(--color-success-foreground)]",
      warning: "bg-[var(--color-warning)] text-[var(--color-warning-foreground)]",
      info: "bg-[var(--color-info)] text-[var(--color-info-foreground)]",
    };

    const sizes = {
      sm: "px-2 py-0.5 text-xs",
      md: "px-2.5 py-1 text-sm",
      lg: "px-3 py-1.5 text-base",
    };

    return (
      <span
        ref={ref}
        className={cn(
          "inline-flex items-center font-medium rounded-[var(--radius-full)] transition-colors",
          variants[variant],
          sizes[size],
          className
        )}
        {...props}
      >
        {dot && (
          <span className={cn("mr-1.5 h-1.5 w-1.5 rounded-full", variants[variant].replace("bg-", "bg-").replace("text-", "bg-"))} />
        )}
        {children}
      </span>
    );
  }
);

Badge.displayName = "Badge";`;

    await this.writeFile("components/ui/Badge/Badge.tsx", content);
  }

  private async generateAvatar(): Promise<void> {
    const content = `"use client";

import { forwardRef, ImgHTMLAttributes } from "react";
import { cn } from "@/lib/utils";

export interface AvatarProps extends ImgHTMLAttributes<HTMLImageElement> {
  name?: string;
  size?: "xs" | "sm" | "md" | "lg" | "xl" | "2xl";
  shape?: "circle" | "square";
  fallback?: React.ReactNode;
}

export const Avatar = forwardRef<HTMLImageElement, AvatarProps>(
  ({ className, name, size = "md", shape = "circle", fallback, src, onError, ...props }, ref) => {
    const sizes = {
      xs: "h-6 w-6 text-xs",
      sm: "h-8 w-8 text-sm",
      md: "h-10 w-10 text-base",
      lg: "h-12 w-12 text-lg",
      xl: "h-16 w-16 text-xl",
      "2xl": "h-24 w-24 text-2xl",
    };

    const shapes = {
      circle: "rounded-full",
      square: "rounded-[var(--radius-lg)]",
    };

    const [imageError, setImageError] = useState(false);

    const handleError = (e: React.SyntheticEvent<HTMLImageElement>) => {
      setImageError(true);
      onError?.(e);
    };

    const initials = name
      ?.split(" ")
      .map((n) => n[0])
      .join("")
      .toUpperCase()
      .slice(0, 2);

    if (imageError || !src) {
      return (
        <div
          ref={ref}
          className={cn(
            "inline-flex items-center justify-center font-medium bg-[var(--color-muted)] text-[var(--color-muted-foreground)]",
            sizes[size],
            shapes[shape],
            className
          )}
          {...props}
        >
          {fallback || initials || "?"}
        </div>
      );
    }

    return (
      <img
        ref={ref}
        src={src}
        alt={name || ""}
        className={cn("object-cover", sizes[size], shapes[shape], className)}
        onError={handleError}
        {...props}
      />
    );
  }
);

Avatar.displayName = "Avatar";`;

    await this.writeFile("components/ui/Avatar/Avatar.tsx", content);
  }

  private async generateIconComponent(): Promise<void> {
    const content = `"use client";

import { createLucideIcon } from "lucide-react";

export const Icon = createLucideIcon;`;

    await this.writeFile("components/ui/Icon/Icon.tsx", content);
  }

  private async generateIndexExports(category: string): Promise<void> {
    const dir = path.join(this.options.outputPath, "components", category);
    const files = await fs.readdir(dir);
    const exports = files
      .filter((f) => f.endsWith(".tsx") && !f.includes(".test.") && !f.includes(".stories."))
      .map((f) => {
        const name = f.replace(".tsx", "");
        return `export * from "./${name}/${name}";`;
      })
      .join("\n");

    await this.writeFile(`components/${category}/index.ts`, exports);
  }

  private async generateLayoutComponents(): Promise<void> {
    await this.generateContainer();
    await this.generateGrid();
    await this.generateHeader();
    await this.generateFooter();
    await this.generateNavigation();
    await this.generateSidebar();
    await this.generateIndexExports("layout");
  }

  private async generateContainer(): Promise<void> {
    const content = `"use client";

import { HTMLAttributes, forwardRef } from "react";
import { cn } from "@/lib/utils";

export interface ContainerProps extends HTMLAttributes<HTMLDivElement> {
  size?: "sm" | "md" | "lg" | "xl" | "full";
  fluid?: boolean;
}

export const Container = forwardRef<HTMLDivElement, ContainerProps>(
  ({ className, size = "lg", fluid, children, ...props }, ref) => {
    const sizes = {
      sm: "max-w-3xl",
      md: "max-w-5xl",
      lg: "max-w-7xl",
      xl: "max-w-[80rem]",
      full: "max-w-full",
    };

    return (
      <div
        ref={ref}
        className={cn(
          "mx-auto px-4 sm:px-6 lg:px-8",
          fluid ? "w-full" : sizes[size],
          className
        )}
        {...props}
      >
        {children}
      </div>
    );
  }
);

Container.displayName = "Container";`;

    await this.writeFile("components/layout/Container/Container.tsx", content);
  }

  private async generateGrid(): Promise<void> {
    const content = `"use client";

import { HTMLAttributes, forwardRef } from "react";
import { cn } from "@/lib/utils";

export interface GridProps extends HTMLAttributes<HTMLDivElement> {
  cols?: number | { base?: number; sm?: number; md?: number; lg?: number; xl?: number };
  gap?: number | { base?: number; sm?: number; md?: number; lg?: number; xl?: number };
}

export const Grid = forwardRef<HTMLDivElement, GridProps>(
  ({ className, cols = 1, gap = 4, children, ...props }, ref) => {
    const getCols = (c: GridProps["cols"]) => {
      if (typeof c === "number") return "grid-cols-" + c;
      const parts: string[] = [];
      if (c.base) parts.push("grid-cols-" + c.base);
      if (c.sm) parts.push("sm:grid-cols-" + c.sm);
      if (c.md) parts.push("md:grid-cols-" + c.md);
      if (c.lg) parts.push("lg:grid-cols-" + c.lg);
      if (c.xl) parts.push("xl:grid-cols-" + c.xl);
      return parts.join(" ");
    };

    const getGap = (g: GridProps["gap"]) => {
      if (typeof g === "number") return "gap-" + g;
      const parts: string[] = [];
      if (g.base) parts.push("gap-" + g.base);
      if (g.sm) parts.push("sm:gap-" + g.sm);
      if (g.md) parts.push("md:gap-" + g.md);
      if (g.lg) parts.push("lg:gap-" + g.lg);
      if (g.xl) parts.push("xl:gap-" + g.xl);
      return parts.join(" ");
    };

    return (
      <div
        ref={ref}
        className={cn("grid", getCols(cols), getGap(gap), className)}
        {...props}
      >
        {children}
      </div>
    );
  }
);

Grid.displayName = "Grid";`;

    await this.writeFile("components/layout/Grid/Grid.tsx", content);
  }

  private async generateHeader(): Promise<void> {
    const content = `"use client";

import { FC } from "react";
import Link from "next/link";
import { Container } from "@/components/layout/Container";
import { Button } from "@/components/ui/Button";
import { Navigation } from "@/components/layout/Navigation";
import { cn } from "@/lib/utils";

interface HeaderProps {
  logo?: React.ReactNode;
  logoHref?: string;
  className?: string;
}

export const Header: FC<HeaderProps> = ({ logo, logoHref = "/", className }) => {
  return (
    <header className={cn("sticky top-0 z-[var(--z-sticky)] w-full border-b border-[var(--color-border)] bg-[var(--color-background)]/95 backdrop-blur supports-[backdrop-filter]:bg-[var(--color-background)]/60", className)}>
      <Container className="flex h-16 items-center justify-between">
        <div className="flex items-center gap-8">
          {logo ? (
            <Link href={logoHref} className="flex items-center" aria-label="Home">
              {logo}
            </Link>
          ) : (
            <Link href={logoHref} className="font-bold text-xl text-[var(--color-text)]">
              Site Name
            </Link>
          )}
          <Navigation />
        </div>
        <div className="flex items-center gap-4">
          <Button variant="ghost" size="sm">Sign in</Button>
          <Button size="sm">Get Started</Button>
        </div>
      </Container>
    </header>
  );
};`;

    await this.writeFile("components/layout/Header/Header.tsx", content);
  }

  private async generateFooter(): Promise<void> {
    const content = `"use client";

import { FC } from "react";
import Link from "next/link";
import { Container } from "@/components/layout/Container";
import { Grid } from "@/components/layout/Grid";
import { cn } from "@/lib/utils";

interface FooterProps {
  className?: string;
  copyright?: string;
  links?: Record<string, Array<{ label: string; href: string }>>;
  social?: Array<{ label: string; href: string; icon: React.ReactNode }>;
}

export const Footer: FC<FooterProps> = ({ className, copyright, links, social }) => {
  return (
    <footer className={cn("border-t border-[var(--color-border)] bg-[var(--color-surface)]", className)}>
      <Container className="py-12 lg:py-16">
        <Grid cols={{ base: 1, sm: 2, lg: 4 }} gap={8} className="mb-12">
          <div className="space-y-4">
            <p className="font-bold text-lg text-[var(--color-text)]">Site Name</p>
            <p className="text-sm text-[var(--color-text-muted)]">
              Building the future of web cloning technology.
            </p>
            {social && (
              <div className="flex gap-4">
                {social.map((item, i) => (
                  <a key={i} href={item.href} className="text-[var(--color-text-muted)] hover:text-[var(--color-text)] transition-colors" aria-label={item.label} target="_blank" rel="noopener noreferrer">
                    {item.icon}
                  </a>
                ))}
              </div>
            )}
          </div>
          {links && Object.entries(links).map(([category, items]) => (
            <div key={category}>
              <h4 className="font-semibold text-[var(--color-text)] mb-3">{category}</h4>
              <ul className="space-y-2">
                {items.map((item, i) => (
                  <li key={i}>
                    <Link href={item.href} className="text-sm text-[var(--color-text-muted)] hover:text-[var(--color-text)] transition-colors">
                      {item.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </Grid>
        <div className="border-t border-[var(--color-border)] pt-8 text-center text-sm text-[var(--color-text-muted)]">
          <p>{copyright || "© " + new Date().getFullYear() + " Site Name. All rights reserved."}</p>
        </div>
      </Container>
    </footer>
  );
};`;

    await this.writeFile("components/layout/Footer/Footer.tsx", content);
  }

  private async generateNavigation(): Promise<void> {
    const content = `"use client";

import { FC, useState } from "react";
import Link from "next/link";
import { cn } from "@/lib/utils";
import { Menu, X, ChevronDown } from "lucide-react";

interface NavItem {
  label: string;
  href?: string;
  children?: NavItem[];
  external?: boolean;
}

interface NavigationProps {
  items?: NavItem[];
  className?: string;
}

export const Navigation: FC<NavigationProps> = ({ items = [], className }) => {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [openDropdown, setOpenDropdown] = useState<string | null>(null);

  const defaultItems: NavItem[] = [
    { label: "Features", href: "/features" },
    { label: "Pricing", href: "/pricing" },
    { label: "Docs", href: "/docs" },
    { label: "Blog", href: "/blog" },
    { label: "About", href: "/about" },
  ];

  const navItems = items.length > 0 ? items : defaultItems;

  return (
    <nav className={cn("flex items-center gap-6", className)} aria-label="Main navigation">
      <ul className="hidden md:flex items-center gap-1" role="menubar">
        {navItems.map((item) => (
          <li key={item.label} className="relative">
            {item.children ? (
              <div className="relative">
                <button
                  className={cn(
                    "flex items-center gap-1 px-3 py-2 text-sm font-medium text-[var(--color-text-muted)] hover:text-[var(--color-text)] transition-colors rounded-[var(--radius-md)]",
                    openDropdown === item.label && "text-[var(--color-text)] bg-[var(--color-accent)]"
                  )}
                  onMouseEnter={() => setOpenDropdown(item.label!)}
                  onMouseLeave={() => setOpenDropdown(null)}
                  aria-expanded={openDropdown === item.label}
                  aria-haspopup="true"
                  role="menuitem"
                >
                  {item.label}
                  <ChevronDown className="h-4 w-4" />
                </button>
                {openDropdown === item.label && (
                  <div className="absolute left-0 top-full mt-2 w-48 rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface)] shadow-[var(--shadow-lg)] py-2" role="menu">
                    {item.children!.map((child, i) => (
                      <Link
                        key={i}
                        href={child.href}
                        className="block px-4 py-2 text-sm text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:bg-[var(--color-accent)]"
                        role="menuitem"
                      >
                        {child.label}
                      </Link>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <Link
                href={item.href}
                className={cn(
                  "px-3 py-2 text-sm font-medium text-[var(--color-text-muted)] hover:text-[var(--color-text)] transition-colors rounded-[var(--radius-md)]",
                  item.external && "cursor-pointer"
                )}
                role="menuitem"
                target={item.external ? "_blank" : undefined}
                rel={item.external ? "noopener noreferrer" : undefined}
              >
                {item.label}
              </Link>
            )}
          </li>
        ))}
      </ul>
      <button
        className="md:hidden p-2 text-[var(--color-text-muted)] hover:text-[var(--color-text)] transition-colors rounded-[var(--radius-md)]"
        onClick={() => setMobileOpen(!mobileOpen)}
        aria-expanded={mobileOpen}
        aria-controls="mobile-menu"
        aria-label={mobileOpen ? "Close menu" : "Open menu"}
      >
        {mobileOpen ? <X className="h-6 w-6" /> : <Menu className="h-6 w-6" />}
      </button>
      {mobileOpen && (
        <div id="mobile-menu" className="md:hidden absolute top-full left-0 right-0 border-t border-[var(--color-border)] bg-[var(--color-background)] shadow-[var(--shadow-lg)] py-4">
          <ul className="px-4 space-y-2" role="menu">
            {navItems.map((item) => (
              <li key={item.label}>
                {item.children ? (
                  <div>
                    <button
                      className="w-full flex items-center justify-between px-3 py-2 text-sm font-medium text-[var(--color-text)]"
                      onClick={() => setOpenDropdown(openDropdown === item.label ? null : item.label!)}
                      aria-expanded={openDropdown === item.label}
                    >
                      {item.label}
                      <ChevronDown className={cn("h-4 w-4 transition-transform", openDropdown === item.label && "rotate-180")} />
                    </button>
                    {openDropdown === item.label && (
                      <ul className="pl-4 space-y-1 pt-2 pb-2 border-t border-[var(--color-border)]">
                        {item.children!.map((child, i) => (
                          <li key={i}>
                            <Link
                              href={child.href}
                              className="block px-3 py-2 text-sm text-[var(--color-text-muted)] hover:text-[var(--color-text)]"
                              onClick={() => setMobileOpen(false)}
                            >
                              {child.label}
                            </Link>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ) : (
                  <Link
                    href={item.href}
                    className="block px-3 py-2 text-sm font-medium text-[var(--color-text-muted)] hover:text-[var(--color-text)]"
                    onClick={() => setMobileOpen(false)}
                    role="menuitem"
                  >
                    {item.label}
                  </Link>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </nav>
  );
};`;

    await this.writeFile("components/layout/Navigation/Navigation.tsx", content);
  }

  private async generateSidebar(): Promise<void> {
    const content = `"use client";

import { FC, useState } from "react";
import Link from "next/link";
import { cn } from "@/lib/utils";
import { ChevronRight, ChevronDown, X } from "lucide-react";

interface SidebarItem {
  label: string;
  href?: string;
  icon?: React.ReactNode;
  children?: SidebarItem[];
  badge?: string;
}

interface SidebarProps {
  items: SidebarItem[];
  className?: string;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
}

export const Sidebar: FC<SidebarProps> = ({ items, className, collapsed = false, onToggleCollapse }) => {
  const [openGroups, setOpenGroups] = useState<Set<string>>(new Set());

  const toggleGroup = (label: string) => {
    const next = new Set(openGroups);
    if (next.has(label)) next.delete(label);
    else next.add(label);
    setOpenGroups(next);
  };

  return (
    <aside className={cn("fixed left-0 top-0 z-[var(--z-sidebar)] h-screen border-r border-[var(--color-border)] bg-[var(--color-surface)] transition-all duration-300", collapsed ? "w-16" : "w-64", className)}>
      <div className="flex h-full flex-col">
        <div className={cn("flex h-16 items-center justify-between border-b border-[var(--color-border)] px-4", collapsed && "justify-center")}>
          {!collapsed && <span className="font-bold text-lg text-[var(--color-text)]">Site Name</span>}
          <button
            onClick={onToggleCollapse}
            className={cn("p-2 text-[var(--color-text-muted)] hover:text-[var(--color-text)] transition-colors rounded-[var(--radius-md)]", collapsed && "mx-auto")}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            aria-expanded={!collapsed}
          >
            {collapsed ? <ChevronRight className="h-5 w-5" /> : <X className="h-5 w-5" />}
          </button>
        </div>
        <nav className="flex-1 overflow-y-auto p-4 space-y-1" aria-label="Sidebar navigation">
          {items.map((item) => (
            <SidebarItemComponent key={item.label} item={item} collapsed={collapsed} openGroups={openGroups} onToggleGroup={toggleGroup} />
          ))}
        </nav>
        <div className="border-t border-[var(--color-border)] p-4">
          <p className={cn("text-xs text-[var(--color-text-muted)] text-center", collapsed && "hidden")}>
            v1.0.0
          </p>
        </div>
      </div>
    </aside>
  );
};

interface SidebarItemComponentProps {
  item: SidebarItem;
  collapsed: boolean;
  openGroups: Set<string>;
  onToggleGroup: (label: string) => void;
}

function SidebarItemComponent({ item, collapsed, openGroups, onToggleGroup }: SidebarItemComponentProps) {
  const isOpen = openGroups.has(item.label);
  const hasChildren = item.children && item.children.length > 0;

  if (collapsed) {
    return (
      <Link
        href={item.href || "#"}
        className="flex h-10 w-10 mx-auto items-center justify-center rounded-[var(--radius-md)] text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:bg-[var(--color-accent)] transition-colors"
        aria-label={item.label}
        title={item.label}
      >
        {item.icon}
        {item.badge && <span className="absolute -top-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full bg-[var(--color-destructive)] text-[var(--color-destructive-foreground)] text-[10px]">{item.badge}</span>}
      </Link>
    );
  }

  if (hasChildren) {
    return (
      <div className="group">
        <button
          onClick={() => onToggleGroup(item.label!)}
          className={cn(
            "flex w-full items-center gap-3 px-3 py-2 text-sm font-medium rounded-[var(--radius-md)] transition-colors",
            isOpen ? "text-[var(--color-text)] bg-[var(--color-accent)]" : "text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:bg-[var(--color-accent)]"
          )}
          aria-expanded={isOpen}
        >
          {item.icon}
          <span>{item.label}</span>
          <ChevronDown className={cn("ml-auto h-4 w-4 transition-transform", isOpen && "rotate-180")} />
          {item.badge && <span className="ml-auto flex h-5 w-5 items-center justify-center rounded-full bg-[var(--color-destructive)] text-[var(--color-destructive-foreground)] text-[10px]">{item.badge}</span>}
        </button>
        {isOpen && (
          <ul className="mt-1 ml-6 space-y-1 border-l border-[var(--color-border)]">
            {item.children!.map((child, i) => (
              <li key={i}>
                <Link
                  href={child.href}
                  className="flex items-center gap-2 px-2 py-1.5 text-sm text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:bg-[var(--color-accent)] rounded-[var(--radius-sm)] transition-colors"
                >
                  {child.icon && <span className="h-4 w-4">{child.icon}</span>}
                  {child.label}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  }

  return (
    <Link
      href={item.href}
      className={cn(
        "flex items-center gap-3 px-3 py-2 text-sm font-medium rounded-[var(--radius-md)] transition-colors",
        "text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:bg-[var(--color-accent)]"
      )}
    >
      {item.icon}
      <span>{item.label}</span>
      {item.badge && <span className="ml-auto flex h-5 w-5 items-center justify-center rounded-full bg-[var(--color-destructive)] text-[var(--color-destructive-foreground)] text-[10px]">{item.badge}</span>}
    </Link>
  );
}`;

    await this.writeFile("components/layout/Sidebar/Sidebar.tsx", content);
  }

  private async generateCompositeComponents(): Promise<void> {
    await this.generateDropdown();
    await this.generateTabs();
    await this.generateAccordion();
    await this.generateModal();
    await this.generateToast();
    await this.generateIndexExports("composite");
  }

  private async generateDropdown(): Promise<void> {
    const content = `"use client";

import { FC, useState, useRef, useEffect } from "react";
import { cn } from "@/lib/utils";
import { ChevronDown, Check } from "lucide-react";
import { Button } from "@/components/ui/Button";

interface DropdownOption {
  value: string;
  label: string;
  icon?: React.ReactNode;
  disabled?: boolean;
}

interface DropdownProps {
  options: DropdownOption[];
  value?: string;
  onChange?: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  triggerClassName?: string;
}

export const Dropdown: FC<DropdownProps> = ({ options, value, onChange, placeholder = "Select...", disabled, className, triggerClassName }) => {
  const [open, setOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node) && triggerRef.current && !triggerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }

    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const selectedOption = options.find((o) => o.value === value);

  return (
    <div ref={dropdownRef} className={cn("relative inline-block", className)}>
      <Button
        ref={triggerRef}
        variant="outline"
        className={cn("w-full justify-between", triggerClassName)}
        onClick={() => !disabled && setOpen(!open)}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        <span>{selectedOption?.label || placeholder}</span>
        <ChevronDown className={cn("h-4 w-4 transition-transform", open && "rotate-180")} />
      </Button>

      {open && (
        <div className="absolute z-[var(--z-dropdown)] mt-1 w-full rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] shadow-[var(--shadow-lg)] overflow-hidden" role="listbox">
          {options.map((option) => (
            <button
              key={option.value}
              role="option"
              aria-selected={value === option.value}
              disabled={option.disabled}
              onClick={() => !option.disabled && (onChange?.(option.value), setOpen(false))}
              className={cn(
                "flex w-full items-center gap-2 px-3 py-2 text-sm transition-colors",
                "hover:bg-[var(--color-accent)] hover:text-[var(--color-text)]",
                "focus:outline-none focus:bg-[var(--color-accent)]",
                value === option.value && "bg-[var(--color-primary)]/10 text-[var(--color-primary)]",
                option.disabled && "opacity-50 cursor-not-allowed"
              )}
            >
              {option.icon && <span className="h-4 w-4">{option.icon}</span>}
              <span>{option.label}</span>
              {value === option.value && <Check className="ml-auto h-4 w-4" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};`;

    await this.writeFile("components/composite/Dropdown/Dropdown.tsx", content);
  }

  private async generateTabs(): Promise<void> {
    const content = `"use client";

import { FC, useState } from "react";
import { cn } from "@/lib/utils";

interface TabItem {
  value: string;
  label: string;
  icon?: React.ReactNode;
  disabled?: boolean;
}

interface TabsProps {
  items: TabItem[];
  defaultValue?: string;
  value?: string;
  onChange?: (value: string) => void;
  className?: string;
  variant?: "line" | "enclosed" | "soft";
}

export const Tabs: FC<TabsProps> = ({ items, defaultValue, value, onChange, className, variant = "line" }) => {
  const [activeValue, setActiveValue] = useState(value || defaultValue || items[0]?.value);
  const controlled = value !== undefined;

  const handleChange = (newValue: string) => {
    if (!controlled) setActiveValue(newValue);
    onChange?.(newValue);
  };

  const variants = {
    line: "border-b border-[var(--color-border)]",
    enclosed: "bg-[var(--color-muted)] rounded-[var(--radius-lg)] p-1",
    soft: "bg-transparent",
  };

  const tabVariants = {
    line: "border-b-2 border-transparent hover:text-[var(--color-text)] data-[state=active]:border-[var(--color-primary)] data-[state=active]:text-[var(--color-primary)]",
    enclosed: "rounded-[var(--radius-md)] data-[state=active]:bg-[var(--color-background)] data-[state=active]:shadow-[var(--shadow-sm)] data-[state=active]:text-[var(--color-text)]",
    soft: "rounded-[var(--radius-md)] data-[state=active]:bg-[var(--color-primary)] data-[state=active]:text-[var(--color-primary-foreground)]",
  };

  return (
    <div className={cn(variants[variant], className)}>
      <div className="flex gap-1 overflow-x-auto" role="tablist">
        {items.map((item) => (
          <button
            key={item.value}
            role="tab"
            aria-selected={activeValue === item.value}
            aria-controls={"panel-" + item.value}
            id={"tab-" + item.value}
            onClick={() => !item.disabled && handleChange(item.value)}
            disabled={item.disabled}
            className={cn(
              "flex items-center gap-1.5 px-4 py-2 text-sm font-medium transition-all",
              "focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]",
              tabVariants[variant],
              item.disabled && "opacity-50 cursor-not-allowed",
              activeValue === item.value && "data-[state=active]"
            )}
          >
            {item.icon && <span className="h-4 w-4">{item.icon}</span>}
            {item.label}
          </button>
        ))}
      </div>
      <div className="mt-4">
        {items.map((item) => (
          <div
            key={"panel-" + item.value}
            role="tabpanel"
            id={"panel-" + item.value}
            aria-labelledby={"tab-" + item.value}
            hidden={activeValue !== item.value}
            className="animate-in fade-in-0 duration-200"
          >
            {activeValue === item.value && (
              <slot name={item.value} />
            )}
          </div>
        ))}
      </div>
    </div>
  );
};`;

    await this.writeFile("components/composite/Tabs/Tabs.tsx", content);
  }

  private async generateAccordion(): Promise<void> {
    const content = `"use client";

import { FC, useState } from "react";
import { cn } from "@/lib/utils";
import { ChevronDown } from "lucide-react";

interface AccordionItem {
  value: string;
  title: string;
  content: React.ReactNode;
  disabled?: boolean;
}

interface AccordionProps {
  items: AccordionItem[];
  type?: "single" | "multiple";
  defaultValue?: string | string[];
  value?: string | string[];
  onChange?: (value: string | string[]) => void;
  className?: string;
}

export const Accordion: FC<AccordionProps> = ({ items, type = "single", defaultValue, value, onChange, className }) => {
  const [openValues, setOpenValues] = useState<Set<string>>(() => {
    if (value !== undefined) {
      return new Set(Array.isArray(value) ? value : [value]);
    }
    if (defaultValue !== undefined) {
      return new Set(Array.isArray(defaultValue) ? defaultValue : [defaultValue]);
    }
    return new Set(type === "single" ? [items[0]?.value].filter(Boolean) : []);
  });

  const controlled = value !== undefined;

  const toggle = (itemValue: string) => {
    const next = new Set(openValues);
    if (type === "single") {
      next.clear();
      if (!next.has(itemValue)) next.add(itemValue);
    } else {
      if (next.has(itemValue)) next.delete(itemValue);
      else next.add(itemValue);
    }
    if (!controlled) setOpenValues(next);
    const newValue = type === "single" ? (next.has(itemValue) ? itemValue : "") : Array.from(next);
    onChange?.(newValue as string | string[]);
  };

  return (
    <div className={cn("space-y-2", className)}>
      {items.map((item) => (
        <AccordionItemComponent key={item.value} item={item} isOpen={openValues.has(item.value)} onToggle={toggle} disabled={item.disabled} />
      ))}
    </div>
  );
};

interface AccordionItemComponentProps {
  item: AccordionItem;
  isOpen: boolean;
  onToggle: (value: string) => void;
  disabled?: boolean;
}

function AccordionItemComponent({ item, isOpen, onToggle, disabled }: AccordionItemComponentProps) {
  return (
    <div className="border border-[var(--color-border)] rounded-[var(--radius-lg)] overflow-hidden">
      <button
        onClick={() => !disabled && onToggle(item.value)}
        disabled={disabled}
        className={cn(
          "flex w-full items-center justify-between px-4 py-4 text-left font-medium transition-colors",
          "hover:bg-[var(--color-accent)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]",
          disabled && "opacity-50 cursor-not-allowed"
        )}
        aria-expanded={isOpen}
        aria-controls={"accordion-content-" + item.value}
      >
        <span>{item.title}</span>
        <ChevronDown className={cn("h-4 w-4 transition-transform", isOpen && "rotate-180")} />
      </button>
      <div
        id={"accordion-content-" + item.value}
        role="region"
        aria-labelledby={"accordion-trigger-" + item.value}
        className={cn("overflow-hidden transition-all duration-200", isOpen ? "data-[state=open]" : "data-[state=closed]")}
      >
        <div className="px-4 pb-4 text-[var(--color-text-muted)] animate-in fade-in-0 duration-200">
          {item.content}
        </div>
      </div>
    </div>
  );
}`;

    await this.writeFile("components/composite/Accordion/Accordion.tsx", content);
  }

  private async generateModal(): Promise<void> {
    const content = `"use client";

import { FC, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";
import { X } from "lucide-react";
import { Button } from "@/components/ui/Button";

interface ModalProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  description?: string;
  children: React.ReactNode;
  size?: "sm" | "md" | "lg" | "xl" | "full";
  showClose?: boolean;
  closeOnOverlayClick?: boolean;
  closeOnEscape?: boolean;
}

export const Modal: FC<ModalProps> = ({ open, onClose, title, description, children, size = "md", showClose = true, closeOnOverlayClick = true, closeOnEscape = true }) => {
  const overlayRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleEscape(event: KeyboardEvent) {
      if (event.key === "Escape" && closeOnEscape) onClose();
    }

    if (open) {
      document.addEventListener("keydown", handleEscape);
      document.body.style.overflow = "hidden";
    }

    return () => {
      document.removeEventListener("keydown", handleEscape);
      document.body.style.overflow = "";
    };
  }, [open, closeOnEscape, onClose]);

  function handleOverlayClick(event: React.MouseEvent) {
    if (event.target === event.currentTarget && closeOnOverlayClick) {
      onClose();
    }
  }

  if (!open) return null;

  const sizes = {
    sm: "max-w-sm",
    md: "max-w-md",
    lg: "max-w-lg",
    xl: "max-w-xl",
    full: "max-w-4xl",
  };

  const modalContent = (
    <div
      ref={overlayRef}
      className="fixed inset-0 z-[var(--z-modal)] flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm animate-in fade-in-0 duration-200"
      onClick={handleOverlayClick}
      role="dialog"
      aria-modal="true"
      aria-labelledby={title ? "modal-title" : undefined}
      aria-describedby={description ? "modal-description" : undefined}
    >
      <div
        ref={contentRef}
        className={cn(
          "relative w-full rounded-[var(--radius-xl)] bg-[var(--color-surface)] shadow-[var(--shadow-xl)] animate-in zoom-in-95 duration-200",
          sizes[size]
        )}
      >
        {(title || showClose) && (
          <div className="flex items-start justify-between border-b border-[var(--color-border)] p-4">
            <div>
              {title && <h2 id="modal-title" className="text-lg font-semibold text-[var(--color-text)]">{title}</h2>}
              {description && <p id="modal-description" className="mt-1 text-sm text-[var(--color-text-muted)]">{description}</p>}
            </div>
            {showClose && (
              <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close">
                <X className="h-4 w-4" />
              </Button>
            )}
          </div>
        )}
        <div className="p-4">{children}</div>
      </div>
    </div>
  );

  return createPortal(modalContent, document.body);
};`;

    await this.writeFile("components/composite/Modal/Modal.tsx", content);
  }

  private async generateToast(): Promise<void> {
    const content = `"use client";

import { FC, useState, useEffect } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";
import { X, CheckCircle, AlertCircle, Info, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/Button";

type ToastType = "default" | "success" | "destructive" | "info" | "warning";

interface Toast {
  id: string;
  type: ToastType;
  title: string;
  description?: string;
  action?: { label: string; onClick: () => void };
  duration?: number;
}

interface ToastProps {
  toasts: Toast[];
  onRemove: (id: string) => void;
}

const icons = {
  default: null,
  success: CheckCircle,
  destructive: AlertCircle,
  info: Info,
  warning: AlertTriangle,
};

const colors = {
  default: "border-[var(--color-border)] bg-[var(--color-surface)]",
  success: "border-[var(--color-success)] bg-[var(--color-success)]/10",
  destructive: "border-[var(--color-destructive)] bg-[var(--color-destructive)]/10",
  info: "border-[var(--color-info)] bg-[var(--color-info)]/10",
  warning: "border-[var(--color-warning)] bg-[var(--color-warning)]/10",
};

export const Toast: FC<ToastProps> = ({ toasts, onRemove }) => {
  return (
    <div className="fixed bottom-4 right-4 z-[var(--z-toast)] flex flex-col gap-2">
      {toasts.map((toast) => (
        <ToastItem key={toast.id} toast={toast} onRemove={onRemove} />
      ))}
    </div>
  );
};

function ToastItem({ toast, onRemove }: { toast: Toast; onRemove: (id: string) => void }) {
  const [visible, setVisible] = useState(true);

  useEffect(() => {
    const timer = setTimeout(() => {
      setVisible(false);
      setTimeout(() => onRemove(toast.id), 200);
    }, toast.duration || 5000);
    return () => clearTimeout(timer);
  }, [toast, onRemove]);

  if (!visible) return null;

  const Icon = icons[toast.type];

  return (
    <div className={cn("flex items-start gap-3 w-[360px] rounded-[var(--radius-lg)] border p-4 shadow-[var(--shadow-lg)] animate-in slide-in-from-right duration-300", colors[toast.type])}>
      {Icon && <Icon className={cn("h-5 w-5 shrink-0 mt-0.5", toast.type === "success" && "text-[var(--color-success)]", toast.type === "destructive" && "text-[var(--color-destructive)]", toast.type === "info" && "text-[var(--color-info)]", toast.type === "warning" && "text-[var(--color-warning)]", "text-[var(--color-text-muted)]")} />}
      <div className="flex-1 min-w-0">
        <p className="font-medium text-[var(--color-text)]">{toast.title}</p>
        {toast.description && <p className="mt-1 text-sm text-[var(--color-text-muted)]">{toast.description}</p>}
        {toast.action && (
          <Button variant="ghost" size="sm" className="mt-2" onClick={() => { toast.action!.onClick(); onRemove(toast.id); }}>
            {toast.action.label}
          </Button>
        )}
      </div>
      <Button variant="ghost" size="icon" onClick={() => onRemove(toast.id)} aria-label="Dismiss">
        <X className="h-4 w-4 text-[var(--color-text-muted)]" />
      </Button>
    </div>
  );
}

interface UseToastReturn {
  toasts: Toast[];
  addToast: (toast: Omit<Toast, "id">) => void;
  removeToast: (id: string) => void;
}

export function useToast(): UseToastReturn {
  const [toasts, setToasts] = useState<Toast[]>([]);

  const addToast = (toast: Omit<Toast, "id">) => {
    const id = Math.random().toString(36).slice(2, 9);
    setToasts((prev) => [...prev, { ...toast, id }]);
  };

  const removeToast = (id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  };

  return { toasts, addToast, removeToast };
}`;

    await this.writeFile("components/composite/Toast/Toast.tsx", content);
  }

  private async generateSectionComponents(): Promise<void> {
    await this.generateHero();
    await this.generateFeatures();
    await this.generatePricing();
    await this.generateTestimonials();
    await this.generateCta();
    await this.generateIndexExports("sections");
  }

  private async generateHero(): Promise<void> {
    const content = `"use client";

import { FC } from "react";
import { Button } from "@/components/ui/Button";
import { Container } from "@/components/layout/Container";
import { Grid } from "@/components/layout/Grid";
import { cn } from "@/lib/utils";

interface HeroProps {
  title: string;
  description?: string;
  primaryAction?: { label: string; href: string; onClick?: () => void };
  secondaryAction?: { label: string; href: string };
  image?: { src: string; alt: string };
  imagePosition?: "left" | "right";
  className?: string;
}

export const Hero: FC<HeroProps> = ({ title, description, primaryAction, secondaryAction, image, imagePosition = "right", className }) => {
  return (
    <section className={cn("relative py-20 lg:py-32 overflow-hidden", className)}>
      <div className="absolute inset-0 bg-[var(--color-muted)]/30" aria-hidden="true" />
      <Container>
        <Grid cols={{ base: 1, lg: 2 }} gap={10} className="items-center" style={{ gridTemplateColumns: imagePosition === "left" ? "1fr 1fr" : "1fr 1fr" }}>
          <div className={cn("relative z-10", imagePosition === "left" && "order-2")}>
            <h1 className="text-4xl lg:text-5xl xl:text-6xl font-bold tracking-tight text-[var(--color-text)]">{title}</h1>
            {description && <p className="mt-6 text-lg lg:text-xl text-[var(--color-text-muted)] max-w-2xl">{description}</p>}
            <div className="mt-8 flex flex-col sm:flex-row gap-4">
              {primaryAction && (
                <Button size="lg" onClick={primaryAction.onClick} asChild>
                  <a href={primaryAction.href}>{primaryAction.label}</a>
                </Button>
              )}
              {secondaryAction && (
                <Button variant="outline" size="lg" asChild>
                  <a href={secondaryAction.href}>{secondaryAction.label}</a>
                </Button>
              )}
            </div>
          </div>
          {image && (
            <div className={cn("relative z-10", imagePosition === "left" && "order-1")}>
              <div className="relative aspect-video rounded-[var(--radius-xl)] overflow-hidden shadow-[var(--shadow-xl)]">
                <img src={image.src} alt={image.alt} className="w-full h-full object-cover" />
              </div>
            </div>
          )}
        </Grid>
      </Container>
    </section>
  );
};`;

    await this.writeFile("components/sections/Hero/Hero.tsx", content);
  }

  private async generateFeatures(): Promise<void> {
    const content = `"use client";

import { FC } from "react";
import { Container } from "@/components/layout/Container";
import { Grid } from "@/components/layout/Grid";
import { Card } from "@/components/ui/Card";
import { cn } from "@/lib/utils";

interface Feature {
  icon?: React.ReactNode;
  title: string;
  description: string;
}

interface FeaturesProps {
  title?: string;
  description?: string;
  features: Feature[];
  columns?: 2 | 3 | 4;
  className?: string;
}

export const Features: FC<FeaturesProps> = ({ title, description, features, columns = 3, className }) => {
  return (
    <section className={cn("py-20 lg:py-24", className)}>
      <Container>
        {(title || description) && (
          <div className="text-center max-w-3xl mx-auto mb-16">
            {title && <h2 className="text-3xl lg:text-4xl font-bold tracking-tight text-[var(--color-text)]">{title}</h2>}
            {description && <p className="mt-4 text-lg text-[var(--color-text-muted)]">{description}</p>}
          </div>
        )}
        <Grid cols={{ base: 1, md: columns >= 3 ? 2 : columns, lg: columns }} gap={6}>
          {features.map((feature, index) => (
            <Card key={index} hover className="h-full">
              {feature.icon && <div className="mb-4 inline-flex h-12 w-12 items-center justify-center rounded-[var(--radius-lg)] bg-[var(--color-primary)]/10 text-[var(--color-primary)]">{feature.icon}</div>}
              <h3 className="text-lg font-semibold text-[var(--color-text)]">{feature.title}</h3>
              <p className="mt-2 text-[var(--color-text-muted)]">{feature.description}</p>
            </Card>
          ))}
        </Grid>
      </Container>
    </section>
  );
};`;

    await this.writeFile("components/sections/Features/Features.tsx", content);
  }

  private async generatePricing(): Promise<void> {
    const content = `"use client";

import { FC } from "react";
import { Container } from "@/components/layout/Container";
import { Grid } from "@/components/layout/Grid";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Check } from "lucide-react";
import { cn } from "@/lib/utils";

interface PricingPlan {
  name: string;
  price: { monthly: number; yearly: number };
  description: string;
  features: string[];
  cta: { label: string; href: string };
  popular?: boolean;
}

interface PricingProps {
  title?: string;
  description?: string;
  plans: PricingPlan[];
  defaultPeriod?: "monthly" | "yearly";
  className?: string;
}

export const Pricing: FC<PricingProps> = ({ title, description, plans, defaultPeriod = "monthly", className }) => {
  const [period, setPeriod] = useState(defaultPeriod);

  return (
    <section className={cn("py-20 lg:py-24", className)}>
      <Container>
        {(title || description) && (
          <div className="text-center max-w-3xl mx-auto mb-12">
            {title && <h2 className="text-3xl lg:text-4xl font-bold tracking-tight text-[var(--color-text)]">{title}</h2>}
            {description && <p className="mt-4 text-lg text-[var(--color-text-muted)]">{description}</p>}
          </div>
        )}
        <div className="flex justify-center mb-12">
          <div className="flex items-center gap-4 rounded-[var(--radius-lg)] bg-[var(--color-muted)] p-1">
            <button onClick={() => setPeriod("monthly")} className={cn("px-4 py-2 text-sm font-medium rounded-[var(--radius-md)] transition-colors", period === "monthly" ? "bg-[var(--color-background)] text-[var(--color-text)] shadow-[var(--shadow-sm)]" : "text-[var(--color-text-muted)] hover:text-[var(--color-text)]")}>Monthly</button>
            <button onClick={() => setPeriod("yearly")} className={cn("px-4 py-2 text-sm font-medium rounded-[var(--radius-md)] transition-colors", period === "yearly" ? "bg-[var(--color-background)] text-[var(--color-text)] shadow-[var(--shadow-sm)]" : "text-[var(--color-text-muted)] hover:text-[var(--color-text)]")}>Yearly <span className="ml-1 text-xs text-[var(--color-success)]">Save 20%</span></button>
          </div>
        </div>
        <Grid cols={{ base: 1, lg: plans.length }} gap={6}>
          {plans.map((plan, index) => (
            <Card key={index} variant={plan.popular ? "elevated" : "outlined"} className="h-full flex flex-col relative">
              {plan.popular && <div className="absolute -top-3 left-1/2 -translate-x-1/2 px-3 py-1 text-xs font-medium text-[var(--color-primary-foreground)] bg-[var(--color-primary)] rounded-[var(--radius-full)]">Most Popular</div>}
              <div className="mb-6">
                <h3 className="text-lg font-semibold text-[var(--color-text)]">{plan.name}</h3>
                <p className="mt-2 text-sm text-[var(--color-text-muted)]">{plan.description}</p>
              </div>
              <div className="mb-6">
                <span className="text-4xl font-bold text-[var(--color-text)]">$\{period === "monthly" ? plan.price.monthly : plan.price.yearly}</span>
                <span className="text-[var(--color-text-muted)]">/{period === "monthly" ? "mo" : "yr"}</span>
              </div>
              <ul className="flex-1 space-y-3 mb-6">
                {plan.features.map((feature, i) => (
                  <li key={i} className="flex items-start gap-3">
                    <Check className="h-5 w-5 shrink-0 text-[var(--color-success)]" />
                    <span className="text-[var(--color-text-muted)]">{feature}</span>
                  </li>
                ))}
              </ul>
              <Button className={cn("w-full", plan.popular ? "bg-[var(--color-primary)]" : "variant=\"outline\"")} asChild>
                <a href={plan.cta.href}>{plan.cta.label}</a>
              </Button>
            </Card>
          ))}
        </Grid>
      </Container>
    </section>
  );
};`;

    await this.writeFile("components/sections/Pricing/Pricing.tsx", content);
  }

  private async generateTestimonials(): Promise<void> {
    const content = `"use client";

import { FC, useState, useCallback } from "react";
import { Container } from "@/components/layout/Container";
import { Card } from "@/components/ui/Card";
import { Avatar } from "@/components/ui/Avatar";
import { Button } from "@/components/ui/Button";
import { ChevronLeft, ChevronRight, Quote } from "lucide-react";
import { cn } from "@/lib/utils";

interface Testimonial {
  quote: string;
  author: { name: string; role: string; company?: string; avatar?: string };
  rating?: number;
}

interface TestimonialsProps {
  title?: string;
  description?: string;
  testimonials: Testimonial[];
  className?: string;
}

export const Testimonials: FC<TestimonialsProps> = ({ title, description, testimonials, className }) => {
  const [currentIndex, setCurrentIndex] = useState(0);

  const next = useCallback(() => setCurrentIndex((i) => (i + 1) % testimonials.length), [testimonials.length]);
  const prev = useCallback(() => setCurrentIndex((i) => (i - 1 + testimonials.length) % testimonials.length), [testimonials.length]);

  return (
    <section className={cn("py-20 lg:py-24", className)}>
      <Container>
        {(title || description) && (
          <div className="text-center max-w-3xl mx-auto mb-16">
            {title && <h2 className="text-3xl lg:text-4xl font-bold tracking-tight text-[var(--color-text)]">{title}</h2>}
            {description && <p className="mt-4 text-lg text-[var(--color-text-muted)]">{description}</p>}
          </div>
        )}
        <div className="relative max-w-4xl mx-auto">
          <div className="overflow-hidden">
            <div className="flex transition-transform duration-500" style={{ transform: "translateX(-" + currentIndex * 100 + "%)" }}>
              {testimonials.map((testimonial) => (
                <div key={testimonial.author.name} className="w-full flex-shrink-0 px-4">
                  <Card className="text-center py-8">
                    <Quote className="mx-auto h-10 w-10 text-[var(--color-primary)]/20" />
                    <p className="mt-6 text-xl lg:text-2xl text-[var(--color-text)]">"{testimonial.quote}"</p>
                    <div className="mt-8 flex items-center justify-center gap-4">
                      <Avatar name={testimonial.author.name} src={testimonial.author.avatar} size="lg" />
                      <div className="text-left">
                        <p className="font-semibold text-[var(--color-text)]">{testimonial.author.name}</p>
                        <p className="text-sm text-[var(--color-text-muted)]">{testimonial.author.role}{testimonial.author.company && ", " + testimonial.author.company}</p>
                      </div>
                    </div>
                    {testimonial.rating && (
                      <div className="mt-4 flex justify-center gap-1">
                        {[...Array(5)].map((_, i) => (
                          <svg key={i} className={cn("h-5 w-5", i < testimonial.rating! ? "text-[var(--color-warning)]" : "text-[var(--color-muted)]")} fill="currentColor" viewBox="0 0 20 20"><path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z" /></svg>
                        ))}
                      </div>
                    )}
                  </Card>
                </div>
              ))}
            </div>
          </div>
          <div className="flex justify-center gap-2 mt-8">
            <Button variant="outline" size="icon" onClick={prev} aria-label="Previous testimonial"><ChevronLeft className="h-5 w-5" /></Button>
            <div className="flex items-center gap-1.5">
              {testimonials.map((_, i) => (
                <button key={i} onClick={() => setCurrentIndex(i)} className={cn("h-2 w-2 rounded-full transition-colors", i === currentIndex ? "bg-[var(--color-primary)]" : "bg-[var(--color-muted)]")} aria-label={"Go to testimonial " + (i + 1)} />
              ))}
            </div>
            <Button variant="outline" size="icon" onClick={next} aria-label="Next testimonial"><ChevronRight className="h-5 w-5" /></Button>
          </div>
        </div>
      </Container>
    </section>
  );
};`;

    await this.writeFile("components/sections/Testimonials/Testimonials.tsx", content);
  }

  private async generateCta(): Promise<void> {
    const content = `"use client";

import { FC } from "react";
import { Container } from "@/components/layout/Container";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/utils";

interface CtaProps {
  title: string;
  description?: string;
  primaryAction: { label: string; href: string };
  secondaryAction?: { label: string; href: string };
  variant?: "default" | "primary" | "bordered";
  className?: string;
}

export const Cta: FC<CtaProps> = ({ title, description, primaryAction, secondaryAction, variant = "default", className }) => {
  const variants = {
    default: "bg-[var(--color-muted)]",
    primary: "bg-[var(--color-primary)] text-[var(--color-primary-foreground)]",
    bordered: "border border-[var(--color-border)] bg-transparent",
  };

  return (
    <section className={cn("py-16 lg:py-24", variants[variant], className)}>
      <Container>
        <div className="text-center max-w-3xl mx-auto">
          <h2 className="text-3xl lg:text-4xl font-bold tracking-tight">{variant === "primary" ? "text-[var(--color-primary-foreground)]" : "text-[var(--color-text)]"}">{title}</h2>
          {description && <p className="mt-4 text-lg">{variant === "primary" ? "text-[var(--color-primary-foreground)]/80" : "text-[var(--color-text-muted)]"}">{description}</p>}
          <div className="mt-8 flex flex-col sm:flex-row items-center justify-center gap-4">
            <Button size="lg" className={variant === "primary" ? "bg-[var(--color-primary-foreground)] text-[var(--color-primary)] hover:bg-[var(--color-primary-foreground)]/90" : ""} asChild>
              <a href={primaryAction.href}>{primaryAction.label}</a>
            </Button>
            {secondaryAction && (
              <Button variant={variant === "primary" ? "outline" : "secondary"} size="lg" asChild>
                <a href={secondaryAction.href}>{secondaryAction.label}</a>
              </Button>
            )}
          </div>
        </div>
      </Container>
    </section>
  );
};`;

    await this.writeFile("components/sections/Cta/Cta.tsx", content);
  }

  private async generateApiRoutes(): Promise<void> {
    for (const endpoint of this.options.siteSpec.apiEndpoints) {
      await this.generateApiRoute(endpoint);
    }
    await this.generateMockData();
  }

  private async generateApiRoute(endpoint: ApiEndpoint): Promise<void> {
    const path = new URL(endpoint.url).pathname;
    const routePath = path.replace(/\[/g, "[").replace(/\]/g, "]");
    const segments = routePath.split("/").filter(Boolean);
    const filePath = `app/api/${segments.join("/")}/route.ts`;

    const method = endpoint.method.toLowerCase();
    const params = endpoint.parameters.filter((p) => p.in === "path").map((p) => p.name);

    let content = `import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
${endpoint.isGraphQL ? "import { graphql } from '@/lib/graphql';" : ""}
`;

    if (endpoint.parameters.some((p) => p.in === "query")) {
      const queryParams = endpoint.parameters.filter((p) => p.in === "query");
      content += `const querySchema = z.object({\n`;
      for (const param of queryParams) {
        content += `  ${param.name}: z.${this.getZodType(param.schema)}.${param.required ? "" : "optional()"},\n`;
      }
      content += `});\n\n`;
    }

    content += `export async function ${method.toUpperCase()}(request: NextRequest`;
    if (params.length > 0) {
      content += `, { params }: { params: Promise<{ ${params.join(", ")} }> }`;
    }
    content += `) {\n`;

    if (params.length > 0) {
      content += `  const { ${params.join(", ")} } = await params;\n`;
    }

    if (endpoint.parameters.some((p) => p.in === "query")) {
      content += `  const { searchParams } = new URL(request.url);\n`;
      content += `  const query = querySchema.parse(Object.fromEntries(searchParams));\n\n`;
    }

    if (endpoint.requestBody) {
      content += `  const body = await request.json();\n`;
      content += `  // TODO: Validate body with Zod schema\n\n`;
    }

    const successResponse = endpoint.responses.find((r) => r.statusCode >= 200 && r.statusCode < 300);
    if (successResponse?.example) {
      content += `  const data = ${JSON.stringify(successResponse.example, null, 2).replace(/\n/g, "\n  ")};\n\n`;
      content += `  return NextResponse.json(data, {\n`;
      content += `    headers: { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=300" },\n`;
      content += `  });\n`;
    } else {
      content += `  return NextResponse.json({ message: "Not implemented" }, { status: 501 });\n`;
    }

    content += `}\n`;

    await this.writeFile(filePath, content);
  }

  private getZodType(schema?: Record<string, unknown>): string {
    if (!schema) return "string()";
    const type = schema.type as string;
    switch (type) {
      case "string":
        return "string()";
      case "number":
        return "number()";
      case "boolean":
        return "boolean()";
      case "array":
        return `array(z.${this.getZodType(schema.items as Record<string, unknown>)})`;
      case "object":
        return "record(z.unknown())";
      default:
        return "string()";
    }
  }

  private async generateMockData(): Promise<void> {
    for (const endpoint of this.options.siteSpec.apiEndpoints) {
      if (endpoint.mockFixture) {
        const name = endpoint.url.split("/").pop() || "data";
        const content = `// Auto-generated mock data for ${endpoint.method} ${endpoint.url}
export const ${name}Mock = ${JSON.stringify(endpoint.mockFixture, null, 2)};
`;
        await this.writeFile(`lib/mocks/${name}.ts`, content);
      }
    }
  }

  private async generatePages(): Promise<void> {
    for (const route of this.options.siteSpec.routes) {
      if (route.pageType === "static" || route.pageType === "dynamic") {
        await this.generatePage(route);
      }
    }
    await this.generateLayout();
    await this.generateNotFound();
    await this.generateLoading();
    await this.generateError();
  }

  private async generatePage(route: PageRoute): Promise<void> {
    const pagePath = route.path === "/" ? "app/page.tsx" : `app${route.path}/page.tsx`;

    const pageSpec = this.options.siteSpec.pages.find((p) => p.route?.path === route.path);
    const components = pageSpec?.components || [];

    let content = `import { Metadata } from "next";
`;

    if (route.pageType === "dynamic") {
      const params = route.routeSegments.filter((s) => s.isDynamic).map((s) => s.params[0]);
      content += `interface PageProps {\n  params: Promise<{ ${params.join(", ")} }>;\n}\n\n`;
      content += `export default async function Page({ params }: PageProps) {\n`;
      content += `  const { ${params.join(", ")} } = await params;\n`;
      content += `  // TODO: Fetch data for \${${params.join(", ")}}\n`;
      content += `  const data = null;\n\n`;
      content += `  if (!data) {\n    notFound();\n  }\n\n`;
    } else {
      content += `export default function Page() {\n`;
    }

    content += `  return (\n`;
    content += `    <main className="min-h-screen">\n`;

    for (const compName of components) {
      const component = this.options.siteSpec.components.find((c) => c.name === compName);
      if (component) {
        const importPath = this.getComponentImportPath(component);
        content += `      <${compName} />\n`;
      }
    }

    content += `    </main>\n`;
    content += `  );\n`;
    content += `}\n`;

    await this.writeFile(pagePath, content);
  }

  private getComponentImportPath(component: Component): string {
    switch (component.type) {
      case "layout":
        return `@/components/layout/${component.name}`;
      case "section":
        return `@/components/sections/${component.name}`;
      case "composite":
        return `@/components/composite/${component.name}`;
      case "atomic":
      case "ui":
        return `@/components/ui/${component.name}`;
      default:
        return `@/components/${component.name}`;
    }
  }

  private async generateLayout(): Promise<void> {
    const content = `import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import "./globals.css";
import { ThemeProvider } from "@/components/providers/ThemeProvider";
import { Header } from "@/components/layout/Header";
import { Footer } from "@/components/layout/Footer";
import { Toaster } from "@/components/composite/Toast";

const inter = Inter({ subsets: ["latin"], variable: "--font-sans" });

export const metadata: Metadata = {
  title: { default: "Cloned Site", template: "%s | Cloned Site" },
  description: "A production-grade cloned website",
  keywords: ["clone", "nextjs", "tailwind"],
  authors: [{ name: "Site Cloner" }],
  creator: "Site Cloner",
  publisher: "Site Cloner",
  robots: "index, follow",
  openGraph: {
    type: "website",
    locale: "en_US",
    url: "https://cloned-site.com",
    siteName: "Cloned Site",
    title: "Cloned Site",
    description: "A production-grade cloned website",
  },
  twitter: {
    card: "summary_large_image",
    title: "Cloned Site",
    description: "A production-grade cloned website",
  },
  verification: {
    google: "google-site-verification-code",
  },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "var(--color-background)" },
    { media: "(prefers-color-scheme: dark)", color: "var(--color-background)" },
  ],
  width: "device-width",
  initialScale: 1,
  maximumScale: 5,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <link rel="icon" href="/favicon.ico" sizes="any" />
        <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
        <link rel="manifest" href="/manifest.json" />
      </head>
      <body className={inter.variable + " font-sans antialiased "}>
        <ThemeProvider attribute="class" defaultTheme="system" enableSystem>
          <div className="relative flex min-h-screen flex-col">
            <Header />
            <main className="flex-1">{children}</main>
            <Footer />
          </div>
          <Toaster />
        </ThemeProvider>
      </body>
    </html>
  );
}`;

    await this.writeFile("app/layout.tsx", content);
  }

  private async generateNotFound(): Promise<void> {
    const content = `"use client";

import { FC } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/Button";
import { Container } from "@/components/layout/Container";
import { Home, RefreshCw } from "lucide-react";

export default function NotFound() {
  return (
    <div className="flex min-h-[60vh] items-center justify-center px-4">
      <Container>
        <div className="text-center py-16">
          <h1 className="text-9xl font-bold text-[var(--color-primary)]/20">404</h1>
          <h2 className="mt-4 text-3xl font-bold text-[var(--color-text)]">Page Not Found</h2>
          <p className="mt-4 text-lg text-[var(--color-text-muted)]">
            Sorry, we couldn't find the page you're looking for. It might have been moved or doesn't exist.
          </p>
          <div className="mt-8 flex items-center justify-center gap-4">
            <Button asChild>
              <Link href="/">
                <Home className="mr-2 h-4 w-4" />
                Go Home
              </Link>
            </Button>
            <Button variant="outline" asChild>
              <Link href={window.location.pathname}>
                <RefreshCw className="mr-2 h-4 w-4" />
                Try Again
              </Link>
            </Button>
          </div>
        </div>
      </Container>
    </div>
  );
}`;

    await this.writeFile("app/not-found.tsx", content);
  }

  private async generateLoading(): Promise<void> {
    const content = `export default function Loading() {
  return (
    <div className="flex min-h-[60vh] items-center justify-center">
      <div className="flex flex-col items-center gap-4">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-[var(--color-primary)] border-t-transparent" />
        <p className="text-[var(--color-text-muted)]">Loading...</p>
      </div>
    </div>
  );
}`;

    await this.writeFile("app/loading.tsx", content);
  }

  private async generateError(): Promise<void> {
    const content = `"use client";

import { FC } from "react";
import { Button } from "@/components/ui/Button";
import { Container } from "@/components/layout/Container";
import { RefreshCw } from "lucide-react";

export default function Error({ error, reset }: { error: Error; reset: () => void }) {
  return (
    <div className="flex min-h-[60vh] items-center justify-center px-4">
      <Container>
        <div className="text-center py-16">
          <h1 className="text-3xl font-bold text-[var(--color-text)]">Something went wrong!</h1>
          <p className="mt-4 text-[var(--color-text-muted)]">{error.message}</p>
          <Button onClick={reset} className="mt-8">
            <RefreshCw className="mr-2 h-4 w-4" />
            Try Again
          </Button>
        </div>
      </Container>
    </div>
  );
}`;

    await this.writeFile("app/error.tsx", content);
  }

  private async copyAssets(): Promise<void> {
    for (const asset of this.options.siteSpec.assets) {
      if (asset.isDownloaded && asset.localPath) {
        const src = path.join(this.options.workspacePath, asset.localPath.replace("/assets/", ""));
        const dest = path.join(this.options.outputPath, "public", asset.localPath);

        try {
          await fs.mkdir(path.dirname(dest), { recursive: true });
          await fs.copyFile(src, dest);
        } catch {
          this.warnings.push(`Failed to copy asset: ${asset.url}`);
        }
      }
    }
  }

  private async generateManifest(): Promise<void> {
    const manifest = {
      name: "Cloned Site",
      short_name: "Cloned",
      description: "A production-grade cloned website",
      start_url: "/",
      display: "standalone",
      background_color: "var(--color-background)",
      theme_color: "var(--color-primary)",
      icons: [
        { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
        { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
      ],
    };

    await this.writeFile("public/manifest.json", JSON.stringify(manifest, null, 2));
  }

  private async writeFile(relativePath: string, content: string): Promise<void> {
    const fullPath = path.join(this.options.outputPath, relativePath);
    await fs.mkdir(path.dirname(fullPath), { recursive: true });
    await fs.writeFile(fullPath, content, "utf-8");
    this.generatedFiles.add(relativePath);
  }
}

export async function createGenerator(options: GeneratorOptions): Promise<Generator> {
  return new Generator(options);
}