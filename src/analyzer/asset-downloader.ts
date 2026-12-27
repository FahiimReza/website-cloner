import * as fs from "fs/promises";
import * as path from "path";
import * as crypto from "crypto";
import pino from "pino";
import { Asset } from "../types/site-spec.js";

const logger = pino({ name: "asset-downloader" });

export interface AssetDownloaderOptions {
  maxSizeMb: number;
  allowedTypes: string[];
  downloadTimeout: number;
  workspacePath: string;
  rewriteUrls: boolean;
  userAgent: string;
}

export interface DownloadResult {
  asset: Asset;
  success: boolean;
  error?: string;
  localPath?: string;
}

export class AssetDownloader {
  private options: AssetDownloaderOptions;
  private downloadedAssets: Map<string, Asset> = new Map();
  private urlToLocalPath: Map<string, string> = new Map();

  constructor(options: AssetDownloaderOptions) {
    this.options = options;
  }

  async downloadAssets(assets: Asset[]): Promise<DownloadResult[]> {
    const results: DownloadResult[] = [];
    const assetsDir = path.join(this.options.workspacePath, "output-app", "public", "assets");
    await fs.mkdir(assetsDir, { recursive: true });

    for (const asset of assets) {
      if (this.downloadedAssets.has(asset.url)) {
        const existing = this.downloadedAssets.get(asset.url)!;
        results.push({
          asset: existing,
          success: true,
          localPath: existing.localPath,
        });
        continue;
      }

      const result = await this.downloadAsset(asset, assetsDir);
      results.push(result);

      if (result.success && result.localPath) {
        this.downloadedAssets.set(asset.url, result.asset);
        this.urlToLocalPath.set(asset.url, result.localPath);
      }
    }

    return results;
  }

