import type { Metadata } from "next";
import localFont from "next/font/local";
import { UploadManagerProvider } from "@/app/components/UploadManager";
import { UploadShell } from "@/app/components/UploadProgressBar";
import { UploadRailProvider } from "@/app/components/UploadStatusPanel";
import { ConfirmHost } from "@/app/components/ui/ConfirmDialog";
import { THEME_INIT_SCRIPT } from "@/lib/theme";
import { TILE_SIZE_INIT_SCRIPT } from "@/lib/tile-size";
import "./globals.css";

/*
 * One product typeface (redesign mix, Nov 9, 2026): Manrope, self-hosted (OFL, app/fonts), from the
 * Atrium direction. `--font-manrope` feeds `--font-sans` in app/globals.css.
 */
const manrope = localFont({
  src: [
    { path: "./fonts/manrope-400.woff2", weight: "400", style: "normal" },
    { path: "./fonts/manrope-500.woff2", weight: "500", style: "normal" },
    { path: "./fonts/manrope-600.woff2", weight: "600", style: "normal" },
    { path: "./fonts/manrope-700.woff2", weight: "700", style: "normal" },
  ],
  variable: "--font-manrope",
  // No visible font flash (Nov 12 speed list, item 15): the four files are preloaded with the page,
  // and until they are in, text uses Arial adjusted to Manrope's size and spacing, so the swap does
  // not move anything.
  display: "swap",
  preload: true,
  adjustFontFallback: "Arial",
  fallback: ["system-ui", "Arial", "sans-serif"],
});

export const metadata: Metadata = {
  title: {
    default: "Autumn Lake Healthcare · Library",
    template: "Autumn Lake Healthcare · %s",
  },
  description: "Autumn Lake Healthcare facility photo and video library.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    // The inline scripts set data-theme and the thumbnail size before the first paint, so React
    // must not fight them on hydrate.
    <html lang="en" className={`${manrope.variable} h-full antialiased`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
        <script dangerouslySetInnerHTML={{ __html: TILE_SIZE_INIT_SCRIPT }} />
      </head>
      <body className="min-h-full">
        <UploadManagerProvider>
          <UploadRailProvider>
            <UploadShell>{children}</UploadShell>
          </UploadRailProvider>
        </UploadManagerProvider>
        {/* ALMDAM's own "Are you sure?" dialog, in place of the browser's confirm() (item 5). */}
        <ConfirmHost />
      </body>
    </html>
  );
}
