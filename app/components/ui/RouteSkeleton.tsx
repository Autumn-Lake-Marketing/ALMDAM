/** Immediate staff-route placeholder. Uses the existing skeleton token. */

export function RouteSkeleton({ variant = "grid" }: { variant?: "grid" | "detail" | "list" }) {
  if (variant === "detail") {
    return (
      <div className="space-y-4" aria-busy="true">
        <span className="sr-only">Loading</span>
        <div className="asset-skeleton h-4 w-28 rounded" />
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
          <div className="asset-skeleton aspect-[4/3] w-full rounded-lg" />
          <div className="space-y-3">
            <div className="asset-skeleton h-8 w-2/3 rounded" />
            <div className="asset-skeleton h-4 w-full rounded" />
            <div className="asset-skeleton h-4 w-5/6 rounded" />
            <div className="asset-skeleton h-28 w-full rounded-lg" />
          </div>
        </div>
      </div>
    );
  }

  if (variant === "list") {
    return (
      <div className="space-y-4" aria-busy="true">
        <span className="sr-only">Loading</span>
        <div className="asset-skeleton h-8 w-48 rounded" />
        <div className="asset-skeleton h-4 w-72 rounded" />
        <div className="space-y-2">
          {Array.from({ length: 8 }, (_, i) => (
            <div key={i} className="asset-skeleton h-12 w-full rounded-md" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6" aria-busy="true">
      <span className="sr-only">Loading</span>
      <div className="space-y-2">
        <div className="asset-skeleton h-8 w-40 rounded" />
        <div className="asset-skeleton h-4 w-72 rounded" />
      </div>
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
        {Array.from({ length: 8 }, (_, i) => (
          <div key={i} className="asset-skeleton aspect-[4/3] w-full rounded-lg" />
        ))}
      </div>
    </div>
  );
}