  private async downloadAsset(asset: Asset, assetsDir: string): Promise<DownloadResult> {
    if (!this.isAllowedType(asset.mimeType || "", asset.url)) {
      return { asset, success: false, error: `Disallowed type: ${asset.mimeType}` };
    }

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), this.options.downloadTimeout);

      const response = await fetch(asset.url, {
        headers: { "User-Agent": this.options.userAgent },
        signal: controller.signal,
        redirect: "follow",
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        return { asset, success: false, error: `HTTP ${response.status}: ${response.statusText}` };
      }

      const contentType = response.headers.get("content-type") || "";
      const contentLength = response.headers.get("content-length");
      const size = contentLength ? parseInt(contentLength, 10) : 0;

      if (size > this.options.maxSizeMb * 1024 * 1024) {
        return { asset, success: false, error: `File too large: ${size} bytes` };
      }

      const buffer = await response.arrayBuffer();
      const uint8Array = new Uint8Array(buffer);

      if (uint8Array.length > this.options.maxSizeMb * 1024 * 1024) {
        return { asset, success: false, error: `File too large: ${uint8Array.length} bytes` };
      }

      const hash = this.computeHash(uint8Array);
      const extension = this.getExtension(contentType, asset.url);
      const fileName = `${hash}${extension}`;
      const localPath = path.join(assetsDir, fileName);
      const relativePath = `/assets/${fileName}`;

      await fs.writeFile(localPath, uint8Array);

      const updatedAsset: Asset = {
        ...asset,
        localPath: relativePath,
        size: uint8Array.length,
        mimeType: contentType,
        hash,
        isDownloaded: true,
        downloadError: undefined,
      };

      if (asset.type === "image") {
        const dimensions = await this.getImageDimensions(uint8Array, contentType);
        updatedAsset.width = dimensions.width;
        updatedAsset.height = dimensions.height;
      }

      return { asset: updatedAsset, success: true, localPath: relativePath };
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        return { asset, success: false, error: "Download timeout" };
      }
      return { asset, success: false, error: String(error) };
    }
  }

  private isAllowedType(mimeType: string, url: string): boolean {
    for (const allowed of this.options.allowedTypes) {
      if (allowed.endsWith("/*")) {
        const prefix = allowed.slice(0, -1);
        if (mimeType.startsWith(prefix) || url.match(new RegExp(`\\.${prefix.split("/")[1]}$`, "i"))) {
          return true;
        }
      } else if (mimeType === allowed || url.endsWith(allowed)) {
        return true;
      }
    }
    return false;
  }

  private getExtension(contentType: string, url: string): string {
    const mimeToExt: Record<string, string> = {
      "image/jpeg": ".jpg",
      "image/png": ".png",
      "image/gif": ".gif",
      "image/webp": ".webp",
      "image/svg+xml": ".svg",
      "image/avif": ".avif",
      "font/woff": ".woff",
      "font/woff2": ".woff2",
      "font/ttf": ".ttf",
      "font/otf": ".otf",
      "application/font-woff": ".woff",
      "application/font-woff2": ".woff2",
      "application/x-font-ttf": ".ttf",
      "application/x-font-otf": ".otf",
      "text/css": ".css",
      "application/javascript": ".js",
      "text/javascript": ".js",
      "video/mp4": ".mp4",
      "video/webm": ".webm",
      "audio/mpeg": ".mp3",
      "audio/ogg": ".ogg",
      "audio/wav": ".wav",
    };

    if (mimeToExt[contentType]) return mimeToExt[contentType];

    const urlExt = path.extname(new URL(url).pathname);
    if (urlExt) return urlExt;

    return ".bin";
  }

  private computeHash(data: Uint8Array): string {
    return crypto.createHash("sha256").update(data).digest("hex").slice(0, 16);
  }

  private async getImageDimensions(data: Uint8Array, contentType: string): Promise<{ width: number; height: number }> {
    try {
      if (contentType === "image/svg+xml") {
        const svgText = new TextDecoder().decode(data);
        const widthMatch = svgText.match(/width\s*=\s*["']?(\d+)["']?/);
        const heightMatch = svgText.match(/height\s*=\s*["']?(\d+)["']?/);
        if (widthMatch && heightMatch) {
          return { width: parseInt(widthMatch[1], 10), height: parseInt(heightMatch[1], 10) };
        }
        const viewBoxMatch = svgText.match(/viewBox\s*=\s*["']?(\d+)\s+(\d+)\s+(\d+)\s+(\d+)["']?/);
        if (viewBoxMatch) {
          return { width: parseInt(viewBoxMatch[3], 10), height: parseInt(viewBoxMatch[4], 10) };
        }
      }

      if (contentType === "image/png") {
        if (data.length >= 24) {
          const width = (data[16] << 24) | (data[17] << 16) | (data[18] << 8) | data[19];
          const height = (data[20] << 24) | (data[21] << 16) | (data[22] << 8) | data[23];
          return { width, height };
        }
      }

      if (contentType === "image/jpeg") {
        let i = 0;
        while (i < data.length - 2) {
          if (data[i] === 0xff && data[i + 1] === 0xd8) {
            i += 2;
            while (i < data.length - 2) {
              if (data[i] === 0xff && data[i + 1] >= 0xc0 && data[i + 1] <= 0xcf && data[i + 1] !== 0xc4 && data[i + 1] !== 0xcc) {
                const height = (data[i + 5] << 8) | data[i + 6];
                const width = (data[i + 7] << 8) | data[i + 8];
                return { width, height };
              }
              const len = (data[i + 2] << 8) | data[i + 3];
              i += 2 + len;
            }
          }
          i++;
        }
      }

      if (contentType === "image/webp") {
        if (data.length >= 30 && data[0] === 0x52 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x46) {
          const width = data[26] | (data[27] << 8) | (data[28] << 16) | (data[29] << 24);
          const height = data[30] | (data[31] << 8) | (data[32] << 16) | (data[33] << 24);
          return { width, height };
        }
      }
    } catch {
    }
    return { width: 0, height: 0 };
  }

  getUrlMapping(): Map<string, string> {
    return new Map(this.urlToLocalPath);
  }

  getDownloadedAssets(): Asset[] {
    return Array.from(this.downloadedAssets.values());
  }

  async generateAssetManifest(): Promise<Record<string, string>> {
    const manifest: Record<string, string> = {};
    for (const [url, localPath] of this.urlToLocalPath) {
      manifest[url] = localPath;
    }
    return manifest;
  }
}

export function createAssetDownloader(options: AssetDownloaderOptions): AssetDownloader {
  return new AssetDownloader(options);
}