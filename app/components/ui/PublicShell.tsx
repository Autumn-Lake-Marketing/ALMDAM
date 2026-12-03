import { BrandMark } from "@/app/components/ui/BrandMark";

export function PublicShell({
  children,
  width = "max-w-5xl",
}: {
  children: React.ReactNode;
  width?: string;
}) {
  return (
    <>
      <header className="border-b border-border bg-surface">
        <div className={`mx-auto flex h-14 items-center px-4 sm:px-6 ${width}`}>
          <BrandMark variant="stacked" className="h-12 w-auto" />
        </div>
      </header>
      <main className={`mx-auto px-4 py-8 sm:px-6 ${width}`}>{children}</main>
    </>
  );
}

export function PublicMessage({ children }: { children: React.ReactNode }) {
  return (
    <PublicShell width="max-w-lg">
      <div className="card px-6 py-12 text-center">
        <p className="text-base font-medium text-ink">{children}</p>
      </div>
    </PublicShell>
  );
}
